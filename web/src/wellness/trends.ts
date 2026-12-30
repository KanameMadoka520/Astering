import { addCalendarDays, addCalendarMonths } from '../calendar/calendar'
import type { DaySummary } from './types'

export const mealKinds = ['breakfast', 'lunch', 'dinner', 'snack'] as const
export type MealKind = (typeof mealKinds)[number]
export type TrendView = 'week' | 'monthDays' | 'calendar' | 'year'
export type TrendMetric = 'water' | 'meals'

const dayMs = 86_400_000

export function mondayIndex(day: string): number {
	return (new Date(day + 'T00:00:00Z').getUTCDay() + 6) % 7
}

export function trendDates(view: TrendView, anchor: string): string[] {
	if (view === 'calendar') {
		const first = anchor.slice(0, 7) + '-01'
		const nextMonth = addCalendarMonths(first, 1)
		const days = (Date.parse(nextMonth) - Date.parse(first)) / dayMs
		return Array.from({ length: days }, (_, index) => addCalendarDays(first, index))
	}
	const count = view === 'week' ? 7 : view === 'monthDays' ? 30 : 365
	return Array.from({ length: count }, (_, index) => addCalendarDays(anchor, index - count + 1))
}

export function indexSummaries(days: readonly DaySummary[]): ReadonlyMap<string, DaySummary> {
	return new Map(days.map((day) => [day.day, day]))
}

export function estimateFor(day: DaySummary | undefined): { low: number; high: number } | null {
	return day && day.kcal_count > 0 && day.kcal_low !== null && day.kcal_high !== null
		? { low: day.kcal_low, high: day.kcal_high }
		: null
}

export function summarize(dates: readonly string[], byDay: ReadonlyMap<string, DaySummary>, goal: number) {
	let waterDays = 0
	let waterTotal = 0
	let goalDays = 0
	let mealDays = 0
	let mealTotal = 0
	let estimated = 0
	for (const date of new Set(dates)) {
		const day = byDay.get(date)
		if (!day) continue
		if (day.water_count > 0) {
			waterDays++
			waterTotal += day.water_ml
			if (goal > 0 && day.water_ml >= goal) goalDays++
		}
		if (day.meal_count > 0) {
			mealDays++
			mealTotal += day.meal_count
			if (estimateFor(day)) estimated += day.kcal_count
		}
	}
	return {
		waterAverage: waterDays ? Math.round(waterTotal / waterDays) : null,
		waterDays,
		goalDays,
		mealDays,
		mealTotal,
		estimated,
		coverage: mealTotal ? Math.round((estimated / mealTotal) * 100) : null,
	}
}

export function intensity(day: DaySummary | undefined, metric: TrendMetric, goal: number): number {
	if (metric === 'meals') return Math.min(4, day?.meal_count ?? 0)
	if (!day?.water_count || goal <= 0) return 0
	return Math.min(4, Math.max(1, Math.floor((day.water_ml / goal) * 4)))
}

export function scaleTop(values: number[], minimum: number, step: number): number {
	return Math.ceil(Math.max(minimum, ...values) / step) * step
}
