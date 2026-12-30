import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { clearChatProfiles, saveChatProfile, savedChatProfile } from './chatProfiles'
import type { Session } from './session'

const key = 'astering.arona.profile.v1'
const chat = 'aaaaaaaa-0000-0000-0000-000000000001'
const otherChat = 'aaaaaaaa-0000-0000-0000-000000000002'
const profile = { id: 'custom-off', revision: 3 }
const actor = (owner: string) => {
	const controller = new AbortController()
	return {
		session: { signal: controller.signal, conversationScope: async () => owner } as Session,
		abort: () => controller.abort(),
	}
}

describe('chat profile recovery', () => {
	let values: Map<string, string>
	let maxBytes: number
	beforeEach(() => {
		values = new Map()
		maxBytes = Infinity
		vi.stubGlobal('sessionStorage', {
			getItem: (name: string) => values.get(name) ?? null,
			setItem: (name: string, value: string) => {
				if (value.length > maxBytes) throw new DOMException('Storage full', 'QuotaExceededError')
				values.set(name, value)
			},
			removeItem: (name: string) => values.delete(name),
		})
	})
	afterEach(() => vi.unstubAllGlobals())

	it.each(['full', 'chat'])('keeps a named %s choice across a tab reload', async (id) => {
		const { session } = actor('first')
		await saveChatProfile(session, chat, { id, revision: 1 })
		expect(await savedChatProfile(actor('first').session, chat)).toEqual({ id, revision: 1 })
		await saveChatProfile(session, chat, null)
		expect(await savedChatProfile(session, chat)).toBeNull()
	})

	it('keeps only profile references and legacy markers scoped to the login and conversation', async () => {
		const { session } = actor('first')
		await saveChatProfile(session, chat, profile)
		await saveChatProfile(session, otherChat, false)
		expect(await savedChatProfile(actor('first').session, chat)).toEqual(profile)
		expect(await savedChatProfile(actor('first').session, otherChat)).toBe(false)
		expect(JSON.parse(values.get(key)!)).toEqual({
			owner: 'first',
			unknown: false,
			chats: { [chat]: profile, [otherChat]: false },
		})

		expect(await savedChatProfile(actor('other').session, chat)).toBeNull()
		expect(await savedChatProfile(actor('first').session, chat)).toBeNull()
		clearChatProfiles()
		expect(values.has(key)).toBe(false)
	})

	it('uses chat only for unreadable records and at storage capacity', async () => {
		const { session } = actor('first')
		values.set(key, '{')
		expect(await savedChatProfile(session, chat)).toBe(false)
		values.set(key, JSON.stringify({ owner: 'first', version: 0 }))
		expect(await savedChatProfile(session, chat)).toBe(false)

		values.clear()
		expect(await savedChatProfile(session, chat)).toBeNull()
		maxBytes = values.get(key)!.length
		await saveChatProfile(session, chat, profile)
		expect(await savedChatProfile(session, chat)).toBe(false)
		expect(await savedChatProfile(session, otherChat)).toBe(false)
	})

	it('never restores a choice or updates storage after its session ends', async () => {
		const { session, abort } = actor('first')
		const saving = saveChatProfile(session, chat, profile)
		abort()
		await saving
		expect(await savedChatProfile(session, chat)).toBeNull()
		expect(values.has(key)).toBe(false)
	})
})
