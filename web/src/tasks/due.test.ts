import { describe, it, expect } from 'vitest'
import { zoned, EMPTY } from '../views/schedule'
import { monthGrid, otherMonth, dueOn, dueShortcuts, preferredDueTime } from './due'
describe('task date sheet', () => {
	it('accepts a user-defined time including midnight and ignores invalid or unset values', () => {
		for (const time of ['00:00', '09:45', '12:00', '23:59'])
			expect(preferredDueTime({ default_due_time: time })).toBe(time)
		for (const time of [null, 0, '9:45', '', '24:00', '12:60', '00:00:00', '09:22 '])
			expect(preferredDueTime({ default_due_time: time })).toBeUndefined()
		for (const invalid of [undefined, null, false, '12:55', {}, []])
			expect(preferredDueTime(invalid)).toBeUndefined()
	})
	it('uses the account clock without overwriting existing timestamps or shifting through a gap', () => {
		const local = zoned('America/New_York')
		const time = preferredDueTime({ default_due_time: '09:45' })
		expect(dueOn(local, '2026-03-08', EMPTY, time)).toBe('2026-03-08T13:45:00.000Z')
		expect(dueOn(local, '2026-03-08', '2026-03-07T17:34:11Z', time)).toBe('2026-03-08T16:34:11.000Z')
		expect(dueOn(local, '2026-03-08', EMPTY, '02:30')).toBeUndefined()
	})
	it('starts on the configured weekday and clamps month jumps', () => {
		expect(monthGrid('2026-02-11', 0)[0]).toBe('2026-02-01')
		expect(monthGrid('2026-02-11', 1)[0]).toBe('2026-01-26')
		expect(otherMonth('2024-01-31', 1)).toBe('2024-02-29')
		expect(otherMonth('2026-03-31', -1)).toBe('2026-02-28')
		expect(otherMonth('1970-01-30', -1)).toBe('1970-01-30')
	})
	it('keeps wall time through DST or rejects ambiguous and missing times', () => {
		const clock = zoned('America/New_York')
		expect(dueOn(clock, '2026-03-08', '2026-03-07T15:02:09Z')).toBe('2026-03-08T14:02:09.000Z')
		expect(dueOn(clock, '2026-03-08', '2026-03-07T07:30:00Z')).toBeUndefined()
		expect(dueOn(clock, '2026-11-01', '2026-10-31T05:30:00Z')).toBeUndefined()
		expect(dueOn(clock, '2026-03-08', EMPTY)).toBe('2026-03-09T03:59:00.000Z')
		expect(dueOn(clock, '2026-03-08', EMPTY, '12:00')).toBe('2026-03-08T16:00:00.000Z')
		expect(dueOn(clock, '2026-03-08', '2026-03-07T15:02:09Z', '12:00')).toBe('2026-03-08T14:02:09.000Z')
		expect(dueOn(clock, '')).toBe(EMPTY)
	})
	it('keeps one shortcut per local day, skips elapsed choices and clamps month end', () => {
		const friday = dueShortcuts('2026-01-30', 20)
		expect(friday.slice(0, 2).map(({ day }) => day)).toEqual(['2026-01-30', '2026-01-31'])
		expect(friday.filter(({ day }) => day === '2026-01-31')).toHaveLength(1)
		expect(friday.at(-1)?.day).toBe('2026-02-28')
		const lateSunday = dueShortcuts('2026-02-01', 21)
		expect(lateSunday[0].day).toBe('2026-02-02')
		expect(lateSunday).toContainEqual({ day: '2026-02-07', title: ['Next weekend', '下周末'] })
	})
})
