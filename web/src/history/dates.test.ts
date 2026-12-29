import { describe, it, expect } from 'vitest'
import { calendar, windowOf, filters, link, zoneFor, localDate } from './dates'
const parse = (query: string) => filters(new URLSearchParams(query), 2026)
describe('calendar civil dates', () => {
	it('ignores malformed dates, months and unknown query combinations', () => {
		expect(
			parse('year=2025&month=13&day=2025-02-29&page=-1&project=-4&tab=wrong&unknown=true'),
		).toMatchObject({
			tab: 'timeline',
			year: 2025,
			page: 1,
			project: undefined,
			day: undefined,
			month: undefined,
			unknown: undefined,
		})
		expect(parse('year=2024&day=2024-02-29').day).toBe('2024-02-29')
		expect(parse('tab=lifecycle&day=2026-03-01&unknown=true').day).toBeUndefined()
	})
	it('keeps only shared scope on tab changes', () => {
		const url = link(parse('year=2023&month=2&status=archived&day=2023-02-21&project=3&page=5&q=Lake'), {
			tab: 'lifecycle',
		})
		expect(url).toBe('/projects/history?tab=lifecycle&year=2023&project=3&q=Lake')
	})
	it('keeps the active record and page when changing the map presentation', () => {
		const active = parse('year=2024&month=2&status=archived&day=2024-02-29&project=3&page=5&q=Lake')
		const query = new URL(link(active, { view: 'terrain', page: active.page }), 'https://example.test')
		expect(parse(query.search.slice(1))).toEqual({ ...active, view: 'terrain' })
		expect(parse('view=invalid').view).toBe('calendar')
	})
	it('keeps disjoint spans, clips to month, ignores impossible dates and marks due dates separately', () => {
		const view = windowOf(2024, 2)
		expect(view.length).toBe(29)
		const spans = view.spans([
			{ start: '2023-12-01', end: '2024-02-03' },
			{ start: '2024-02-27', end: '2024-03-31' },
			{ start: '2024-02-30', end: '2024-03-31' },
		])
		expect(spans).toHaveLength(2)
		expect(spans[0].width).toBeCloseTo(300 / 29)
		expect(spans[1].left).toBeCloseTo(2600 / 29)
		expect(view.left('2024-01-31')).toBeUndefined()
		expect(view.left('2024-02-29')).toBeCloseTo(2850 / 29)
	})
	it('keeps day marks distinct from coverage and handles a 54 week leap year', () => {
		const grid = calendar(2012, {
			'2012-01-01': { deadlines: 2, deadline_projects: 1 },
			'2012-01-03': { scheduled_projects: 4 },
		})
		expect(grid).toHaveLength(366)
		expect(grid.at(-1)?.week).toBe(53)
		expect(grid[0]).toMatchObject({ level: 0, due: 2, projects: 1 })
		expect(grid[2].level).toBe(4)
		expect(calendar(2026, { '2026-01-01': 3 })[0].count).toBe(3)
	})
	it('uses the account year even around local midnight', () => {
		expect(localDate('Asia/Shanghai', Date.parse('2025-12-31T16:00:00Z'))).toBe('2026-01-01')
		expect(zoneFor('Bad/Zone')).toBe('GMT')
	})
})
