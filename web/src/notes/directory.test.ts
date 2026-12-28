import { describe, expect, it, vi } from 'vitest'
import type { Session } from '../core/session'
import type { NoteCommand } from '../speech/language/noteCommand'
import { attachDirectory, locateNote, type BrowseNotes } from './directory'
import { directorySize } from './link'

const next = { kind: 'noteStep', unit: 'note', direction: 1 } as const
const previous = { ...next, direction: -1 } as const
const step = { ...next, unit: 'page' } as const
const index = (position: number) => ({ kind: 'noteIndex', position }) as const
const page = (page: number) => ({ kind: 'notePage', page }) as const

function harness() {
	const session = {} as Session
	const lifetime = new AbortController()
	const load = vi.fn(async (n: number) => ({
		items: Array.from({ length: n === 3 ? 2 : directorySize }, (_, i) => ({
			id: 173 + i + directorySize * (n - 1),
			title: 'Line ' + n + '.' + (i + 1),
		})),
		pages: 3,
	}))
	const outside = vi.fn<BrowseNotes>(() => {
		throw new Error('unfiltered request')
	})
	const shown = {
		page: 1,
		active: 173,
		visible: {
			items: [
				{ id: 173, title: 'Pinned' },
				{ id: 203, title: 'Second' },
			],
			pages: 1,
		},
		load,
		current: () => true,
	}
	attachDirectory(session, () => shown, lifetime.signal)
	const open = (c: NoteCommand) => locateNote(c, session, true, outside, () => {})
	return { session, lifetime, load, outside, shown, open }
}

describe('navigate within the active note directory', () => {
	it('respects pin order and the actual filtered page without another read', async () => {
		const { open, load, outside } = harness()
		expect(await open(next)).toEqual({ path: '/notes/203', page: 'note', label: 'Second' })
		expect(await open(index(1))).toMatchObject({ path: '/notes/173' })
		expect(await open(previous)).toBeUndefined()
		expect(await open(step)).toBeUndefined()
		expect(await open(page(1))).toMatchObject({ path: '/notes', page: 'notes' })
		expect(load).not.toHaveBeenCalled()
		expect(outside).not.toHaveBeenCalled()
	})
	it('reads only the destination page even for a long jump and crosses both ways', async () => {
		const { open, load, shown } = harness()
		shown.visible = await load(1)
		load.mockClear()
		expect(await open(index(62))).toMatchObject({ path: '/notes/234?page=3' })
		expect(load.mock.calls).toEqual([[3]])
		expect(await open(index(63))).toBeUndefined()
		shown.page = 3
		shown.visible = await load(3)
		shown.active = 233
		expect(await open(previous)).toMatchObject({ path: '/notes/232?page=2' })
		expect(await open(next)).toMatchObject({ path: '/notes/234?page=3' })
		shown.active = 234
		expect(await open(next)).toBeUndefined()
		shown.active = 0
		expect(await open(next)).toMatchObject({ path: '/notes/233?page=3' })
		shown.active = 999
		expect(await open(previous)).toBeUndefined()
	})
	it('refuses late results after a filter change, disposal or a fresh mount', async () => {
		for (const change of ['search', 'detach', 'replace']) {
			const { session, lifetime, shown, open, outside } = harness()
			shown.visible.pages = 3
			const pending = open(step)
			if (change === 'search') shown.current = () => false
			if (change === 'detach') lifetime.abort()
			if (change === 'replace') attachDirectory(session, () => undefined, new AbortController().signal)
			expect(await pending).toBeUndefined()
			expect(await open(index(1))).toBeUndefined()
			expect(outside).not.toHaveBeenCalled()
		}
	})
	it('keeps a segment match and never leaks search text into the URL', async () => {
		const { open, shown } = harness()
		Object.assign(shown.visible.items[1], { matched_segment_id: 904 })
		expect(await open(next)).toMatchObject({ path: '/notes/203?segment=904&section=transcript' })
	})
	it('never falls back to global notes on an inactive library or a different session', async () => {
		const { session, lifetime, outside, shown, open } = harness()
		const other = {} as Session
		expect(await locateNote(next, other, true, outside, () => {})).toBeUndefined()
		const life2 = new AbortController()
		attachDirectory(session, () => shown, life2.signal)
		lifetime.abort()
		expect(await open(next)).toMatchObject({ path: '/notes/203' })
		life2.abort()
		expect(await open(next)).toBeUndefined()
		expect(outside).not.toHaveBeenCalled()
	})
	it('bounds an explicit request from another surface and checks after the fetch', async () => {
		const { session, load } = harness()
		const check = vi.fn()
		const result = await locateNote(page(3), session, false, load, check)
		expect(result?.path).toEqual('/notes?page=3')
		expect(check).toHaveBeenCalledTimes(2)
		for (const n of [0, -1, 1.2, 10001, Infinity, NaN])
			expect(await locateNote(page(n), session, false, load, check)).toBeUndefined()
		expect(load.mock.calls).toEqual([[3]])
	})
})
