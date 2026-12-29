import type { ProjectHistory, ProjectTimeline, ProjectTimelineSpan, ProjectTimelineDay } from '@sdk/types.gen'
import type { Lang } from '../board/types'

export const statuses = ['all', 'active', 'completed', 'archived'] as const
export const kinds = ['milestones', 'all', 'completed', 'archived', 'reopened', 'unarchived'] as const
export const tabs = ['timeline', 'lifecycle'] as const
export type HistoryView = 'calendar' | 'terrain'
export type Filter = {
	tab: (typeof tabs)[number]
	view: HistoryView
	project?: number
	year: number
	month?: number
	q?: string
	kind: (typeof kinds)[number]
	status: (typeof statuses)[number]
	page: number
	day?: string
	unknown?: boolean
}
export type Response =
	| { timeline: ProjectTimeline; history?: never; criteria: Filter }
	| { timeline?: never; history: ProjectHistory; criteria: Filter }

function integer(value: string | null, lo: number, hi: number) {
	const n = Number(value)
	return value && /^\d+$/.test(value) && Number.isSafeInteger(n) && n >= lo && n <= hi ? n : undefined
}

const step = 86400000
function ordinal(value?: string) {
	if (!value || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return
	const stamp = Date.parse(value + 'T00:00:00Z')
	if (!Number.isFinite(stamp) || new Date(stamp).toISOString().slice(0, 10) !== value) return
	return stamp / step
}
const iso = (index: number) => new Date(index * step).toISOString().slice(0, 10)
export const monthNumber = (date: string) => Number(date.slice(5, 7))

/** Civil dates from the API have already been grouped by IANA zone. Keep these as civil days. */
export function filters(query: URLSearchParams, current: number): Filter {
	const year = integer(query.get('year'), 1970, 9998) ?? current
	const tab = query.get('tab') === 'lifecycle' ? 'lifecycle' : 'timeline'
	const unknown = (tab === 'lifecycle' && query.get('unknown') === 'true') || undefined
	const candidate = query.get('day') ?? ''
	const day =
		!unknown && candidate.startsWith(year + '-') && ordinal(candidate) !== undefined ? candidate : undefined
	let month = integer(query.get('month'), 1, 12)
	if (month && day) month = monthNumber(day)
	return {
		year,
		tab,
		view: query.get('view') === 'terrain' ? 'terrain' : 'calendar',
		month,
		day,
		unknown,
		q: query.get('q')?.trim().slice(0, 250) || undefined,
		page: integer(query.get('page'), 1, 10000000) ?? 1,
		project: integer(query.get('project'), 1, Number.MAX_SAFE_INTEGER),
		kind: kinds.find((k) => k === query.get('kind')) ?? 'milestones',
		status: statuses.find((k) => k === query.get('status')) ?? 'all',
	}
}

export function link(criteria: Filter, patch: Partial<Filter>) {
	const next = { ...criteria, page: 1, ...patch }
	if (next.tab !== criteria.tab) {
		next.day = next.month = next.unknown = undefined
		next.kind = 'milestones'
		next.status = 'all'
	}
	if (next.year !== criteria.year) next.day = next.month = next.unknown = undefined
	if (next.unknown) next.day = undefined
	const query = new URLSearchParams()
	if (next.tab === 'lifecycle') {
		query.set('tab', 'lifecycle')
		if (next.kind !== 'milestones') query.set('kind', next.kind)
		if (next.unknown) query.set('unknown', 'true')
	} else if (next.status !== 'all') query.set('status', next.status)
	query.set('year', String(next.year))
	if (next.view === 'terrain') query.set('view', 'terrain')
	if (next.project) query.set('project', String(next.project))
	if (next.q) query.set('q', next.q)
	if (next.day) query.set('day', next.day)
	if (next.month) query.set('month', String(next.month))
	if (next.page > 1) query.set('page', String(next.page))
	return '/projects/history?' + query
}

export function zoneFor(value?: string) {
	try {
		new Intl.DateTimeFormat('en', { timeZone: value || 'GMT' })
		return value || 'GMT'
	} catch {
		return 'GMT'
	}
}
export function localDate(timeZone: string, now = Date.now()) {
	const parts = new Intl.DateTimeFormat('en', {
		timeZone,
		year: 'numeric',
		month: '2-digit',
		day: '2-digit',
	}).formatToParts(now)
	return ['year', 'month', 'day'].map((k) => parts.find((p) => p.type === k)!.value).join('-')
}

export function windowOf(year: number, month?: number) {
	const base = Date.UTC(year, month ? month - 1 : 0, 1) / step
	const until = Date.UTC(year, month || 12, 1) / step
	const length = until - base
	const left = (date?: string) => {
		const t = ordinal(date)
		if (t === undefined || t < base || t >= until) return undefined
		return ((t - base + 0.5) / length) * 100
	}
	const cell = (index: number) => iso(base + Math.max(0, Math.min(length - 1, index)))
	const spans = (rows?: ProjectTimelineSpan[] | null) =>
		(rows ?? []).flatMap((row) => {
			const begin = ordinal(row.start),
				last = ordinal(row.end)
			if (begin === undefined || last === undefined) return []
			const a = Math.max(base, begin),
				b = Math.min(until - 1, last)
			return a > b
				? []
				: [
						{
							start: iso(a),
							end: iso(b),
							left: ((a - base) * 100) / length,
							width: ((b - a + 1) * 100) / length,
						},
					]
		})
	const ticks = month
		? [0, 7, 14, 21, 28].filter((index) => index < length)
		: Array.from({ length: 12 }, (_, i) => Date.UTC(year, i, 1) / step - base)
	return {
		length,
		left,
		spans,
		cell,
		ticks: ticks.map((i) => ({ at: (i * 100) / length, text: month ? i + 1 : monthNumber(cell(i)) })),
	}
}

export type Cell = {
	date: string
	month: number
	day: number
	weekday: number
	week: number
	count: number
	elapsed: number
	due: number
	projects: number
	level: number
}
export function calendar(year: number, days: Record<string, ProjectTimelineDay | number>) {
	const view = windowOf(year)
	const offset = (new Date(Date.UTC(year, 0, 1)).getUTCDay() + 6) % 7
	const cells: Cell[] = []
	let peak = 1
	for (let i = 0; i < view.length; i++) {
		const date = view.cell(i)
		const raw = days[date]
		const timeline = typeof raw === 'number' ? undefined : raw
		const count = typeof raw === 'number' ? raw : (raw?.scheduled_projects ?? 0)
		peak = Math.max(peak, count)
		cells.push({
			date,
			month: monthNumber(date),
			day: Number(date.slice(-2)),
			week: Math.floor((i + offset) / 7),
			weekday: (i + offset) % 7,
			count,
			elapsed: timeline?.elapsed_projects ?? 0,
			due: timeline?.deadlines ?? 0,
			projects: timeline?.deadline_projects ?? 0,
			level: 0,
		})
	}
	for (const cell of cells) cell.level = cell.count ? Math.ceil((4 * cell.count) / peak) : 0
	return cells
}

export function daySummary(cell: Cell, lang: Lang, lifecycle: boolean) {
	if (lifecycle)
		return lang === 'zh-CN'
			? cell.count + ' 次项目事件'
			: cell.count + (cell.count === 1 ? ' project event' : ' project events')
	return lang === 'zh-CN'
		? '排期 ' +
				cell.count +
				' 个项目 · 已过 ' +
				cell.elapsed +
				' 个 · 截止 ' +
				cell.due +
				' 个任务（' +
				cell.projects +
				' 个项目）'
		: cell.count +
				(cell.count === 1 ? ' project scheduled · ' : ' projects scheduled · ') +
				cell.elapsed +
				' elapsed · ' +
				cell.due +
				' due across ' +
				cell.projects +
				(cell.projects === 1 ? ' project' : ' projects')
}
