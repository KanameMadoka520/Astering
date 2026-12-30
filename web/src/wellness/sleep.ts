import { addCalendarDays, resolveCalendarWallTime } from '../calendar/calendar'
import { Failure } from '../core/session'
import { explain, timeIn, todayIn } from './model'
import type { SleepDay, SleepItem } from './types'

export const sleepKinds = ['night', 'nap', 'other'] as const
const labels = {
	night: ['夜间', 'Night'],
	nap: ['小睡', 'Nap'],
	other: ['其他', 'Other'],
}
export const sleepLabel = (kind: SleepItem['kind'], zh: boolean) => labels[kind][zh ? 0 : 1]
export function duration(minutes: number, zh: boolean) {
	const h = Math.floor(minutes / 60)
	const m = minutes % 60
	return [h ? h + (zh ? ' 小时' : 'h') : '', m || !h ? m + (zh ? ' 分' : 'm') : ''].filter(Boolean).join(' ')
}

export function initialTimes(kind: SleepItem['kind'], day: string, zone: string, now = new Date()) {
	const suggested = kind === 'night' ? '07:00' : kind === 'nap' ? '13:30' : '16:00'
	const current = timeIn(zone, now)
	const end = day + 'T' + (day === todayIn(zone, now) && current < suggested ? current : suggested)
	// These are editable wall-clock suggestions. Compute the actual elapsed time below.
	const from =
		kind === 'night'
			? addCalendarDays(day, -1) + 'T23:00'
			: new Date(Date.parse(end + 'Z') - (kind === 'nap' ? 30 : 60) * 60_000).toISOString().slice(0, 16)
	return { start: from < '1900-01-01' ? '1900-01-01T00:00' : from, end }
}

const errors = {
	wellness_time_invalid: [
		'所选时刻在这个时区不存在或重复出现，请调整时间。',
		'That time is skipped or repeated in this time zone. Choose another time.',
	],
	wellness_time_future: ['请选择现在或过去的时间。', 'Choose a time no later than now.'],
	wellness_sleep_duration: [
		'醒来时间应晚于入睡时间，单次睡眠不能超过 48 小时。',
		'Wake time must follow sleep onset by 1 minute to 48 hours.',
	],
	wellness_sleep_overlap: [
		'这段时间与已有睡眠记录重叠，请核对起止时间。',
		'This overlaps another sleep log. Check your start and end times.',
	],
}
export function sleepIssue(error: unknown, zh: boolean) {
	const detail = error instanceof Failure ? error.detail : error
	if (typeof detail === 'string' && Object.hasOwn(errors, detail))
		return errors[detail as keyof typeof errors][zh ? 0 : 1]
	return explain(error, zh)
}

export function elapsed(start: string, end: string, zone: string, now = Date.now()) {
	const from = resolveCalendarWallTime(start, zone)
	const to = resolveCalendarWallTime(end, zone)
	if (from.kind !== 'valid' || to.kind !== 'valid') return 'wellness_time_invalid'
	const finish = Date.parse(to.instant)
	if (finish > now) return 'wellness_time_future'
	const minutes = (finish - Date.parse(from.instant)) / 60_000
	if (minutes < 1 || minutes > 2880) return 'wellness_sleep_duration'
	return minutes
}

export function sleepTrend(days: SleepDay[], end: string, period: 7 | 30) {
	const index = new Map(days.map((day) => [day.day, day]))
	let logged = 0,
		total = 0,
		maximum = 0
	const series = Array.from({ length: period }, (_, i) => {
		const day = addCalendarDays(end, i - period + 1)
		const point = index.get(day)
		const minutes = point?.duration_minutes ?? 0
		if (minutes > 0) {
			logged++
			total += minutes
			maximum = Math.max(minutes, maximum)
		}
		const night = point?.night_minutes ?? 0
		const nap = point?.nap_minutes ?? 0
		return { day, minutes, night, nap, other: Math.max(0, minutes - night - nap) }
	})
	return {
		series,
		logged,
		average: logged ? Math.round(total / logged) : null,
		ceiling: Math.max(480, Math.ceil(maximum / 240) * 240),
	}
}
