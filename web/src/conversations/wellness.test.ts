import { describe, expect, it, vi } from 'vitest'
import { QueryClient, QueryObserver } from '@tanstack/svelte-query'
import type { RunResult } from '@sdk/types.gen'
import type { Session } from '../core/session'
import { composition } from './composition.svelte'
import { bindPanel, panelFor } from './companion'
import { affectedResources, evidence, syncActions, wellnessPlan } from './evidence'
import { profiles, selectedProfile } from './live'
import { edit, normalize } from './preferences'
import { approvalTitle } from './approval'
import { receipts } from './receipts'
import { wellnessChangeKey } from './wellnessChanges'
import { newWellnessChat } from './wellnessChat'

const create = vi.hoisted(() => vi.fn())
vi.mock('@sdk/sdk.gen', () => ({ tcyAiConversationsCreate: create }))
vi.mock('../core/session', () => ({ Failure: class Failure extends Error {} }))
const owner = (controller = new AbortController()) =>
	({
		check: () => controller.signal.throwIfAborted(),
		conversationScope: async () => 'synthetic',
		cache: new QueryClient(),
		signal: controller.signal,
		workspaceChanged: vi.fn(),
	}) as unknown as Session
const id = '12345678-0000-0000-0000-123456789abc'
const day = '2026-03-08'
describe('explicit journal permission', () => {
	it('is writable in full access and is not inherited by schedules or other presets', () => {
		const custom = edit({ options: { mode: 'write' } })
		expect(custom.options.tool_modules.wellness).toBe('off')
		for (const item of profiles(undefined, true))
			expect(item.options?.tool_modules?.wellness).toBe(item.id === 'full' ? 'write' : 'off')
		custom.options.tool_modules.wellness = 'write'
		expect(normalize(custom, true)?.tool_modules.wellness).toBe('off')
		expect(normalize(custom)?.tool_modules.wellness).toBe('write')
		const full = edit(profiles(undefined, true)[0])
		expect(normalize(full, true)?.tool_modules.wellness).toBe('off')
	})
	it('opens a fresh draft on the selected model with review and no other grants', async () => {
		const session = owner()
		const old = composition(session, '', 'Keep this')
		old.remotes = ['example']
		old.preset = 'assist'
		create.mockResolvedValueOnce({ data: { id } })
		expect(await newWellnessChat(session, day, 'selected', 3, true, () => true)).toBe(id)
		expect(create).toHaveBeenCalledWith(expect.objectContaining({ body: { title: '休养生息 · ' + day } }))
		const draft = composition(session, id)
		expect(draft.text).toContain(day)
		expect(draft.pending).toBe(false)
		expect(draft.remotes).toEqual([])
		expect(
			selectedProfile(profiles(undefined, true), draft.preset, 'assist', draft.applied)?.options,
		).toEqual({
			approval: 'review',
			mode: 'write',
			search_mode: 'off',
			allow_delete: false,
			enable_subagents: false,
			connection_id: 'selected',
			tool_modules: { project_tasks: 'off', compass: 'off', notes: 'off', wellness: 'write' },
		})
		expect(old).toMatchObject({ text: 'Keep this', remotes: ['example'], preset: 'assist' })
	})
	it('discards late handoffs and never sends them to another session or overwrites an open draft', async () => {
		const life = new AbortController()
		const session = owner(life)
		const panel = { showChat: vi.fn(), minimize: vi.fn() }
		const remove = bindPanel(session, panel)
		expect(panelFor(session)).toBe(panel)
		expect(panelFor(owner())).toBeUndefined()
		let current = true
		create.mockResolvedValueOnce({ data: { id } })
		const pending = newWellnessChat(session, day, 'model', 2, false, () => current)
		current = false
		expect(await pending).toBeUndefined()
		const draft = composition(session, id)
		expect(draft.applied).toBeUndefined()
		draft.text = 'Prior draft'
		create.mockResolvedValueOnce({ data: { id } })
		await expect(newWellnessChat(session, day, 'model', 2, false, () => true)).rejects.toThrow(
			'draft_changed',
		)
		expect(draft.text).toBe('Prior draft')
		life.abort()
		expect(panelFor(session)).toBeUndefined()
		remove()
	})
})

