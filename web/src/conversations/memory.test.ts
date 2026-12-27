import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import type { Session } from '../core/session'
import { observe } from './api'
import { recover, remember, selectChat } from './memory'
import { composition } from './composition.svelte'

vi.mock('./api', () => ({ observe: vi.fn() }))
const id = 'ab630a26-b4b2-447b-805e-42615e9a43bc'
const turn = 'eeb779b7-4e56-4bd0-88b6-10b99f9e9f4e'
const key = 'astering.conversations.v1.first'
const storage = new Map<string, string>()
function login(owner = 'first') {
	const controller = new AbortController()
	const session = { signal: controller.signal, conversationScope: async () => owner } as Session
	return { session, controller }
}
describe('authenticated tab cursors', () => {
	beforeEach(() => {
		storage.clear()
		vi.clearAllMocks()
		vi.stubGlobal('sessionStorage', {
			getItem: storage.get.bind(storage),
			setItem: storage.set.bind(storage),
			removeItem: storage.delete.bind(storage),
		})
	})
	afterEach(() => vi.unstubAllGlobals())
	it('persists only UUID cursors and removes them on logout', async () => {
		const a = login()
		const onSelection = vi.fn()
		await recover(a.session, onSelection)
		selectChat(a.session, id)
		remember(a.session, id, turn, true)
		const cursor = { selected: id, active: [[id, { turn, compact: true }]] }
		expect(JSON.parse(storage.get(key)!)).toEqual(cursor)
		await recover(login('second').session, onSelection)
		expect(onSelection).not.toHaveBeenCalled()
		expect(observe).not.toHaveBeenCalled()
		const next = login().session
		await recover(next, onSelection)
		expect(onSelection).toHaveBeenLastCalledWith(id)
		expect(observe).toHaveBeenLastCalledWith(next, id, turn, true)
		a.controller.abort()
		expect(storage.size).toBe(0)
	})
	it('ignores malformed cursors, untrusted fields and superseded selections', async () => {
		const a = login()
		const onSelection = vi.fn()
		storage.set(
			key,
			JSON.stringify({
				selected: turn,
				active: [
					[id, { turn, compact: 'yes' }],
					['../../private', { turn, compact: false }],
				],
			}),
		)
		const load = recover(a.session, onSelection)
		selectChat(a.session, id)
		await load
		expect(onSelection).not.toHaveBeenCalled()
		expect(observe).not.toHaveBeenCalled()
		expect(JSON.parse(storage.get(key)!)).toEqual({ selected: id, active: [] })
	})
	it('keeps unsent settings and text together only inside the live login', async () => {
		const a = login()
		await recover(a.session, vi.fn())
		const editor = composition(a.session, id)
		editor.preset = 'read-only'
		editor.applied = { id: 'ask', options: { mode: 'read' } }
		editor.remotes = ['private']
		composition(a.session, turn, 'other')
		expect(composition(a.session, id)).toBe(editor)
		editor.text = 'private draft'
		selectChat(a.session, id)
		expect(storage.get(key)).not.toContain('private')
		expect(composition(login().session, id).empty).toBe(true)
		a.controller.abort()
		expect(composition(a.session, id).empty).toBe(true)
		// A late draft handoff to an expired login cannot re-create its buffer.
		composition(a.session, id, 'stale').text = 'stale'
		expect(composition(a.session, id).empty).toBe(true)
	})
})
