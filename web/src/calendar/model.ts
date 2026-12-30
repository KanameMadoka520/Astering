import { position } from './position'
import type { Lang, Project } from '../board/types'
import type { Session } from '../core/session'
import type { Navigation } from '../core/navigation.svelte'
import {
	addCalendarDays,
	calendarDateLabel,
	calendarTimeLabel,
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
	rtl: boolean
	zone: string
	today: string
	selected: string
	lunar: boolean
	compact: boolean
	segments: Map<string, CalendarSegment[]>
	choose: (date: string, keyboardSource?: HTMLButtonElement) => void
	inspect: (id: number, trigger?: HTMLButtonElement) => void
	create: (slot: Slot) => void
}
export { views } from './position'
export const labels = {
	month: ['月', 'Month'],
	week: ['周', 'Week'],
	day: ['日', 'Day'],
	agenda: ['议程', 'Agenda'],
} as const
const valid = (number: number) => Number.isSafeInteger(number) && number > 0
export type DisplayPreferences = {
	view?: CalendarView
	days?: 3 | 7 | 14
	lunar?: boolean
	fold?: boolean
	hideDone?: boolean
	important?: boolean
	compact?: boolean
	zoom?: number
}

export function displayPreferences(value: unknown): DisplayPreferences {
	if (!value || typeof value !== 'object' || Array.isArray(value)) return {}
	const fields = value as DisplayPreferences
	return {
		view: Object.hasOwn(labels, fields.view ?? '') ? fields.view : undefined,
		days: fields.days === 3 || fields.days === 7 || fields.days === 14 ? fields.days : undefined,
		lunar: typeof fields.lunar === 'boolean' ? fields.lunar : undefined,
		fold: typeof fields.fold === 'boolean' ? fields.fold : undefined,
		hideDone: typeof fields.hideDone === 'boolean' ? fields.hideDone : undefined,
		important: typeof fields.important === 'boolean' ? fields.important : undefined,
		compact: typeof fields.compact === 'boolean' ? fields.compact : undefined,
		zoom:
			typeof fields.zoom === 'number' && Number.isFinite(fields.zoom)
				? Math.min(250, Math.max(25, fields.zoom))
				: undefined,
	}
}

export function options(
	params: URLSearchParams,
	today: string,
	initial: CalendarView,
	week: number,
	lang: Lang,
	saved: DisplayPreferences = {},
) {
	const project = Number(params.get('project'))
	const zoom = Number(params.get('zoom') || saved.zoom || 100)
	const scope = new URLSearchParams(params)
	if (!scope.has('days') && saved.days) scope.set('days', String(saved.days))
	return {
		...position(scope, today, saved.view ?? initial, week),
		project: valid(project) ? project : undefined,
		lunar: params.has('lunar') ? params.get('lunar') === '1' : (saved.lunar ?? lang === 'zh-CN'),
		fold: params.has('fold') ? params.get('fold') === 'week' : (saved.fold ?? false),
		hideDone: params.has('done') ? params.get('done') !== 'all' : (saved.hideDone ?? true),
		important: params.has('important') ? params.get('important') === '1' : (saved.important ?? false),
		compact: params.has('density') ? params.get('density') === 'compact' : (saved.compact ?? false),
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
	return periodLabel(o.range.from, last, lang)
}
export function periodLabel(first: string, last: string, lang: Lang) {
	const sameYear = first.slice(0, 4) === last.slice(0, 4)
	const sameMonth = first.slice(0, 7) === last.slice(0, 7)
	const full = { year: 'numeric', month: 'short', day: 'numeric' } as const
	const format = (day: string, fields: Intl.DateTimeFormatOptions) => calendarDateLabel(day, lang, fields)
	if (first === last) return format(first, full)
	if (lang === 'zh-CN') {
		const from = format(first, full)
		const to = format(
			last,
			sameMonth ? { day: 'numeric' } : sameYear ? { month: 'short', day: 'numeric' } : full,
		)
		return (sameMonth ? from.replace(/日$/, '') : from) + '–' + to
	}
	const from = format(first, sameYear ? { month: 'short', day: 'numeric' } : full)
	const to = sameMonth ? Number(last.slice(8)) + ', ' + last.slice(0, 4) : format(last, full)
	return from + (sameMonth ? '–' : ' – ') + to
}
// Keep short busy intervals visible and avoid reporting "0 h" for a two-minute task.
export function elapsedText(minutes: number, lang: Lang) {
	const zh = lang === 'zh-CN'
	if (minutes > 0 && minutes < 1) return zh ? '不足 1 分钟' : '< 1 min'
	const rounded = Math.round(minutes)
	const hours = Math.floor(rounded / 60)
	const rest = rounded % 60
	const result = []
	if (hours) result.push(hours + (zh ? ' 小时' : ' h'))
	if (rest || !hours) result.push(rest + (zh ? ' 分钟' : ' min'))
	return result.join(' ')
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
export function horizontalDayStep(key: string, rtl: boolean) {
	if (key === 'ArrowRight') return rtl ? -1 : 1
	if (key === 'ArrowLeft') return rtl ? 1 : -1
	return 0
}
export function monthKey(date: string, key: string, week: number, rtl: boolean) {
	const horizontal = horizontalDayStep(key, rtl)
	if (horizontal) return addCalendarDays(date, horizontal)
	const index = (new Date(date + 'T00:00:00Z').getUTCDay() + 7 - week) % 7
	const offset: Record<string, number> = {
		ArrowDown: 7,
		ArrowUp: -7,
		Home: -index,
		End: 6 - index,
	}
	return Object.hasOwn(offset, key) ? addCalendarDays(date, offset[key]) : undefined
}
