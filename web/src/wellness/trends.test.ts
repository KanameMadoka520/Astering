import { describe, expect, it } from 'vitest'
import type { DaySummary } from './types'
import { estimateFor, indexSummaries, intensity, mondayIndex, summarize, trendDates } from './trends'

const first = '2024-02-29'
const second = '2024-03-01'
const third = '2024-03-02'

function day(date: string, values: Partial<DaySummary>): DaySummary {
	return {
		day: date,
		water_ml: 0,
		water_count: 0,
		meal_count: 0,
		breakfast: 0,
		lunch: 0,
		dinner: 0,
		snack: 0,
		kcal_low: null,
		kcal_high: null,
		kcal_count: 0,
		...values,
	}
}

describe('wellness trends', () => {
	it('uses inclusive civil dates through leap days, year boundaries and DST weekends', () => {
		const week = trendDates('week', '2024-03-12')
		expect(week).toEqual([
			'2024-03-06',
			'2024-03-07',
			'2024-03-08',
			'2024-03-09',
			'2024-03-10',
			'2024-03-11',
			'2024-03-12',
		])
		expect(trendDates('monthDays', '2025-01-03')[0]).toBe('2024-12-05')
		const year = trendDates('year', '2024-12-30')
		expect(year).toHaveLength(365)
		expect(year[0]).toBe('2024-01-01')
		expect(year.at(-1)).toBe('2024-12-30')
		expect(year).toContain(first)
		expect(mondayIndex(year[0])).toBe(0)
	})

	it('keeps only dates in the selected month, including future dates within it', () => {
		const dates = trendDates('calendar', '2024-02-03')
		expect(dates).toHaveLength(29)
		expect(dates[0]).toBe('2024-02-01')
		expect(dates.at(-1)).toBe(first)
		expect(mondayIndex(dates[0])).toBe(3)
	})

	it('excludes missing days from the water mean and avoids counting the same daily summary twice', () => {
		const byDay = indexSummaries([
			day(first, {
				water_ml: 1500,
				water_count: 3,
				meal_count: 3,
				kcal_count: 1,
				kcal_low: 200,
				kcal_high: 350,
			}),
			day(first, {
				water_ml: 1500,
				water_count: 3,
				meal_count: 3,
				kcal_count: 1,
				kcal_low: 200,
				kcal_high: 350,
			}),
			day(second, { water_ml: 500, water_count: 1, meal_count: 2 }),
			day(third, { meal_count: 2, kcal_count: 2, kcal_low: 620, kcal_high: 620 }),
		])
		expect(summarize([first, second, first, third, '2024-03-03'], byDay, 1500)).toEqual({
			waterAverage: 1000,
			waterDays: 2,
			goalDays: 1,
			mealDays: 3,
			mealTotal: 7,
			estimated: 3,
			coverage: 43,
		})
	})

	it('preserves explicit zero estimates and leaves missing estimates and coverage unknown', () => {
		expect(estimateFor(day(first, { meal_count: 1 }))).toBeNull()
		expect(estimateFor(day(first, { meal_count: 1, kcal_count: 1, kcal_low: 0, kcal_high: 0 }))).toEqual({
			low: 0,
			high: 0,
		})
		expect(summarize([first], new Map(), 1500).coverage).toBeNull()
		expect(summarize([first], new Map(), 1500).waterAverage).toBeNull()
	})

	it('reserves the strongest water level for reaching the actual goal and distinguishes missing records', () => {
		expect(intensity(undefined, 'water', 1500)).toBe(0)
		expect(intensity(day(first, { water_ml: 1499, water_count: 3 }), 'water', 1500)).toBe(3)
		expect(intensity(day(first, { water_ml: 1500, water_count: 3 }), 'water', 1500)).toBe(4)
		expect(intensity(day(first, { meal_count: 8 }), 'meals', 1500)).toBe(4)
	})
})
