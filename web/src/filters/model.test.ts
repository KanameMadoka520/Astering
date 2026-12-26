import { describe, it, expect } from 'vitest'
import { changes, draft, fields, filterID, projectID, listing, presets } from './model'
import { route } from '../core/navigation.svelte'
const read = (p: string) => route(new URL(p, 'https://example.test'))
describe('private saved filters', () => {
	it('distinguishes real projects, personal filters and reserved ids', () => {
		for (const id of [1, 9, 10, 1137]) {
			expect(filterID(projectID(id))).toBe(id)
			expect(read('/projects/' + projectID(id) + '/41?task=17')).toEqual({
				name: 'filters',
				project: projectID(id),
				view: 41,
				task: 17,
			})
			expect(read('/projects/' + projectID(id) + '/settings/delete?task=3')).toMatchObject({
				name: 'filters',
				task: null,
			})
		}
		expect(read('/filters/new').name).toBe('filters')
		for (const id of ['-01', '-1', '-0', '-99999999999999999999', '9'])
			expect(read('/projects/' + id).name).not.toBe('filters')
	})
	it('only shows personal projections, pins favorites without reordering input', () => {
		const data = [
			{ id: 7 },
			{ id: -3, title: 'Test' },
			{ id: -2, title: 'Test B', is_favorite: true },
			{ id: -1 },
			{ id: -4 },
		]
		expect(listing(data, 'test').map((p) => p.id)).toEqual([-2, -3])
		expect(listing(data, '').length).toBe(3)
		expect(data[0].id).toBe(7)
	})
	it('preserves empty expressions, compound ordering and revision test', () => {
		const d = draft({
			title: ' A ',
			filters: { filter: '', sort_by: ['priority', 'due_date'], order_by: ['desc'] },
		})
		expect(fields(d)).toMatchObject({
			title: 'A',
			filters: { filter: '', sort_by: ['priority', 'due_date'], order_by: ['desc', 'asc'] },
		})
		expect(changes(d, 'v1')[0]).toEqual({ op: 'test', path: '/updated', value: 'v1' })
	})
	it('keeps operator syntax and quoted usernames intact across locales', () => {
		const rules = (zh: boolean) => presets(zh, 'Li "a"').map((p) => p[1])
		expect(rules(true)).toEqual(rules(false))
		expect(rules(true)[1]).toContain(JSON.stringify('Li "a"'))
	})
})
