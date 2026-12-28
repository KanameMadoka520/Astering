import { describe, expect, it } from 'vitest'
import { adjacentDate, calendarStep, position } from './position'

const address = (query: string) =>
	new URL('https://example.test/calendar?project=21&zoom=145&important=1&' + query)
const loc = (address: URL) => position(address.searchParams, '2026-03-19', 'agenda', 1)

describe('calendar page turns and relative commands', () => {
	it.each([
		['view=day&at=11:30', 'day', '2026-03-20'],
		['view=week&days=3', 'week', '2026-03-22'],
		['view=week&days=14', 'week', '2026-03-30'],
		['view=week&days=invalid', 'week', '2026-03-23'],
		['view=month', 'month', '2026-04-19'],
		['', 'agenda', '2026-04-02'],
		['view=invalid', 'agenda', '2026-04-02'],
	])('turns the same page as the controls from %s', (query, view, expected) => {
		const url = address(query)
		const start = url.href
		const active = loc(url)
		const next = calendarStep(url, active, { unit: 'page', direction: 1 })
		expect(next?.searchParams.get('view')).toBe(view)
		expect(next?.searchParams.get('date')).toBe(expected)
		expect(adjacentDate(active, 1)).toBe(expected)
		expect(next?.searchParams.get('at')).toBe(view === 'day' ? '11:30' : null)
		expect(url.href).toBe(start)
	})
	it.each([
		['day', 1, '2024-02-01', '08:20'],
		['week', -1, '2024-01-24', null],
		['month', 1, '2024-02-29', null],
	] as const)('uses the selected date and switches to %s', (unit, direction, date, at) => {
		const url = address('date=2024-01-15&view=month&selected=2024-01-31&at=08%3A20')
		const result = calendarStep(url, loc(url), { unit, direction })
		expect(Object.fromEntries(result!.searchParams)).toEqual({
			view: unit,
			date,
			project: '21',
			zoom: '145',
			important: '1',
			...(at ? { at } : {}),
		})
	})
	it('ignores a stale selection and an invalid time outside the active view', () => {
		const url = address('date=2024-03-01&view=week&selected=2024-02-01&at=25:65')
		const result = calendarStep(url, loc(url), { unit: 'day', direction: -1 })
		expect(result?.searchParams.get('date')).toBe('2024-02-29')
		expect(result?.searchParams.has('at')).toBe(false)
		expect(result?.searchParams.has('selected')).toBe(false)
	})
	it.each([
		['9997-12-31', 1],
		['1971-01-01', -1],
	] as const)('never leaves the selectable dates from %s', (date, direction) => {
		const url = address('view=day&date=' + date)
		for (const unit of ['page', 'day', 'week', 'month'] as const)
			expect(calendarStep(url, loc(url), { unit, direction })).toBeUndefined()
	})
})
