import { describe, it, expect } from 'vitest'
import { zoned, EMPTY } from '../views/schedule'
import { monthGrid, otherMonth, dueOn } from './due'
describe('task date sheet', () => {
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
		expect(dueOn(clock, '')).toBe(EMPTY)
	})
})
