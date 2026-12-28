import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Project } from '@sdk/types.gen'

import {
	catalogPlace,
	catalogRows,
	catalogStats,
	readProjectStatus,
	saveCatalog,
	writeProjectStatus,
} from './catalog'
const rows: Project[] = [
	{ id: 4, title: '南部测绘', identifier: 'SUN-17', is_favorite: true },
	{ id: 15, title: 'Archive', is_archived: true, is_favorite: true },
	{ id: 41, title: 'North Survey', identifier: 'MOTION' },
]
const state = { id: 4, text: '测绘', compact: false, pinned: true, status: 'active', recent: true } as const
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
		expect(catalogRows(rows, 'active', false, ' #4 ')).toEqual([rows[0]])
		expect(catalogRows(rows, 'active', false, 'sun-17')).toEqual([rows[0]])
		expect(catalogRows(rows, 'active', false, '测绘')).toEqual([rows[0]])
		expect(catalogRows(rows, 'active', false, 'nORth')).toEqual([rows[2]])
		expect(catalogRows(rows, 'active', true, '')).toEqual([rows[0]])
		expect(catalogRows(rows, 'archived', true, '')).toEqual([rows[1]])
	})
	it('counts completed and archived independently and combines status with search', () => {
		const completed = { id: 60, title: 'Closed', is_completed: true }
		const both = {
			id: 88,
			title: 'Stored',
			is_completed: true,
			is_archived: true,
			description: '<p>last audit</p>',
		}
		const all = [...rows, completed, both]
		expect(catalogStats(all)).toEqual({
			counts: { active: 2, completed: 2, archived: 2, all: 5 },
			overlap: true,
		})
		expect(catalogRows(all, 'completed', false, '')).toEqual([completed, both])
		expect(catalogRows(all, 'archived', false, 'audit')).toEqual([both])
		expect(catalogRows(all, 'active', false, 'Closed')).toEqual([])
	})
	it('keeps status per account and falls back when storage fails', () => {
		const storage = new Map<string, string>()
		vi.stubGlobal('localStorage', {
			getItem: (key: string) => storage.get(key),
			setItem: (key: string, value: string) => storage.set(key, value),
		})
		writeProjectStatus('all', 4)
		expect(readProjectStatus(4)).toBe('all')
		expect(readProjectStatus(15)).toBe('active')
		expect(readProjectStatus()).toBe('active')
		vi.stubGlobal('localStorage', {
			getItem: () => {
				throw new Error('restricted')
			},
			setItem: () => {
				throw new Error('restricted')
			},
		})
		expect(readProjectStatus(4)).toBe('active')
		expect(() => writeProjectStatus('completed', 4)).not.toThrow()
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
