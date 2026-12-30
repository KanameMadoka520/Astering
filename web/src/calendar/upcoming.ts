import type { TasksListData, Task } from '@sdk/types.gen'
import {
	addCalendarDays,
	addCalendarMonths,
	calendarDateAt,
	calendarRange,
	resolveCalendarWallTime,
} from './calendar'
import { zoned, isDay } from '../views/schedule'
import type { Session } from '../core/session'
import { tasksList } from '@sdk/sdk.gen'
import { localDate } from '../history/dates'

export const presets = [
	['today', '今天', 'Today', 'now/d', 'now/d+1d'],
	['tomorrow', '明天', 'Tomorrow', 'now/d+1d', 'now/d+2d'],
	['lastWeek', '上周', 'Last week', 'now/w-1w', 'now/w'],
	['thisWeek', '本周', 'This week', 'now/w', 'now/w+1w'],
	['restOfThisWeek', '本周剩余', 'Rest of this week', 'now', 'now/w+1w'],
	['nextWeek', '下周', 'Next week', 'now/w+1w', 'now/w+2w'],
	['next7Days', '未来 7 天', 'Next 7 days', 'now', 'now+7d'],
	['lastMonth', '上月', 'Last month', 'now/M-1M', 'now/M'],
	['thisMonth', '本月', 'This month', 'now/M', 'now/M+1M'],
	['restOfThisMonth', '本月剩余', 'Rest of this month', 'now', 'now/M+1M'],
	['nextMonth', '下月', 'Next month', 'now/M+1M', 'now/M+2M'],
	['next30Days', '未来 30 天', 'Next 30 days', 'now', 'now+30d'],
	['thisYear', '今年', 'This year', 'now/y', 'now/y+1y'],
	['restOfThisYear', '今年剩余', 'Rest of this year', 'now', 'now/y+1y'],
] as const
const valid = (value: number) => Number.isSafeInteger(value) && value > 0
const instant = (local: string, zone: string) => {
	const resolved = resolveCalendarWallTime(local, zone, 'advance')
	return resolved.kind === 'valid'
		? resolved.instant
		: resolved.kind === 'ambiguous'
			? resolved.instants[0]
			: undefined
}
export function time(input: string, now: number, zone: string, week: number): string | undefined {
	if (input === 'now') return new Date(now).toISOString()
	if (isDay(input)) return instant(input + 'T00:00', zone)
	if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})$/i.test(input)) {
		const stamp = Date.parse(input)
		if (isDay(input.slice(0, 10)) && Number.isFinite(stamp)) return new Date(stamp).toISOString()
		return
	}
	const match = /^now(?:\/([dwMy]))?(?:([+-])(\d{1,3})([dwMy]))?$/.exec(input)
	if (!match) return
	let day = localDate(zone, now)
	let hmm = '00:00'
	if (match[1] === 'w') day = calendarRange('week', day, week).from
	else if (match[1] === 'M') day = day.slice(0, 8) + '01'
	else if (match[1] === 'y') day = day.slice(0, 4) + '-01-01'
	else if (!match[1]) hmm = zoned(zone).local(new Date(now).toISOString()).slice(11, 16)
	if (match[2]) {
		const n = Number(match[2] + match[3])
		day =
			match[4] === 'M' || match[4] === 'y'
				? addCalendarMonths(day, n * (match[4] === 'y' ? 12 : 1))
				: addCalendarDays(day, n * (match[4] === 'w' ? 7 : 1))
	}
	const stamp = instant(day + 'T' + hmm, zone)
	if (!stamp || match[1]) return stamp
	return new Date(Date.parse(stamp) + (now % 60000)).toISOString()
}
export type UpcomingPreferences = {
	preset?: (typeof presets)[number][0]
	showNulls?: boolean
	showOverdue?: boolean
}
export function upcomingPreferences(value: unknown): UpcomingPreferences {
	if (!value || typeof value !== 'object' || Array.isArray(value)) return {}
	const fields = value as UpcomingPreferences
	return {
		preset: presets.find((p) => p[0] === fields.preset)?.[0],
		showNulls: typeof fields.showNulls === 'boolean' ? fields.showNulls : undefined,
		showOverdue: typeof fields.showOverdue === 'boolean' ? fields.showOverdue : undefined,
	}
}
export function criteria(
	params: URLSearchParams,
	now: number,
	zone: string,
	week: number,
	saved: UpcomingPreferences = {},
) {
	const preset =
		params.has('from') || params.has('to') ? undefined : presets.find((p) => p[0] === saved.preset)
	const a = params.get('from') || preset?.[3] || 'now',
		b = params.get('to') || preset?.[4] || 'now+7d'
	const from = time(a, now, zone, week),
		to = time(b, now, zone, week)
	const labels = [
		...new Set(
			params
				.getAll('labels')
				.flatMap((v) => v.split(','))
				.map(Number)
				.filter(valid),
		),
	]
	const num = Number(params.get('page'))
	return {
		from,
		to,
		includeFirstDay: isDay(a) || /^now\/[dwMy]/.test(a),
		preset: presets.find((p) => p[3] === a && p[4] === b)?.[0] ?? 'custom',
		valid: !!from && !!to && from < to,
		week,
		zone,
		labels,
		page: valid(num) ? num : 1,
		showNulls: params.has('showNulls') ? params.get('showNulls') === 'true' : (saved.showNulls ?? false),
		showOverdue: params.has('showOverdue')
			? params.get('showOverdue') === 'true'
			: (saved.showOverdue ?? false),
	}
}
export type Criteria = ReturnType<typeof criteria>
export function upcoming(session: Session, opts: Criteria) {
	const conditions = ['done = false']
	if (opts.to) conditions.push("due_date < '" + opts.to + "'")
	if (opts.from && !opts.showOverdue) {
		conditions.push(`due_date ${opts.includeFirstDay ? '>=' : '>'} '${opts.from}'`)
	}
	if (opts.labels.length) conditions.push('labels in ' + opts.labels.join(', '))
	const query: NonNullable<TasksListData['query']> = {
		page: opts.page,
		per_page: 50,
		filter: conditions.join(' && '),
		filter_include_nulls: opts.showNulls,
		filter_timezone: opts.zone,
		sort_by: ['due_date', 'id'],
		order_by: ['asc', 'desc'],
		expand: ['comment_count', 'is_unread'],
	}
	return {
		queryKey: ['upcoming', 'due', query],
		enabled: opts.valid,
		queryFn: async ({ signal }: { signal: AbortSignal }) => {
			const { data } = await tasksList({ client: session.client, query, signal })
			session.check()
			return data
		},
	}
}
export function grouped(items: Task[], zone: string, today: string) {
	const groups = new Map<string, Task[]>()
	for (const task of items) {
		const day = calendarDateAt(task.due_date, zone)
		const key = !day ? 'none' : day < today ? '!' : day
		const list = groups.get(key) ?? []
		list.push(task)
		groups.set(key, list)
	}
	return [...groups.entries()].sort(([a], [b]) => (a < b ? -1 : b < a ? 1 : 0))
}
