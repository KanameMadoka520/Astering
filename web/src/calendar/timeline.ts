import { calendarTimeLabel, resolveCalendarWallTime, type CalendarDay } from './calendar'
import type { Lang } from '../board/types'

export const dayMinutes = (day: CalendarDay) => (Date.parse(day.end_at) - Date.parse(day.start_at)) / 60000

// Slot labels depend on civil day boundaries and the account timezone,
// never on zoom, column width, task updates or the selected heading.
export function hourTicks(day: CalendarDay, zone: string, lang: Lang) {
	const minutes = dayMinutes(day)
	const start = Date.parse(day.start_at)
	const regular = minutes === 1440 && calendarTimeLabel(new Date(start), zone, lang) === '00:00'
	return Array.from({ length: Math.ceil(minutes / 60) }, (_, hour) => {
		const minute = hour * 60
		if (regular) {
			const time = String(hour).padStart(2, '0') + ':00'
			return { minute, time, spoken: time, offset: '' }
		}
		const instant = new Date(start + minute * 60000)
		const time = calendarTimeLabel(instant, zone, lang)
		const spoken = calendarTimeLabel(instant, zone, lang, false, true)
		return { minute, time, spoken, offset: spoken.replace(time, '').trim() }
	})
}

// Only a navigation target may anchor to the first occurrence of a repeated
// local time. Creating or editing a task still needs an explicit offset.
export function focusMinute(day: CalendarDay, target: string, zone: string) {
	const requested = resolveCalendarWallTime(target, zone)
	const instant =
		requested.kind === 'valid'
			? requested.instant
			: requested.kind === 'ambiguous'
				? requested.instants[0]
				: undefined
	if (!instant) return
	const minutes = (Date.parse(instant) - Date.parse(day.start_at)) / 60000
	return minutes >= 0 && minutes < dayMinutes(day) ? minutes : undefined
}

// Kept by a mounted calendar, never shared across sessions or persisted.
export class TimelinePositions {
	private positions = new Map<string, { minutes: number; columns: number }>()
	save(key: string, minutes: number, columns: number) {
		this.positions.delete(key)
		this.positions.set(key, { minutes, columns })
		if (this.positions.size > 16) this.positions.delete(this.positions.keys().next().value!)
	}
	get(key: string) {
		return this.positions.get(key)
	}
}
