import { expect, it, vi } from 'vitest'
import { QueryClient } from '@tanstack/svelte-query'
import type { Session } from '../core/session'
import type { AssistantProfile, Settings, SharedConnection } from '@sdk/types.gen'
import { composition, promote } from './composition.svelte'
import { models, preferredProfile, profiles, selectedModel, selectedProfile } from './live'
import { settings, settingsKey } from './modelQuery'
import { persist } from './profile-io'
import { changeDefault } from './model-settings'

const sdk = vi.hoisted(() => ({
	tcyAiSettings: vi.fn(),
	tcyAiSavePreferences: vi.fn(),
	aiConnectionShareChoose: vi.fn(),
}))
vi.mock('@sdk/sdk.gen', () => sdk)
vi.mock('../core/session', () => ({ Failure: class Failure extends Error {} }))
const owner = () =>
	({
		signal: new AbortController().signal,
		check: vi.fn(),
		cache: new QueryClient(),
	}) as unknown as Session

const writer: AssistantProfile = {
	id: 'custom-gpt',
	name: 'GPT',
	options: { mode: 'write', approval: 'review', connection_id: 'shared-mine' },
}
const data: Settings = {
	assistant: 'personal',
	connections: [{ id: 'personal', kind: 'chat' }],
	shared_connections: [{ id: 'shared-mine', kind: 'chat', shared_by: 'owner' } as SharedConnection],
	preferences: { revision: 3, default_profile: writer.id, profiles: [writer] },
}

it('uses the saved template and recipient model in a new chat, following the account default on reopen', () => {
	const session = owner()
	const fresh = composition(session, '', 'new message')
	const profile = selectedProfile(profiles(data, false), fresh.preset, data.preferences?.default_profile)
	const model = selectedModel(models(data), fresh.connection, profile?.options?.connection_id, data.assistant)
	expect(profile).toBe(writer)
	expect(model?.id).toBe('shared-mine')
	fresh.bindSelection(profile!.id!, model!.id)
	const live = promote(session, 'created')
	expect(live).toBe(fresh)
	expect(live.initialConnection).toBe('shared-mine')
	expect(live.initialProfile).toBe('custom-gpt')
	live.releaseSelection()
	expect(live.initialProfile).toBe('')
	expect(live.initialConnection).toBe('')
	const restored = composition(owner(), 'created')
	const choices = profiles(data, false)
	for (const saved of [null, false, undefined] as const) {
		const desired = preferredProfile(restored.preset, saved)
		expect(selectedProfile(choices, desired, data.preferences?.default_profile)).toBe(writer)
		expect(selectedProfile(choices, desired)?.id).toBe('full')
	}
	expect(preferredProfile('', { id: 'chat' })).toBe('chat')
	expect(preferredProfile('full', { id: 'chat' })).toBe('full')
	expect(restored.text).toBe('')
})

it('never selects a shared model by availability or switches away from a revoked choice', () => {
	const all = models(data)
	expect(selectedModel(all)).toBeUndefined()
	expect(selectedModel(all, '', '', 'shared-mine')?.id).toBe('shared-mine')
	expect(selectedModel(all, 'personal', 'shared-mine')?.id).toBe('personal')
	expect(selectedModel(all, '', 'shared-expired', 'personal')).toBeUndefined()
	expect(selectedModel(all, 'shared-expired', 'personal', 'personal')).toBeUndefined()
})

it.each([true, false])(
	'merges a newer scenario save with an overlapping settings read (cached %s)',
	async (cached) => {
		const session = owner()
		if (cached) session.cache.setQueryData(settingsKey, data)
		let reply!: (result: unknown) => void
		sdk.tcyAiSettings.mockReturnValueOnce(new Promise((resolve) => (reply = resolve)))
		const loading = session.cache.fetchQuery({ ...settings(session), staleTime: 0 })
		const latest = { revision: 4, default_profile: 'ask', profiles: [] }
		sdk.tcyAiSavePreferences.mockResolvedValueOnce({ data: latest })
		await persist(session, { ...latest, revision: 3 }, session.signal)
		reply({ data: { ...data, shared_connections: [] }, response: new Response() })
		await loading
		expect(session.cache.getQueryData(settingsKey)).toMatchObject({
			preferences: latest,
			shared_connections: [],
		})
		session.cache.clear()
	},
)

it('a slower settings read cannot roll back a confirmed shared default', async () => {
	const session = owner()
	session.cache.setQueryData(settingsKey, data)
	let reply!: (result: unknown) => void
	sdk.tcyAiSettings.mockReturnValueOnce(new Promise((resolve) => (reply = resolve)))
	const pending = session.cache.fetchQuery({ ...settings(session), staleTime: 0 }).catch(() => undefined)
	sdk.aiConnectionShareChoose.mockResolvedValueOnce({
		data: { ...data, assistant: 'shared-mine' },
		response: new Response(null, { headers: { 'x-astering-settings-version': 'next' } }),
	})
	await changeDefault(session, { data, revision: 'before' }, 'assistant', 'shared-mine')
	reply({ data, response: new Response() })
	await pending
	expect(session.cache.getQueryData(settingsKey)).toMatchObject({
		assistant: 'shared-mine',
		settingsVersion: 'next',
	})
	session.cache.clear()
})
