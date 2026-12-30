import { describe, it, expect, vi } from 'vitest'
import {
	calories,
	defaultMeal,
	destination,
	label,
	presets,
	rangeFor,
	selectedDay,
	stamp,
	timeIn,
	todayIn,
	weekOf,
} from './model'

vi.mock('../core/session', () => ({ Failure: class Failure extends Error {} }))

describe('wellness journal', () => {
	it('uses the account clock at midnight and through the autumn clock change', () => {
		const now = new Date('2024-12-31T16:01:00Z')
		expect(todayIn('Asia/Shanghai', now)).toBe('2025-01-01')
		expect(todayIn('UTC', now)).toBe('2024-12-31')
		expect(timeIn('Asia/Shanghai', now)).toBe('00:01')
		expect(stamp(now.toISOString(), 'Asia/Shanghai', true)).toContain('2025年1月1日')
		expect(timeIn('America/New_York', '2024-11-03T05:30:00Z')).toBe('01:30')
		expect(timeIn('America/New_York', '2024-11-03T06:30:00Z')).toBe('01:30')
	})
	it('anchors days and periods to civil dates and drops invalid or future links', () => {
		for (const date of ['1899-12-31', '2024-02-31', '2028-01-01', '2024-01-01T10:00', '', null]) {
			expect(selectedDay(date, '2025-01-01')).toBe('2025-01-01')
		}
		expect(selectedDay('2024-02-29', '2025-01-01')).toBe('2024-02-29')
		expect(weekOf('2025-01-01')[0]).toBe('2024-12-30')
		expect(rangeFor('2025-01-01', false)).toEqual({ start: '2024-12-30', end: '2025-01-05' })
		expect(rangeFor('2024-12-30', true)).toEqual({ start: '2024-01-01', end: '2024-12-31' })
		expect(destination('day')).toBe('/wellness')
		expect(destination('trends', '2025-01-01')).toBe('/wellness?tab=trends&day=2025-01-01')
	})
	it('keeps absent estimates, zero, single numbers and ranges distinct', () => {
		expect(calories(null, null)).toBe('—')
		expect(calories(0, 0)).toBe('0')
		expect(calories(219, 219)).toBe('219')
		expect(calories(410, 560)).toBe('410–560')
	})
	it('suggests a meal without changing personal preferences', () => {
		expect(['04:59', '05:00', '11:00', '15:00', '17:00', '22:00'].map(defaultMeal)).toEqual([
			'snack',
			'breakfast',
			'lunch',
			'snack',
			'dinner',
			'snack',
		])
		for (const key of presets) expect(label(key, true)).not.toBe(label(key, false))
	})
})
