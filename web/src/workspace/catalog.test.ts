import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Project } from '@sdk/types.gen'

import { catalogPlace, catalogRows, saveCatalog } from './catalog'
const rows: Project[] = [
	{ id: 4, title: '南部测绘', identifier: 'SUN-17', is_favorite: true },
	{ id: 15, title: 'Archive', is_archived: true, is_favorite: true },
	{ id: 41, title: 'North Survey', identifier: 'MOTION' },
]
const state = { id: 4, text: '测绘', compact: false, pinned: true, archived: false, recent: true }
function session(guest = false) {
	return { signal: new AbortController().signal, guest: guest ? 1 : undefined }
}
function memory() {
	vi.stubGlobal('history', {
		state: { asteringIndex: 8 },
		replaceState(this: { state: unknown }, next: unknown) {
			this.state = next
		},
	})
}
afterEach(() => vi.unstubAllGlobals())
describe('Project index', () => {
	it('handles project IDs without matching prefixes and preserves mixed language and flags', () => {
		expect(catalogRows(rows, false, false, ' #4 ')).toEqual([rows[0]])
		expect(catalogRows(rows, false, false, 'sun-17')).toEqual([rows[0]])
		expect(catalogRows(rows, false, false, '测绘')).toEqual([rows[0]])
		expect(catalogRows(rows, false, false, 'nORth')).toEqual([rows[2]])
		expect(catalogRows(rows, false, true, '')).toEqual([rows[0]])
		expect(catalogRows(rows, true, true, '')).toEqual([rows[1]])
	})
	it('keeps queries and IDs out of the history marker, does not transfer across sessions or scenes', () => {
		memory()
		const user = session()
		saveCatalog(user, state)
		expect(history.state).toEqual({ asteringIndex: 8, asteringCatalog: expect.stringMatching(/^\d+\.\d+$/) })
		expect(catalogPlace(session(), rows, false)).toBeUndefined()
		expect(catalogPlace(user, rows, true)).toBeUndefined()
		expect(catalogPlace(user, rows, false)).toEqual(state)
		expect(catalogPlace(user, rows, false)).toBeUndefined()
	})
	it('never restores unknown projects or guest sessions', () => {
		memory()
		const guest = session(true)
		saveCatalog(guest, state)
		expect(history.state).toEqual({ asteringIndex: 8 })
		const user = session()
		saveCatalog(user, state)
		expect(catalogPlace(user, rows.slice(1), false)).toBeUndefined()
		expect(catalogPlace(user, rows, false)).toBeUndefined()
	})
	it('retains a bounded recent history and fails closed on a denied history write', () => {
		memory()
		const user = session()
		saveCatalog(user, state)
		const first = history.state
		for (let i = 0; i < 12; i++) saveCatalog(user, state)
		history.replaceState(first, '')
		expect(catalogPlace(user, rows, false)).toBeUndefined()
		history.replaceState = () => {
			throw new Error('restricted')
		}
		expect(() => saveCatalog(user, state)).not.toThrow()
	})
})
