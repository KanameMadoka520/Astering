import { describe, it, expect } from 'vitest'
import type { Publication, VisibleSlot, Free } from './model'
import { during, timetable } from './timetable'

const stamp = (day: number, hour = 0, minute = 0) =>
	new Date(Date.UTC(2026, 11, day, hour - 8, minute)).toISOString()
const occupied = (start: string, end: string): VisibleSlot => ({ kind: 'busy', start, end })
const due = (time: string): VisibleSlot => ({ kind: 'deadline', start: time, end: time })
function calendar(events: VisibleSlot[], free: Free[] = []): Publication {
	return { generated_at: stamp(26, 12), until: stamp(29), events, free, projects: [] }
}

describe('projecting a visible personal schedule', () => {
	it('starts on Shanghai midnight and includes listed morning events', () => {
		const page = calendar([occupied(stamp(26, 6), stamp(26, 8))])
		const days = timetable(page)
		expect(days).toHaveLength(3)
		expect(days[0].start).toBe(Date.parse(stamp(26)))
		expect(days[0].busyPath).toBe('M24 6H32')
		expect(days[0].hours).toBe(0)
		expect(days[0].freePath).toBe('')
	})
	it('keeps the original times and published aliases when filtering', () => {
		const entry = { ...occupied(stamp(26, 23, 59), stamp(28)), title: 'busy' }
		const page = calendar([entry])
		const days = timetable(page)
		expect(days.map((d) => d.activities)).toEqual([1, 1, 0])
		expect(days[0].busyPath).toBe('M95 6H96')
		expect(days[1].busyPath).toBe('M0 6H96')
		expect(during(page.events, days[1])).toEqual([entry])
		expect(during(page.events, days[2])).toEqual([])
		expect(during(page.events)).toBe(page.events)
	})
	it('classifies midnight deadlines exactly once without inventing busy intervals', () => {
		const page = calendar([due(stamp(27)), due(stamp(28, 23, 59))])
		const days = timetable(page)
		expect(days.map((d) => d.deadlines)).toEqual([0, 1, 1])
		expect(days.map((d) => d.busyPath)).toEqual(['', '', ''])
		expect(days[1].duePath).toBe('M0 1H1')
		expect(during(page.events, days[0])).toHaveLength(0)
		expect(during(page.events, days[2])).toHaveLength(1)
	})
	it('handles all-day events including leap days and year boundaries', () => {
		const page = calendar([{ ...occupied(stamp(28), stamp(29)), all_day: true }])
		expect(timetable(page).map((d) => d.activities)).toEqual([0, 0, 1])
		expect(timetable({ ...page, until: stamp(57) })).toHaveLength(31)
		expect(
			timetable({ ...page, generated_at: '2024-02-28T15:00:00+08:00', until: '2024-03-01T00:00:00+08:00' }),
		).toHaveLength(2)
	})
	it('merges overlapping ink without changing event counts', () => {
		const page = calendar([occupied(stamp(26, 8), stamp(26, 10)), occupied(stamp(26, 9), stamp(26, 11))])
		const [day] = timetable(page)
		expect(day.activities).toBe(2)
		expect(day.busyPath).toBe('M32 6H44')
	})
	it('uses only explicit available hours with exact time window filtering', () => {
		const item = { start: stamp(27, 8, 7), end: stamp(27, 9, 16) }
		const page = calendar([], [item])
		const days = timetable(page)
		expect(days.map((d) => d.freePath)).toEqual(['', 'M32 16H38', ''])
		expect(during(page.free, days[1])).toEqual([item])
	})
	it('leaves custom pages, old unusual periods, empty and huge spans untouched', () => {
		const page = calendar([due(stamp(27))])
		expect(timetable({ ...page, custom_layout: true })).toEqual([])
		expect(timetable({ ...page, until: stamp(29, 12) })).toEqual([])
		expect(timetable(calendar([]))).toEqual([])
		expect(timetable({ ...page, until: stamp(300000) })).toEqual([])
	})
})
