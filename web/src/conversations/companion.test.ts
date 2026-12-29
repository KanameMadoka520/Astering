import { describe, it, expect, vi } from 'vitest'
import { SiteConnection } from '../core/siteConnection'
import type { Session } from '../core/session'
import type { Navigation } from '../core/navigation.svelte'
import {
	clampPanelGeometry,
	parseGeometry,
	defaultPanelGeometry,
	changePanelGeometry,
	type ResizeEdge,
} from './geometry'
import { chatLink, markRead, monitor, pageHints, status } from './companion'
import { Receipts, follow, forgetObserver } from './observer'
vi.mock('../core/session', () => ({ Failure: class Failure extends Error {} }))

describe('floating panel', () => {
	it('retains the old geometry key and rejects other storage data', () => {
		expect(parseGeometry('not a document')).toBeNull()
		expect(parseGeometry('{"x":0,"y":0,"width":0,"height":-1e9}')).toBeNull()
		const box = { x: 125, y: 123, width: 470, height: 517 }
		expect(parseGeometry(JSON.stringify({ ...box, chat: 'unknown' }))).toEqual(box)
	})
	it('never loses a handle off-screen while changing edges', () => {
		const viewport = { width: 1320, height: 840, left: 50, top: 25 }
		const initial = defaultPanelGeometry(viewport)
		for (const edge of ['n', 'nw', 'w', 'sw', 's', 'se', 'e', 'ne'] as ResizeEdge[]) {
			for (const v of [-1e6, 1e6]) {
				const rect = changePanelGeometry(initial, edge, v, -v, viewport)
				expect(rect.width).toBeGreaterThanOrEqual(360)
				expect(rect.height).toBeGreaterThanOrEqual(320)
				expect(rect.x).toBeGreaterThanOrEqual(viewport.left + 12)
				expect(rect.y).toBeGreaterThanOrEqual(64)
				expect(rect.x + rect.width).toBeLessThanOrEqual(viewport.left + viewport.width - 12)
				expect(rect.y + rect.height).toBeLessThanOrEqual(viewport.top + viewport.height - 12)
			}
		}
		const narrow = clampPanelGeometry(initial, { ...viewport, width: 801, height: 282 })
		expect(narrow.height).toBeLessThan(260)
	})
	it('includes only fixed page names and positive identifiers', () => {
		const nav = {
			current: { name: 'project', project: 6, view: 35, task: 11 },
			url: new URL('https://local.test/projects/6/35?task=11&secret=private#notice'),
		} as Navigation
		expect(chatLink(nav, 'abc')).toEqual('/ai?chat=abc&project=6')
		expect(JSON.parse(pageHints(nav).page_context)).toEqual({
			page: 'project',
			project_id: 6,
			view_id: 35,
			task_id: 11,
		})
		expect(JSON.parse(pageHints(nav, 7).page_context)).toEqual({ page: 'project', project_id: 7 })
		expect(pageHints(nav, 7, { project_tasks: 'off' })).toEqual({ project_id: undefined, page_context: '' })
		const chat = {
			current: { name: 'ai' },
			url: new URL('https://local.test/ai?project=6&chat=abc'),
		} as Navigation
		expect(JSON.parse(pageHints(chat).page_context)).toEqual({ page: 'ai', project_id: 6 })
		expect(chatLink(chat, 'def')).toEqual('/ai?chat=def&project=6')
		expect(chatLink(chat)).toEqual('/ai?project=6')
		chat.url.search = 'project=-1&source=voice&secret=private'
		expect(chatLink(chat, 'def')).toEqual('/ai?chat=def')
	})
})

describe('session observers', () => {
	it('refreshes a verified local receipt once, never an old compaction', () => {
		const ledger = new Receipts(false)
		const op = { id: 'a', tool: 'update_task', status: 'succeeded' as const, verified: true }
		for (const v of [
			{ ...op, external: {} },
			{ ...op, verified: false },
			{ ...op, id: undefined },
		])
			expect(ledger.take({ operations: [v] })).toBeUndefined()
		expect(ledger.take({ operations: [op] })).toBeDefined()
		expect(ledger.take({ operations: [op] })).toBeUndefined()
		expect(new Receipts(true).take({ operations: [op] })).toBeUndefined()
	})
	it('selects only new receipts after a review and pairs repeated calls from the end', () => {
		const op = {
			id: 'a',
			tool: 'save_project_version',
			arguments: '{}',
			status: 'succeeded' as const,
			verified: true,
		}
		const first = { tool: op.tool, arguments: '{}', success: true, result: 'old' }
		const second = { ...first, result: 'new' }
		const seed = { operations: [op], actions: [first] }
		const next = { ...op, id: 'b' }
		const ledger = new Receipts(false, seed)
		const run = { operations: [op, next], actions: [first, second] }
		expect(ledger.take(run)).toEqual({ operations: [next], actions: [second] })
		expect(ledger.take(run)).toBeUndefined()
	})
	it('does not erase working or approval state for a late read response', () => {
		const s = { signal: new AbortController().signal } as Session
		const seen = vi.fn()
		monitor(s, 'a', seen)
		for (const next of ['waiting', 'working', 'unread'] as const) {
			status(s, 'a', next, 'first')
			markRead(s, 'a', 'first')
			expect(seen).toHaveBeenLastCalledWith(next === 'unread' ? '' : next)
		}
	})
	it('retains the newest unread reply when a previous acknowledgement arrives', () => {
		const s = { signal: new AbortController().signal } as Session
		const seen = vi.fn()
		const separate = vi.fn()
		monitor(s, 'a', seen)
		monitor(s, 'b', separate)
		status(s, 'a', 'unread', 'first')
		status(s, 'a', 'unread', 'latest')
		status(s, 'b', 'unread', 'independent')
		markRead(s, 'a', 'first')
		expect(seen.mock.calls).toEqual([[''], ['unread']])
		markRead(s, 'a', 'latest')
		expect(seen).toHaveBeenLastCalledWith('')
		expect(separate).toHaveBeenLastCalledWith('unread')
	})
	it('only shares listeners within the same login and cancels on account switch', () => {
		vi.stubGlobal('navigator', { onLine: true })
		try {
			const a = new AbortController(),
				b = new AbortController()
			const first = { signal: a.signal, site: new SiteConnection(a.signal) } as Session,
				second = { signal: b.signal, site: new SiteConnection(b.signal) } as Session
			const firstStatus = vi.fn(),
				secondStatus = vi.fn()
			monitor(first, 'a', firstStatus)
			monitor(second, 'a', secondStatus)
			const read = vi.fn((_signal: AbortSignal) => new Promise<boolean>(() => {}))
			const detach = follow(first, 'a', 'turn', false, read, vi.fn(), vi.fn())
			follow(first, 'a', 'turn', false, read, vi.fn(), vi.fn())
			detach()
			expect(read).toHaveBeenCalledOnce()
			expect(firstStatus).toHaveBeenLastCalledWith('working')
			expect(secondStatus).toHaveBeenLastCalledWith('')
			follow(second, 'a', 'turn', false, read, vi.fn())
			expect(read).toHaveBeenCalledTimes(2)
			expect(read.mock.calls[0][0].aborted).toBe(false)
			a.abort()
			expect(read.mock.calls[0][0].aborted).toBe(true)
			expect(read.mock.calls[1][0].aborted).toBe(false)
			forgetObserver(second, 'a')
			expect(read.mock.calls[1][0].aborted).toBe(true)
			expect(secondStatus).toHaveBeenLastCalledWith('')
		} finally {
			vi.unstubAllGlobals()
		}
	})
})
