import { localize } from '../i18n/messages.svelte'
import { dateShift, isDay, tick, EMPTY, type Clock, type DateKey } from '../views/schedule'

const labels = {
	start_date: ['task.attributes.startDate', 'Start date', '开始日期'],
	end_date: ['task.attributes.endDate', 'End date', '结束日期'],
	due_date: ['task.attributes.dueDate', 'Due date', '截止日期'],
} as const
export function dateLabel(field: DateKey, zh: boolean) {
	const [key, en, cn] = labels[field]
	return localize(key, zh ? cn : en)
}

export function monthGrid(cursor: string, weekStart: number) {
	const first = cursor.slice(0, 8) + '01'
	const offset = (tick(first) + 4 - weekStart + 7) % 7
	return Array.from({ length: 42 }, (_, i) => dateShift(first, i - offset))
}
export function otherMonth(cursor: string, direction: number) {
	const first = cursor.slice(0, 8) + '01'
	const start = dateShift(first, direction > 0 ? 32 : -1).slice(0, 8) + '01'
	if (!isDay(start)) return cursor
	const last = dateShift(dateShift(start, 32).slice(0, 8) + '01', -1)
	return dateShift(start, Math.min(Number(cursor.slice(-2)), Number(last.slice(-2))) - 1)
}
/** Only explicit, valid wall times override the calendar and shortcut defaults. */
export function preferredDueTime(settings: unknown): string | undefined {
	if (!settings || typeof settings !== 'object' || !('default_due_time' in settings)) return
	const time = settings.default_due_time
	if (typeof time === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(time)) return time
}

export function dueOn(clock: Clock, day: string, current?: string, fallbackTime = '23:59') {
	if (!day) return EMPTY
	if (!isDay(day)) return
	const previous = clock.local(current)
	if (previous.startsWith(day)) return current
	return clock.utc(day + (previous.slice(10) || `T${fallbackTime}:00`))
}

export function dueShortcuts(today: string, hour: number) {
	const weekday = (tick(today) + 4) % 7
	const saturday = (6 - weekday + 7) % 7
	const nextMonth = otherMonth(today, 1)
	const options = [
		{ day: today, title: ['Today', '今天'] },
		{ day: dateShift(today, 1), title: ['Tomorrow', '明天'] },
		{ day: dateShift(today, (8 - weekday) % 7), title: ['Next Monday', '下周一'] },
		{ day: dateShift(today, saturday % 6), title: ['This weekend', '本周末'] },
		{ day: dateShift(today, weekday > 0 && weekday < 5 ? 2 : 0), title: ['Later this week', '本周晚些时候'] },
		{ day: dateShift(today, 7), title: ['Next week', '下周'] },
		{ day: dateShift(today, saturday + (weekday === 0 ? 0 : 7)), title: ['Next weekend', '下周末'] },
		{ day: dateShift(nextMonth.slice(0, 8) + '01', -1), title: ['End of the month', '本月底'] },
		{ day: nextMonth, title: ['In a month', '一个月后'] },
	]
	const shown = new Set<string>()
	return options.filter(({ day }) => {
		if (shown.has(day) || (day === today && hour >= 21)) return false
		shown.add(day)
		return true
	})
}