const meal = {
	id: 42,
	revision: 1,
	local_day: day,
	local_time: day + 'T09:30',
	kind: 'breakfast',
	description: 'Rice',
	water_ml: 0,
	kcal: 300,
	has_photo: true,
}
const water = { ...meal, id: 44, kind: 'water', water_ml: 250, description: '', has_photo: false, kcal: null }
const args = { kind: 'breakfast', attachment_id: 'a'.repeat(64), water_ml: 250 }
const result = {
	verified: true,
	success: true,
	operation_id: 'abc',
	entry_id: meal.id,
	entries: [meal, water],
	deleted: false,
}
function run(tool: string, input: object, output: object): RunResult {
	const call = { tool, arguments: JSON.stringify(input) }
	return {
		operations: [{ ...call, id: 'abc', status: 'succeeded', verified: true, project_ids: [] }],
		actions: [{ ...call, success: true, result_ref: 'abc', result: JSON.stringify(output) }],
	}
}

describe('Wellness evidence', () => {
	it('summarizes an image and a drink in one preview, omitting raw attachment references', () => {
		const op = {
			tool: 'log_wellness',
			arguments: JSON.stringify(args),
			after: JSON.stringify({ ...meal, ...args, local_time: null }),
		}
		expect(approvalTitle(op, true)).toContain('饮水')
		expect(approvalTitle({ tool: 'get_wellness_review' }, false)).toContain('Wellness')
		const plan = wellnessPlan(op)
		expect(plan?.after).toMatchObject({ time: null, ml: 250, attached: true, day })
		expect(JSON.stringify(plan)).not.toContain(args.attachment_id)
		expect(wellnessPlan({ ...op, external: {} })).toBeUndefined()
		expect(
			wellnessPlan({ ...op, after: JSON.stringify({ ...meal, local_day: '2026-02-31' }) }),
		).toBeUndefined()
	})
	it('checks both rows, ownership scope and the native operation before presenting a success', () => {
		const good = run('log_wellness', args, result)
		expect(receipts(good)).toMatchObject([
			{
				kind: 'wellness',
				logs: [
					{ day, id: 42 },
					{ day, ml: 250 },
				],
			},
		])
		for (const patch of [
			{ operation_id: 'def' },
			{ verified: false },
			{ entry_id: 7 },
			{ deleted: true },
			{ entries: [meal] },
			{ entries: [{ ...meal, has_photo: false }, water] },
			{ entries: [meal, { ...water, local_time: day + 'T09:32' }] },
			{ entries: [meal, { ...water, id: meal.id }] },
			{ entries: [meal, { ...water, water_ml: 300 }] },
		])
			expect(receipts(run('log_wellness', args, { ...result, ...patch }))).toEqual([])
		for (const patch of [{ external: {} }, { project_ids: [1] }, { verified: false }]) {
			const run = { ...good, operations: [{ ...good.operations![0], ...patch }] }
			expect(receipts(run)).toEqual([])
			expect(affectedResources(run)).toBeUndefined()
		}
	})
	it('checks the order in a reviewed gallery and the saved photo count in its receipt', () => {
		const attachments = ['a'.repeat(64), 'b'.repeat(64), 'c'.repeat(64)]
		const input = { kind: 'breakfast', attachment_ids: attachments }
		const saved = { ...meal, photo_count: 3 }
		const preview = { ...saved, ...input, local_time: null }
		const proposal = {
			tool: 'log_wellness',
			arguments: JSON.stringify(input),
			after: JSON.stringify(preview),
		}
		const plan = wellnessPlan(proposal)
		expect(plan?.after).toMatchObject({ photos: 3, attached: true })
		for (const id of attachments) expect(JSON.stringify(plan)).not.toContain(id)
		for (const attachment_ids of [[...attachments].reverse(), [attachments[0], attachments[0]]]) {
			expect(
				wellnessPlan({ ...proposal, after: JSON.stringify({ ...preview, attachment_ids }) }),
			).toBeUndefined()
		}
		const receipt = (photo_count: number, args: object = input) =>
			receipts(run('log_wellness', args, { ...result, entries: [{ ...saved, photo_count }] }))
		expect(receipt(3)).toMatchObject([{ logs: [{ photos: 3 }] }])
		expect(receipt(2)).toEqual([])
		expect(receipt(3, { ...input, clear_photo: true })).toEqual([])
	})
	it('keeps the original journal day for a correction after a time zone change', () => {
		const input = { id: meal.id, expected_revision: 1 }
		const moved = { ...meal, revision: 2, local_time: '2026-03-07T22:30' }
		const output = { ...result, entries: [moved] }
		expect(receipts(run('update_wellness_entry', input, output))).toMatchObject([{ logs: [{ day }] }])
		expect(receipts(run('update_wellness_entry', { ...input, local_time: meal.local_time }, output))).toEqual(
			[],
		)
		expect(receipts(run('log_wellness', { kind: 'breakfast' }, output))).toEqual([])
	})
	it('only links the exact saved review returned by a successful read', () => {
		const call = {
			tool: 'get_wellness_review',
			success: true,
			arguments: '{"id":7}',
			result_ref: 'read',
			result: JSON.stringify({ id: 7, review_id: 7, date_from: day, date_until: day }),
		}
		expect(evidence({ actions: [call, call] }).reviews).toEqual([{ id: 7, from: day, until: day }])
		expect(evidence({ actions: [{ ...call, arguments: '{"id":2}' }] }).reviews).toEqual([])
		expect(evidence({ actions: [call], operations: [{ id: 'read', external: {} }] }).reviews).toEqual([])
	})
	it('assigns overnight sleep to the wake date and rejects mismatched edits', () => {
		const sleep = {
			id: 42,
			revision: 3,
			kind: 'night',
			description: '',
			start_local: '2026-03-07T22:30',
			end_local: day + 'T07:30',
			local_day: day,
			quality: 4,
			duration_minutes: 480,
		}
		const output = { ...result, entries: [sleep] }
		const edit = (id: number, expected_revision: number) =>
			run('update_wellness_sleep', { id, expected_revision }, output)
		expect(receipts(edit(42, 2))).toMatchObject([
			{ sleep: true, change: 'updated', logs: [{ day, minutes: 480 }] },
		])
		const affected = affectedResources(edit(42, 2))!
		expect(affected({ queryKey: ['wellness', 'sleep'] })).toBe(true)
		expect(affected({ queryKey: ['wellness', 'review-preview'] })).toBe(true)
		for (const section of ['settings', 'feed', 'days', 'reviews']) {
			expect(affected({ queryKey: ['wellness', section] })).toBe(false)
		}
		expect(receipts(edit(42, 3))).toEqual([])
		expect(receipts(edit(7, 2))).toEqual([])
	})
	it('cancels a stale journal read and requests fresh totals after a floating chat receipt', async () => {
		const session = owner()
		const queryKey = ['wellness', 'days', { start: day, end: day }]
		let finish!: (value: string) => void
		const stale = new Promise<string>((resolve) => (finish = resolve))
		const fetch = vi.fn().mockReturnValueOnce(stale).mockResolvedValue('fresh')
		const totals = new QueryObserver(session.cache, { queryKey, queryFn: fetch })
		const stop = totals.subscribe(() => {})
		expect(fetch).toHaveBeenCalledOnce()
		await syncActions(session, run('log_wellness', args, result))
		finish('old')
		await stale
		expect(session.cache.getQueryData(queryKey)).toBe('fresh')
		expect(fetch).toHaveBeenCalledTimes(2)
		stop()
	})
	it('invalidates visible journal reads and marks only the affected mounted editor stale', async () => {
		const input = { id: meal.id, expected_revision: 1 }
		const deleted = run('delete_wellness_entry', input, { ...result, deleted: true, entries: [meal] })
		const session = owner()
		const key = wellnessChangeKey(false, meal.id)
		const pending = new QueryObserver(session.cache, { queryKey: key, enabled: false })
		const close = pending.subscribe(() => {})
		const feed = ['wellness', 'feed', { scope: 'mine', day }]
		const overview = ['wellness', 'days']
		const board = ['board', 42]
		const list = ['drive', 'list', { orphan: true }]
		const references = ['drive', 'references', 42]
		const storage = ['storage', 'files']
		for (const k of [feed, overview, board, list, references, storage]) session.cache.setQueryData(k, 1)
		await syncActions(session, deleted)
		expect(session.cache.getQueryData(key)).toEqual({ revision: 1, deleted: true })
		expect(session.cache.getQueryState(feed)?.isInvalidated).toBe(true)
		expect(session.cache.getQueryState(overview)?.isInvalidated).toBe(true)
		expect(session.cache.getQueryState(list)?.isInvalidated).toBe(true)
		expect(session.cache.getQueryState(references)?.isInvalidated).toBe(true)
		expect(session.cache.getQueryState(storage)?.isInvalidated).toBe(true)
		expect(session.workspaceChanged).toHaveBeenCalledExactlyOnceWith('wellness')
		expect(session.cache.getQueryState(board)?.isInvalidated).toBe(false)
		expect(session.cache.getQueryData(wellnessChangeKey(true, meal.id))).toBeUndefined()
		close()
	})
})
