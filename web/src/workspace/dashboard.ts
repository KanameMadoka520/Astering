import type { Project, TasksListData, PaginatedTask, UserGeneralSettings } from '@sdk/types.gen'
import { projectTasksList, tasksList } from '@sdk/sdk.gen'
import { queryOptions } from '@tanstack/svelte-query'
import type { Lang } from '../board/types'
import { formats, frontend, taskDates } from '../settings/preferred'
import { readPreference } from '../shell/prefs'
import { Failure, type Session } from '../core/session'
import type { Navigation } from '../core/navigation.svelte'

export const views = ['current', 'today', 'overdue'] as const
export type AgendaView = (typeof views)[number]

export function defaultAgenda(key: string) {
	let previous: AgendaView = 'current'
	try {
		const legacy = localStorage.getItem('workspaceTaskView')
		previous = views.find((v) => v === legacy) ?? previous
	} catch {
		/* Browser storage can be disabled. */
	}
	return readPreference(key, views, previous)
}

export function selection(params: URLSearchParams, standard: AgendaView) {
	const number = (raw: string | null) => {
		const n = Number(raw)
		return raw && /^\d+$/.test(raw) && Number.isSafeInteger(n) && n > 0 ? n : undefined
	}
	const labels = [
		...new Set(
			params
				.getAll('labels')
				.flatMap((raw) => raw.split(','))
				.map(number),
		),
	]
	const link = params.get('view')
	const project = number(params.get('station'))
	return {
		view: views.find((v) => v === link) ?? (labels.length || link ? 'current' : standard),
		labels: labels.filter((id) => id !== undefined),
		invalid: labels.includes(undefined) || (params.has('station') && !project),
		page: Math.min(10000000, number(params.get('page')) ?? 1),
		project,
	}
}

export function agenda(
	session: Session,
	project: Project | undefined,
	current: ReturnType<typeof selection>,
	zone: string,
	today: string,
) {
	const { page, view, labels } = current
	const target = project?.id
	const conditions = ['done = false']
	if (view === 'today') conditions.push("due_date >= 'now/d'", "due_date < 'now/d+1d'")
	if (view === 'overdue') conditions.push("due_date < 'now/d'")
	if (labels.length) conditions.push('labels in ' + labels.join(', '))
	const query: NonNullable<TasksListData['query']> = {
		page,
		per_page: 8,
		sort_by: ['due_date', 'id'],
		order_by: ['asc', 'desc'],
		filter: conditions.join(' && '),
		filter_timezone: zone,
		filter_include_nulls: false,
		expand: ['is_unread', 'comment_count'],
	}
	// A second page can reuse a previous page temporarily. A different day,
	// filter, project or label must never inherit its rows or count.
	const range = JSON.stringify([
		target,
		view,
		labels,
		zone,
		view === 'current' ? null : today,
		project?.updated,
	])
	return queryOptions({
		queryKey: ['upcoming', 'home', target ?? null, range, page] as const,
		enabled: !current.invalid && (!current.project || target === current.project),
		// Scoped agenda foreground reads hide previously verified content until the new read completes.
		refetchOnWindowFocus: target === undefined,
		refetchOnReconnect: target === undefined,
		placeholderData: (data: PaginatedTask | undefined, previous) =>
			previous?.queryKey[3] === range && !previous.state.error ? data : undefined,
		queryFn: async ({ signal }) => {
			const params = { client: session.client, signal, query }
			const response = target
				? await projectTasksList({ ...params, path: { project: target } })
				: await tasksList(params)
			signal.throwIfAborted()
			session.check()
			return response.data
		},
	})
}

export function scopeDenied(error: unknown) {
	return error instanceof Failure && [401, 403, 404].includes(error.status)
}

