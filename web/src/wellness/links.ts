import { parseCalendarDate } from '../calendar/calendar'

export function linkedEntry(value: string | null) {
	if (!value || !/^[1-9]\d*$/.test(value)) return
	const id = Number(value)
	return Number.isSafeInteger(id) && String(id) === value ? id : undefined
}

export function mealLocation(url: string) {
	const parts = /^\/wellness\?day=(\d{4}-\d{2}-\d{2})&entry=([1-9]\d*)$/.exec(url)
	if (!parts || parts[0] !== url) return
	const [, day, value] = parts
	if (day >= '1900-01-01' && parseCalendarDate(day) === day && linkedEntry(value)) return url
}
