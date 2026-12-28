import {
	addCalendarDays,
	addCalendarMonths,
	calendarRange,
	clampCalendarDate,
	type CalendarView,
} from './calendar'

export const views = ['month', 'week', 'day', 'agenda'] as const
export const defaultView = () => (matchMedia('(max-width:768px)').matches ? 'agenda' : 'week')

export function position(params: URLSearchParams, today: string, initial: CalendarView, week: number) {
	const date = clampCalendarDate(params.get('date')) ?? clampCalendarDate(today)!
	const raw = params.get('view')
	const view = views.find((v) => v === raw) ?? initial
	const d = Number(params.get('days'))
	const days = d === 3 || d === 14 ? d : 7
	const range = calendarRange(view, date, week, days)
	const selected = clampCalendarDate(params.get('selected'))
	const at = params.get('at')
	return {
		date,
		view,
		days,
		range,
		at: at && /^([01]\d|2[0-3]):[0-5]\d$/.test(at) ? at : '',
		selected: selected && range.dates.includes(selected) ? selected : date,
	}
}

type Position = ReturnType<typeof position>

// A page is the visible time span. In particular an agenda, three-day week
// and two-week grid must not all advance by the same number of days.
export function adjacentDate(p: Position, direction: -1 | 1) {
	return p.view === 'month'
		? addCalendarMonths(p.date, direction)
		: addCalendarDays(p.range.from, direction * p.range.dates.length)
}

export function calendarStep(
	current: URL,
	p: Position,
	{ unit, direction }: { unit: 'day' | 'week' | 'month' | 'page'; direction: -1 | 1 },
) {
	const view = unit === 'page' ? p.view : unit
	const date =
		unit === 'page'
			? adjacentDate(p, direction)
			: unit === 'month'
				? addCalendarMonths(p.selected, direction)
				: addCalendarDays(p.selected, direction * (unit === 'week' ? 7 : 1))
	if (clampCalendarDate(date) !== date) return
	const next = new URL(current)
	next.searchParams.set('date', date)
	next.searchParams.set('view', view)
	next.searchParams.delete('selected')
	if (view !== 'day' || !p.at) next.searchParams.delete('at')
	return next
}