// Keep positions in the live session. History stores an opaque marker only.
// A fresh visit via the rail must not jump to an old task or another account.
type ReturnPoint = {
	key: string
	href: string
	top: number
	inList: boolean
	index: number
	detail?: { id: number; nav: Navigation }
}
const positions = new WeakMap<Session, ReturnPoint>()
export function rememberLink(session: Session, link: HTMLAnchorElement) {
	if (session.guest || session.signal.aborted) return
	try {
		const key = Array.from(crypto.getRandomValues(new Uint32Array(2))).join('.')
		const index = Number(history.state?.asteringIndex)
		if (!Number.isSafeInteger(index)) return
		history.replaceState({ ...history.state, asteringAgenda: key }, '')
		const point = {
			key,
			href: link.href,
			top: link.getBoundingClientRect().top,
			inList: link.classList.contains('next'),
			index,
		}
		positions.set(session, point)
		return point
	} catch {
		/* Restricted browsers can still follow the link. */
	}
}
export function rememberAgendaDetail(session: Session, point: ReturnPoint, id: number, nav: Navigation) {
	if (
		positions.get(session) !== point ||
		session.signal.aborted ||
		location.href !== point.href ||
		nav.current.task !== id ||
		history.state?.asteringIndex !== point.index + 1
	)
		return
	try {
		history.replaceState({ ...history.state, asteringAgendaTask: point.key }, '')
		point.detail = { id, nav }
	} catch {
		/* The usual detail close remains available. */
	}
}
export function agendaDeletionReturn(session: Session, id: number) {
	const point = positions.get(session)
	const detail = point?.detail
	if (!point || detail?.id !== id) return
	const current = () =>
		positions.get(session) === point &&
		point.detail === detail &&
		!session.guest &&
		!session.signal.aborted &&
		location.href === point.href &&
		detail.nav.current.task === id &&
		!detail.nav.preparingPage &&
		history.state?.asteringAgendaTask === point.key &&
		history.state?.asteringIndex === point.index + 1
	if (!current()) return
	return () => {
		if (!current()) return false
		point.detail = undefined
		session.cache.setQueriesData<PaginatedTask>({ queryKey: ['upcoming', 'home'] }, (list) => {
			if (!list?.items?.some((task) => task.id === id)) return list
			return {
				...list,
				items: list.items.filter((task) => task.id !== id),
				total: list.total === undefined ? undefined : Math.max(0, list.total - 1),
			}
		})
		history.back()
		return true
	}
}
export function returnPoint(session: Session) {
	const point = positions.get(session)
	if (!point || session.guest || session.signal.aborted || history.state?.asteringAgenda !== point.key) return
	positions.delete(session)
	return point
}

export function calendar(lang: Lang, zone: string, settings?: UserGeneralSettings) {
	const f = frontend(settings)
	const clock = taskDates(lang, zone, settings)
	const style = formats.find((value) => value === f.date_display)
	const showYear = !style || style === 'relative'
	const basic = { timeZone: zone }
	const day = new Intl.DateTimeFormat('en', { ...basic, year: 'numeric', month: '2-digit', day: '2-digit' })
	const yearMonth = new Intl.DateTimeFormat(lang, { ...basic, year: 'numeric', month: 'long' })
	const weekday = new Intl.DateTimeFormat(lang, { ...basic, weekday: 'long' })
	const shortDay = new Intl.DateTimeFormat(lang, { ...basic, weekday: 'short' })
	const shortMonth = new Intl.DateTimeFormat(lang, { ...basic, month: 'short', year: 'numeric' })
	const names =
		lang === 'zh-CN'
			? ['已逾期', '今天', '明天', '未来 7 天', '更晚', '无截止时间']
			: ['Overdue', 'Today', 'Tomorrow', 'Next 7 days', 'Later', 'Undated']
	const groups = names.map((label, i) => ({ label, overdue: i === 0 }))
	const absolute = new Intl.DateTimeFormat(lang, {
		...basic,
		year: 'numeric',
		month: 'short',
		day: 'numeric',
		hour: '2-digit',
		minute: '2-digit',
		hourCycle: f.time_format === '12h' ? 'h12' : 'h23',
	})
	function civil(at: number) {
		const parts = day.formatToParts(at)
		return ['year', 'month', 'day'].map((type) => parts.find((p) => p.type === type)?.value).join('-')
	}
	return {
		civil,
		shortDay: shortDay.format,
		shortMonth: shortMonth.format,
		group(at: number, today: string) {
			if (!Number.isFinite(at)) return groups[5]
			// Compare civil dates, not the length of a local day across a clock change.
			const distance = (Date.parse(civil(at)) - Date.parse(today)) / 86400000
			return groups[distance < 0 ? 0 : distance === 0 ? 1 : distance === 1 ? 2 : distance <= 7 ? 3 : 4]
		},
		yearMonth: yearMonth.format,
		weekday: weekday.format,
		due(at: number, now: number, today: string) {
			if (!Number.isFinite(at)) return lang === 'zh-CN' ? '无截止时间' : 'Undated'
			if (showYear && civil(at).slice(0, 4) !== today.slice(0, 4)) return absolute.format(at)
			return clock.format(at, now)
		},
	}
}
