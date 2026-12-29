import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { chatTransfer, hasChatDrafts } from '../core/chatGuard'
import { appendVoiceDraft, composition, transferable } from './composition.svelte'
import { guardDeparture, previousLanding, takeRefresh } from './refreshDraft'
import type { Session } from '../core/session'

const origin = 'https://draft.example.test'
const chat = 'a501b719-99aa-4ca6-9246-587fb4b69c35'
const message = '观察 🛰️ / Station\nSecond line  '
const name = 'astering.arona.reload.v1'
const store = new Map<string, string>()
const active = new Set<Session>()
let kind = 'reload'
function address(path = '/ai?chat=' + chat) {
	const url = new URL(path, origin)
	vi.stubGlobal('location', url)
	return url
}
async function account(sid = 'synthetic-current-login', id = 7, generation = 1) {
	const { Session } = await import('../core/session')
	const ticket = 'fixture.' + btoa(JSON.stringify({ id, sid, generation })) + '.fixture'
	const owner = new Session(ticket, vi.fn())
	owner.user = { id, username: 'test' }
	active.add(owner)
	return owner
}
async function setup() {
	const owner = await account()
	const entry = composition(owner, chat, message)
	const prepare = () => chatTransfer(owner, new URL(location.href))
	const stage = () => prepare()!(() => true)
	return { owner, entry, prepare, stage }
}
beforeEach(() => {
	address()
	kind = 'reload'
	vi.stubGlobal('window', Object.assign(new EventTarget(), { setTimeout, clearTimeout }))
	vi.stubGlobal('sessionStorage', {
		getItem: (key: string) => store.get(key) ?? null,
		setItem: (key: string, value: string) => store.set(key, value),
		removeItem: (key: string) => store.delete(key),
	})
	vi.spyOn(performance, 'getEntriesByType').mockImplementation(() => [
		{ type: kind } as PerformanceNavigationTiming,
	])
})

