import { describe, it, expect } from 'vitest'
import { railPage, railSize } from './rail'

describe('Project navigation', () => {
	const rows = Array.from({ length: 10003 }, (_, index) => ({
		id: index + 1,
		title: '专案 ' + (index + 1),
		identifier: 'field' + (index + 1),
	}))
	it('starts on the selected item without rendering the entire catalog', () => {
		const page = railPage(rows, 9997, '')
		expect(page.rows.length).toBeLessThanOrEqual(railSize)
		expect(page.rows).toContain(rows[9996])
		expect(railPage(rows, 9997, '', 0).rows[0]).toBe(rows[0])
		expect(railPage(rows, 999999, '').rows[0]).toBe(rows[0])
	})
	it('locates titles, identifiers and ids beyond the visible page', () => {
		for (const term of ['专案 10003', '  FIELD10003 ', '#10003'])
			expect(railPage(rows, 8, term)).toMatchObject({ selected: 0, pages: 1, count: 1, rows: [rows.at(-1)] })
		expect(railPage(rows, 8, 'missing', 9)).toEqual({ selected: 0, pages: 1, count: 0, rows: [] })
	})
	it('shrinking or empty directories never strand the user on an empty page', () => {
		expect(railPage(rows.slice(0, 30), 5002, '', 12).rows).toHaveLength(6)
		expect(railPage([], undefined, '')).toEqual({ selected: 0, pages: 1, count: 0, rows: [] })
	})
})
