import type { WellnessFacts } from '@sdk/types.gen'
import { describe, expect, it, vi } from 'vitest'
import { addCalendarDays } from '../calendar/calendar'
import { interval, measure, observed, periodText, reviewName, shiftPeriod, validInterval } from './reviews'
vi.mock('../core/session', () => ({ Failure: class Failure extends Error {} }))

describe('private review ranges', () => {
	it('starts weeks on Monday even across years, and ends current periods today', () => {
		const now = '2026-01-03'
		expect(interval('week', now, now, '', '')).toEqual({ date_from: '2025-12-29', date_until: now })
		expect(interval('week', '2025-12-21', now, '', '')).toEqual({
			date_from: '2025-12-15',
			date_until: '2025-12-21',
		})
		expect(interval('month', now, now, '', '')).toEqual({ date_from: '2026-01-01', date_until: now })
		expect(interval('year', now, now, '', '')).toEqual({ date_from: '2026-01-01', date_until: now })
	})
	it('resolves leap years, quarters and the first day of adjacent periods', () => {
		expect(interval('month', '2024-02-14', '2026-01-01', '', '')).toEqual({
			date_from: '2024-02-01',
			date_until: '2024-02-29',
		})
		expect(interval('quarter', '2025-11-21', '2026-01-01', '', '')).toEqual({
			date_from: '2025-10-01',
			date_until: '2025-12-31',
		})
		expect(shiftPeriod('quarter', '2026-01-01', -1)).toBe('2025-10-01')
		expect(shiftPeriod('year', '2024-01-01', 1)).toBe('2025-01-01')
		expect(shiftPeriod('week', '2025-12-29', 1)).toBe('2026-01-05')
	})
	it('bounds inclusive custom intervals even when leap years are involved', () => {
		const from = '2012-01-01',
			until = addCalendarDays(from, 3659),
			today = '2026-01-01'
		expect(interval('custom', today, today, from, until)).toEqual({ date_from: from, date_until: until })
		expect(validInterval(from, until, today)).toBe(true)
		expect(validInterval(from, addCalendarDays(from, 3660), today)).toBe(false)
		for (const [a, b] of [
			['', today],
			['2025-02-29', today],
			[today, '2026-01-02'],
			[today, '2025-11-01'],
		])
			expect(validInterval(a, b, today)).toBe(false)
	})
	it('prints unambiguous date intervals and localised report names', () => {
		expect(periodText({ date_from: '2025-12-31', date_until: '2026-01-01' })).toBe('2025-12-31 – 2026-01-01')
		expect(periodText({ date_from: '2025-12-31', date_until: '2025-12-31' })).toBe('2025-12-31')
		expect(reviewName('custom', true)).toBe('自选时段复盘')
		expect(reviewName('month', false)).toBe('Monthly review')
	})
	it('uses the logged days of each series and distinguishes empty dates from zero', () => {
		const row = {
			meal_count: 5,
			meal_days: 3,
			sleep_days: 2,
			sleep_minutes: 870,
			water_days: 0,
			water_ml: 0,
		} as WellnessFacts
		expect(observed(row, 'meal').average).toBeCloseTo(5 / 3)
		expect(measure(observed(row, 'sleep').average, 'sleep', true)).toBe('7 小时 15 分')
		expect(measure(observed(row, 'water').average, 'water', false)).toBe('—')
		expect(measure(0, 'water', false)).toBe('0 mL')
	})
})