describe('same-login text protection when leaving the editor', () => {
	const key = 'astering.arona.departure.v1'
	async function staged(path = '/ai') {
		const url = address(path)
		const owner = await account()
		const id = url.searchParams.get('chat') ?? ''
		const draft = composition(owner, id, message)
		const ready = vi.fn()
		const clear = guardDeparture(owner, url, id, message, () => transferable(owner, id) === message, ready)!
		await vi.waitFor(() => expect(ready).toHaveBeenCalledWith(true))
		expect(store.size).toBe(0)
		return { owner, id, draft, clear }
	}
	const leave = () => window.dispatchEvent(new Event('pagehide'))
	it('leaves the guard intact, saves no plaintext and restores once for the exact authorized URL', async () => {
		const { owner, id } = await staged('/ai?chat=' + chat + '&project=72')
		expect(hasChatDrafts(owner)).toBe(true)
		leave()
		expect(store.has(key)).toBe(true)
		for (const value of ['Station', chat, 'synthetic-current-login', 'project'])
			expect(store.get(key)).not.toContain(value)
		expect(await previousLanding(owner)).toBeUndefined()
		expect(await takeRefresh(await account(undefined, 7, 2), id)).toBe(message)
		expect(await takeRefresh(owner, id)).toBeUndefined()
	})
	it('preserves the landing message on an explicit voice append and checks ownership', async () => {
		const { owner } = await staged()
		leave()
		address('/')
		expect(await previousLanding(await account('new-login'))).toBeUndefined()
		expect(await previousLanding(await account(undefined, 9))).toBeUndefined()
		const sameLogin = await account(undefined, 7, 2)
		const recovered = await previousLanding(sameLogin)
		expect(recovered?.text).toBe(message)
		expect(appendVoiceDraft(sameLogin, '', 'next', () => false, recovered?.text)).toBe('stayed')
		expect(await previousLanding(sameLogin)).toBeDefined()
		expect(appendVoiceDraft(sameLogin, '', 'next', () => true, recovered?.text)).toBe('inserted')
		recovered!.consume()
		expect(composition(sameLogin, '').text).toBe(message + '\n\nnext')
		expect(await previousLanding(owner)).toBeUndefined()
	})
	it.each([
		'different draft',
		'other login',
		'busy',
		'left',
		'logout',
		'unmounted',
		'project',
		'new tab',
		'restored from cache',
		'unavailable',
	])('refuses %s', async (reason) => {
		const { owner, id, draft, clear } = await staged()
		let actor = owner
		switch (reason) {
			case 'different draft':
				draft.text += 'changed'
				break
			case 'busy':
				draft.sending = true
				break
			case 'left':
				address('/drive')
				break
			case 'logout':
				owner.close()
				break
			case 'unmounted':
				clear()
				break
			case 'other login':
				actor = await account('other')
				break
			case 'new tab':
				kind = 'navigate'
				break
			case 'unavailable':
				vi.spyOn(sessionStorage, 'setItem').mockImplementation(() => {
					throw new Error('denied')
				})
				break
		}
		leave()
		if (reason === 'restored from cache') window.dispatchEvent(new Event('pageshow'))
		address(reason === 'project' ? '/ai?project=1' : '/ai')
		expect(await takeRefresh(actor, id)).toBeUndefined()
		expect(store.has(key)).toBe(false)
	})
})
afterEach(() => {
	for (const owner of active) owner.close()
	active.clear()
	vi.restoreAllMocks()
	vi.unstubAllGlobals()
	store.clear()
})
describe('explicit single-reload text transfer', () => {
	it('uses the same verified login after renewal, and consumes the encrypted record exactly once', async () => {
		const { owner, entry, stage } = await setup()
		entry.preset = 'private-profile'
		entry.remotes = ['private-mcp']
		expect(hasChatDrafts(owner)).toBe(true)
		expect(store.size).toBe(0)
		const cancel = await stage()
		expect(cancel).toBeTypeOf('function')
		expect(hasChatDrafts(owner)).toBe(false)
		const record = store.get(name)!
		for (const secret of ['Station', chat, 'synthetic-current-login', 'private-profile', 'private-mcp'])
			expect(record).not.toContain(secret)
		const renewed = await account(undefined, 7, 2)
		expect(await takeRefresh(renewed, chat)).toBe(message)
		expect(await takeRefresh(renewed, chat)).toBeUndefined()
		expect(store.has(name)).toBe(false)
		cancel!()
		expect(hasChatDrafts(owner)).toBe(true)
	})
	it.each([
		'logout',
		'other account',
		'other login',
		'other chat',
		'other project',
		'expired',
		'clock change',
		'tampered',
		'new tab',
		'malformed',
	])('rejects %s', async (reason) => {
		const { owner, stage } = await setup()
		expect(await stage()).toBeTypeOf('function')
		let recipient = owner
		let dest = chat
		switch (reason) {
			case 'logout':
				owner.close()
				expect(store.has(name)).toBe(false)
				break
			case 'other account':
				recipient = await account(undefined, 8)
				break
			case 'other login':
				recipient = await account('other-login')
				break
			case 'other chat':
				dest = ''
				address('/ai')
				break
			case 'other project':
				address('/ai?chat=' + chat + '&project=2')
				break
			case 'expired':
				vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 181000)
				break
			case 'clock change':
				vi.spyOn(Date, 'now').mockReturnValue(Date.now() - 120000)
				break
			case 'tampered': {
				const parts = JSON.parse(store.get(name)!)
				parts[0] -= 50
				store.set(name, JSON.stringify(parts))
				break
			}
			case 'new tab':
				kind = 'navigate'
				break
			case 'malformed':
				store.set(name, '{')
				break
		}
		expect(await takeRefresh(recipient, dest)).toBeUndefined()
	})
	it('keeps the reload guard if typing continues or another conversation has unsent work', async () => {
		const { owner, entry, prepare, stage } = await setup()
		const first = stage()
		entry.text += ' typing'
		expect(await first).toBeUndefined()
		expect(store.has(name)).toBe(false)
		expect(await stage()).toBeTypeOf('function')
		entry.text += ' extra'
		expect(hasChatDrafts(owner)).toBe(true)
		composition(owner, '', 'second')
		expect(prepare()).toBeUndefined()
	})
	it('does not arm with an ambiguous request, active send, suspended draft, future redirect or denied storage', async () => {
		const { entry, prepare, stage, owner } = await setup()
		entry.pending = true
		expect(prepare()).toBeUndefined()
		entry.pending = false
		entry.attempt = { request: 'request', token: 'request-key', text: message }
		expect(prepare()).toBeUndefined()
		entry.attempt = undefined
		entry.parked = ''
		expect(prepare()).toBeUndefined()
		entry.parked = undefined
		address('/ai?chat=' + chat + '&chat=' + chat)
		expect(prepare()).toBeUndefined()
		address()
		expect(await prepare()!(() => false)).toBeUndefined()
		expect(store.has(name)).toBe(false)
		vi.spyOn(sessionStorage, 'setItem').mockImplementation(() => {
			throw new Error('denied')
		})
		expect(await stage()).toBeUndefined()
		expect(hasChatDrafts(owner)).toBe(true)
		expect(entry.text).toBe(message)
		expect(store.has(name)).toBe(false)
	})
})
