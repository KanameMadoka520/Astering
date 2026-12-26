import type { Automation, AutomationSchedule, AutomationSpecWritable, Settings } from '@sdk/types.gen'
import { calendarDateAt, calendarTimeLabel, resolveCalendarWallTime } from '../calendar/calendar'
import { zoneFor } from '../history/dates'
import { edit, normalize } from '../conversations/preferences'
import { models } from '../conversations/live'

export const kinds = ['daily', 'weekdays', 'weekly', 'monthly', 'yearly', 'once', 'interval'] as const
export const week = [1, 2, 3, 4, 5, 6, 0]
export const day = (n: number, zh: boolean) =>
	(zh ? ['日', '一', '二', '三', '四', '五', '六'] : ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'])[n]
export function frequency(k: AutomationSchedule['kind'], zh: boolean) {
	const i = kinds.indexOf(k ?? 'daily')
	return (
		zh
			? ['每天', '周一至周五', '每周', '每月', '每年', '仅一次', '固定间隔']
			: ['Daily', 'Weekdays', 'Weekly', 'Monthly', 'Yearly', 'Once', 'Interval']
	)[i]
}
export const templates = (zh: boolean): Automation[] => [
	{
		kind: 'agent',
		title: zh ? '早间概览' : 'Morning brief',
		prompt: zh
			? '按优先级列出今天的安排、到期和逾期任务。注明冲突时段，建议一件最先推进的事。'
			: 'List today’s schedule, due and overdue tasks by priority. Flag conflicts and suggest what to do first.',
		schedule: { kind: 'weekdays', time: '08:30' },
	},
	{
		kind: 'agent',
		title: zh ? '每周回顾' : 'Weekly review',
		prompt: zh
			? '回顾本周完成的任务、待推进的工作与困难。附上任务链接，建议下周的三项重点。'
			: 'Review this week’s completed tasks, unfinished work and blockers. Link the tasks and suggest three priorities for next week.',
		schedule: { kind: 'weekly', weekdays: [5], time: '17:00' },
	},
	{
		kind: 'reminder',
		title: zh ? '留一点时间回顾' : 'Time to reflect',
		prompt: zh ? '写下今天值得记住的一件事。' : 'Write down something worth remembering today.',
		schedule: { kind: 'daily', time: '21:00' },
	},
]
export function local(iso: string, zone: string) {
	return calendarDateAt(iso, zone) + 'T' + calendarTimeLabel(iso, zone, 'en-GB')
}
export function draft(row: Automation, fallback?: string, now = Date.now()) {
	const zone = zoneFor(row.timezone || fallback || Intl.DateTimeFormat().resolvedOptions().timeZone)
	const { at, kind, time, weekdays, month, day, interval_minutes } = row.schedule ?? {}
	const when = local(at || new Date(now + 3600000).toISOString(), zone)
	const wall = resolveCalendarWallTime(when, zone)
	const fold =
		wall.kind === 'ambiguous' &&
		at &&
		Date.parse(wall.instants[1]) / 60000 === Math.floor(Date.parse(at) / 60000)
			? 1
			: 0
	const scenario = edit({ options: row.options ?? { approval: 'unattended', mode: 'read' } })
	return {
		title: row.title ?? '',
		prompt: row.prompt ?? '',
		kind: row.kind ?? 'reminder',
		zone,
		enabled: row.enabled ?? true,
		schedule: kind ?? 'daily',
		time: time ?? '09:00',
		days: [...(weekdays ?? [1])],
		day: day ?? 1,
		month: month ?? 1,
		interval: interval_minutes ?? 60,
		when,
		fold,
		scenario,
		runtime: row.max_runtime_seconds ?? 3600,
		success: row.notify_on_success ?? true,
		failure: row.notify_on_failure ?? true,
	}
}
export type Draft = ReturnType<typeof draft>
export function makeRule(d: Draft, previous?: Automation): AutomationSchedule | undefined {
	const { schedule: kind, time, days, month, day, interval, when, fold } = d
	if (!d.zone.trim() || zoneFor(d.zone) !== d.zone) return
	if (kind === 'interval')
		return Number.isInteger(interval) && interval >= 1 && interval <= 525600
			? { kind, interval_minutes: interval }
			: undefined
	if (kind === 'once') {
		const resolved = resolveCalendarWallTime(when, d.zone)
		const at =
			resolved.kind === 'valid'
				? resolved.instant
				: resolved.kind === 'ambiguous'
					? resolved.instants[fold]
					: null
		if (!at) return
		// Preserve old sub-minute precision during an unrelated edit or pause.
		const original = previous?.schedule?.at
		return {
			kind,
			at: original && Math.floor(Date.parse(original) / 60000) === Date.parse(at) / 60000 ? original : at,
		}
	}
	if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(time)) return
	if (kind === 'weekly')
		return days.length && new Set(days).size === days.length && days.every((d) => week.includes(d))
			? { kind, time, weekdays: week.filter((d) => days.includes(d)) }
			: undefined
	if (kind === 'monthly' || kind === 'yearly') {
		if (!Number.isInteger(day) || day < 1 || day > 31) return
		if (kind === 'monthly') return { kind, time, day }
		if (
			!Number.isInteger(month) ||
			month < 1 ||
			month > 12 ||
			new Date(Date.UTC(2024, month - 1, day)).getUTCMonth() !== month - 1
		)
			return
		return { kind, time, month, day }
	}
	return { kind, time }
}
export function spec(d: Draft, previous?: Automation): AutomationSpecWritable | undefined {
	const schedule = makeRule(d, previous)
	const title = d.title.trim()
	if (!title || !d.prompt.trim() || [...title].length > 120 || [...d.prompt].length > 12000 || !schedule)
		return
	const body: AutomationSpecWritable = {
		title,
		kind: d.kind,
		prompt: d.prompt,
		enabled: d.enabled,
		timezone: d.zone,
		schedule,
		max_runtime_seconds: d.runtime,
		notify_on_success: d.success,
		notify_on_failure: d.failure,
	}
	if (d.kind === 'agent') {
		const options = normalize(d.scenario)
		if (!options || !Number.isInteger(d.runtime) || d.runtime < 60 || d.runtime > 86400) return
		body.options = options
	}
	return body
}
export function choices(data?: Settings) {
	return models(data).map((m) => {
		const share = data?.shared_connections?.find((s) => s.id === m.id)
		return { ...m, allowed: share ? share.allow_automations === true : !m.id.startsWith('shared-') }
	})
}
export function stamp(iso: string | null | undefined, zone: string | undefined, zh: boolean) {
	if (!iso || !Number.isFinite(Date.parse(iso))) return '—'
	return new Intl.DateTimeFormat(zh ? 'zh-CN' : 'en-GB', {
		timeZone: zoneFor(zone),
		dateStyle: 'medium',
		timeStyle: 'short',
		hourCycle: 'h23',
	}).format(new Date(iso))
}
export function describe(row: Automation, zh: boolean) {
	const rule = row.schedule ?? {}
	const { kind, day: num, month, weekdays, interval_minutes, at, time } = rule
	let s = frequency(kind, zh)
	if (kind === 'once') return s + ' · ' + stamp(at, row.timezone, zh)
	if (kind === 'interval') return (zh ? '每 ' : 'Every ') + interval_minutes + (zh ? ' 分钟' : ' min')
	if (kind === 'weekly')
		s +=
			' ' +
			week
				.filter((n) => weekdays?.includes(n))
				.map((n) => day(n, zh))
				.join(zh ? '、' : ', ')
	if (kind === 'monthly') s += ' ' + num + (zh ? ' 日' : '')
	if (kind === 'yearly') s += ' ' + month + (zh ? ' 月 ' : '/') + num + (zh ? ' 日' : '')
	return s + ' · ' + time
}
export function status(key: string | undefined, zh: boolean) {
	const labels: Record<string, string[]> = {
		running: ['执行中', 'Running'],
		succeeded: ['已完成', 'Completed'],
		failed: ['失败', 'Failed'],
		interrupted: ['已中断', 'Interrupted'],
		canceled: ['已停止', 'Stopped'],
		needs_attention: ['需要处理', 'Needs attention'],
		unknown: ['投递结果待核查', 'Delivery unconfirmed'],
		sent: ['已存入站内通知', 'Saved to notifications'],
		none: ['未通知', 'No notification'],
	}
	return labels[key ?? '']?.[zh ? 0 : 1] ?? (zh ? '尚未执行' : 'No runs yet')
}
