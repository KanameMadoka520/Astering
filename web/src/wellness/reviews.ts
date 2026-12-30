import type { WellnessReviewInput, WellnessFacts } from '@sdk/types.gen'
import { addCalendarDays, addCalendarMonths, parseCalendarDate } from '../calendar/calendar'
import { mondayIndex } from './trends'
import { duration } from './sleep'

export type Period = WellnessReviewInput['period']
export const periods = ['day', 'week', 'month', 'quarter', 'year', 'custom'] as const
const labels = {
	day: ['日', 'Day'],
	week: ['周', 'Week'],
	month: ['月', 'Month'],
	quarter: ['季度', 'Quarter'],
	year: ['年', 'Year'],
	custom: ['自选', 'Custom'],
} as const
export const periodLabel = (period: Period, zh: boolean) => labels[period][zh ? 0 : 1]
export function reviewName(period: Period, zh: boolean) {
	if (zh)
		return period === 'custom'
			? '自选时段复盘'
			: period === 'quarter'
				? '季度复盘'
				: periodLabel(period, true) + '报'
	return (
		{
			day: 'Daily',
			week: 'Weekly',
			month: 'Monthly',
			quarter: 'Quarterly',
			year: 'Annual',
			custom: 'Custom',
		}[period] + ' review'
	)
}
export function interval(period: Period, anchor: string, today: string, start: string, end: string) {
	if (period === 'custom') return { date_from: start, date_until: end }
	let first = anchor,
		last = anchor
	if (period === 'week') {
		first = addCalendarDays(anchor, -mondayIndex(anchor))
		last = addCalendarDays(first, 6)
	} else if (period !== 'day') {
		const months = period === 'month' ? 1 : period === 'quarter' ? 3 : 12
		const month = Number(anchor.slice(5, 7))
		first = addCalendarMonths(anchor.slice(0, 7) + '-01', -((month - 1) % months))
		last = addCalendarDays(addCalendarMonths(first, months), -1)
	}
	return { date_from: first, date_until: last > today ? today : last }
}
export function validInterval(from: string, until: string, today: string) {
	return (
		parseCalendarDate(from) === from &&
		parseCalendarDate(until) === until &&
		from >= '1900-01-01' &&
		until <= today &&
		from <= until &&
		(Date.parse(until) - Date.parse(from)) / 86_400_000 < 3660
	)
}
export function shiftPeriod(period: Period, day: string, delta: number) {
	if (period === 'week' || period === 'day') return addCalendarDays(day, delta * (period === 'week' ? 7 : 1))
	return addCalendarMonths(
		day.slice(0, 7) + '-01',
		delta * (period === 'month' ? 1 : period === 'quarter' ? 3 : 12),
	)
}
export function periodText(f: { date_from: string; date_until: string }) {
	const a = f.date_from,
		b = f.date_until
	return a === b ? a : a + ' – ' + (a.slice(0, 4) === b.slice(0, 4) ? b.slice(5) : b)
}
export type Metric = 'meal' | 'water' | 'sleep'
export function observed(row: WellnessFacts, series: Metric) {
	const count = series === 'meal' ? row.meal_days : series === 'sleep' ? row.sleep_days : row.water_days
	const total = series === 'meal' ? row.meal_count : series === 'sleep' ? row.sleep_minutes : row.water_ml
	return { count, total, average: count ? total / count : null }
}
export function measure(n: number | null, metric: Metric, zh: boolean) {
	if (n === null) return '—'
	if (metric === 'sleep') return duration(Math.round(n), zh)
	if (metric === 'water') return Math.round(n).toLocaleString(zh ? 'zh-CN' : 'en') + ' mL'
	return String(Math.round(n * 10) / 10) + (zh ? ' 餐' : n === 1 ? ' meal' : ' meals')
}
