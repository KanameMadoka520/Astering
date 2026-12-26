import type { Lang, Project } from '../board/types'
import type { Session } from '../core/session'
import type { Navigation } from '../core/navigation.svelte'
import {
	addCalendarDays,
	calendarDateLabel,
	calendarRange,
	calendarTimeLabel,
	clampCalendarDate,
	type CalendarView,
	type CalendarSegment,
} from './calendar'
import type { CalendarTask } from '@sdk/types.gen'
import { safeColor } from '../board/cards'
export interface Context {
	session: Session
	lang: Lang
	projects: Project[]
	nav: Navigation
}
export interface Slot {
	date: string
	start?: string
	end?: string
	allDay?: boolean
}
export interface Display {
	lang: Lang
	zone: string
	today: string
	selected: string
	lunar: boolean
	compact: boolean
	segments: Map<string, CalendarSegment[]>
	choose: (date: string) => void
	inspect: (id: number) => void
	create: (slot: Slot) => void
}
export const views = ['month', 'week', 'day', 'agenda'] as const
export const labels = {
	month: ['月', 'Month'],
	week: ['周', 'Week'],
	day: ['日', 'Day'],
	agenda: ['议程', 'Agenda'],
} as const
const valid = (number: number) => Number.isSafeInteger(number) && number > 0
export function options(
	params: URLSearchParams,
	today: string,
	initial: CalendarView,
	week: number,
	lang: Lang,
) {
	const date = clampCalendarDate(params.get('date')) ?? clampCalendarDate(today)!
	const raw = params.get('view')
	const view = views.find((v) => v === raw) ?? initial
	const d = Number(params.get('days'))
	const days = d === 3 || d === 14 ? d : 7
	const range = calendarRange(view, date, week, days)
	const selected = clampCalendarDate(params.get('selected'))
	const project = Number(params.get('project')),
		zoom = Number(params.get('zoom') || 100)
	const at = params.get('at')
	return {
		date,
		view,
		days,
		range,
		at: at && /^([01]\d|2[0-3]):[0-5]\d$/.test(at) ? at : '',
		selected: selected && range.dates.includes(selected) ? selected : date,
		project: valid(project) ? project : undefined,
		lunar: params.get('lunar') ? params.get('lunar') === '1' : lang === 'zh-CN',
		fold: params.get('fold') === 'week',
		hideDone: params.get('done') !== 'all',
		important: params.get('important') === '1',
		compact: params.get('density') === 'compact',
		zoom: Number.isFinite(zoom) ? Math.max(25, Math.min(250, zoom)) : 100,
	}
}
export type Options = ReturnType<typeof options>
export type Patch = Record<string, string | number | null | undefined>
export function link(url: URL, change: Patch, opts?: Options) {
	const params = new URLSearchParams(url.search)
	if (opts) {
		params.set('date', opts.date)
		params.set('view', opts.view)
		if ('date' in change || 'view' in change || 'selected' in change) params.delete('at')
	}
	for (const [key, value] of Object.entries(change)) {
		if (value === undefined || value === null || value === '') params.delete(key)
		else params.set(key, String(value))
	}
	return url.pathname + (params.size ? '?' + params : '')
}
export function eventTime(event: CalendarSegment, zone: string, lang: Lang) {
	const zh = lang === 'zh-CN'
	if (event.kind === 'all_day') return zh ? '全天' : 'All day'
	const label = (ms: number) => calendarTimeLabel(new Date(ms), zone, lang, false, event.dayMinutes !== 1440)
	const start = label(event.startMs)
	if (event.kind === 'range') {
		const end = event.topMinutes + event.durationMinutes === event.dayMinutes ? '24:00' : label(event.endMs)
		return (event.continuesBefore ? '← ' : '') + start + '–' + end + (event.continuesAfter ? ' →' : '')
	}
	const kind =
		event.kind === 'start'
			? zh
				? '开始'
				: 'Start'
			: event.kind === 'end'
				? zh
					? '结束'
					: 'End'
				: zh
					? '截止'
					: 'Due'
	return start + ' ' + kind
}
export const theme = (item: CalendarTask) =>
	safeColor(item.hex_color) || safeColor(item.project_color) || 'var(--blue)'
export function period(o: Options, lang: Lang) {
	const last = o.range.dates.at(-1)!
	if (o.view === 'month') return calendarDateLabel(o.date, lang, { year: 'numeric', month: 'long' })
	if (o.view === 'day')
		return calendarDateLabel(o.date, lang, {
			year: 'numeric',
			month: 'short',
			day: 'numeric',
			weekday: 'short',
		})
	return (
		calendarDateLabel(o.range.from, lang, { month: 'short', day: 'numeric' }) +
		' – ' +
		calendarDateLabel(last, lang, { year: 'numeric', month: 'short', day: 'numeric' })
	)
}
// The interval union includes real durations only. An independent deadline or
// all-day civil date must not manufacture busy minutes on the hour scale.
export function occupied(events: CalendarSegment[]) {
	const bands: { start: number; end: number }[] = []
	for (const event of events) {
		if (event.kind !== 'range' || event.durationMinutes <= 0) continue
		const end = event.topMinutes + event.durationMinutes
		const previous = bands.at(-1)
		if (previous && previous.end >= event.topMinutes) previous.end = Math.max(previous.end, end)
		else bands.push({ start: event.topMinutes, end })
	}
	const minutes = bands.reduce((sum, b) => sum + b.end - b.start, 0)
	return { bands, minutes }
}
export const fullDay = (date: string, lang: Lang) =>
	calendarDateLabel(date, lang, { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' })
export function monthKey(date: string, key: string, week: number) {
	const index = (new Date(date + 'T00:00:00Z').getUTCDay() + 7 - week) % 7
	const offset: Record<string, number> = {
		ArrowLeft: -1,
		ArrowRight: 1,
		ArrowDown: 7,
		ArrowUp: -7,
		Home: -index,
		End: 6 - index,
	}
	return Object.hasOwn(offset, key) ? addCalendarDays(date, offset[key]) : undefined
}
