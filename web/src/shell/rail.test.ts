import { describe, it, expect } from 'vitest'
import { projectBranches, projectOrder, railPage, railSize } from './rail'

describe('Project navigation', () => {
	it('fits a shared project between visible neighbours across pages without changing its parent', () => {
		const projects = Array.from({ length: 28 }, (_, index) => ({
			id: index + 1,
			parent_project_id: 7,
			position: (index + 1) * 65536,
			max_permission: 1,
			updated: 'x',
		}))
		expect(projectOrder(projects, 23, 24)).toMatchObject({ id: 24, parent: 7, position: 25.5 * 65536 })
		expect(projectOrder(projects, 27, 0)?.position).toBeLessThan(65536)
		expect(projectOrder(projects, 0, 27)?.position).toBeGreaterThan(28 * 65536)
		projects[24].position = projects[25].position
		expect(projectOrder(projects, 23, 24)).toBeUndefined()
		projects[23].max_permission = 0
		expect(projectOrder(projects, 23, 20)).toBeUndefined()
	})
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
	it('folds descendants independently of catalog order and leaves unavailable ancestors out', () => {
		const catalog = [
			{ id: 3, parent_project_id: 2 },
			{ id: 1 },
			{ id: 5, parent_project_id: 9000 },
			{ id: 2, parent_project_id: 1 },
			{ id: 4, parent_project_id: 4 },
			{ id: 6, parent_project_id: 7 },
			{ id: 7, parent_project_id: 6 },
		]
		const folded = projectBranches(catalog, new Set([1]))
		expect(folded.get(1)).toEqual({ depth: 0, hidden: false, hasChildren: true })
		expect(folded.get(2)).toEqual({ depth: 1, hidden: true, hasChildren: true })
		expect(folded.get(3)).toEqual({ depth: 2, hidden: true, hasChildren: false })
		expect(folded.get(5)).toEqual({ depth: 0, hidden: false, hasChildren: false })
		expect(folded.get(4)).toEqual({ depth: 0, hidden: false, hasChildren: false })
		expect(folded.has(6)).toBe(false)
		expect(projectBranches(catalog, new Set([2])).get(2)?.hidden).toBe(false)
		expect(projectBranches(catalog, new Set([2])).get(3)?.hidden).toBe(true)
	})
})
