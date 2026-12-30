import type { Automation, AutomationSchedule, AutomationSpecWritable, Settings } from '@sdk/types.gen'
import {
	calendarDateAt,
	calendarDateLabel,
	calendarTimeLabel,
	resolveCalendarWallTime,
} from '../calendar/calendar'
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
export function validZone(zone: string) {
	return /^[A-Za-z][A-Za-z0-9._+/-]*$/.test(zone) && zoneFor(zone) === zone
}
export function draft(row: Automation, fallback?: string, now = Date.now()) {
	const zone = row.timezone || fallback || Intl.DateTimeFormat().resolvedOptions().timeZone
	const { at, kind, time, weekdays, month, day, interval_minutes } = row.schedule ?? {}
	const when = validZone(zone) ? local(at || new Date(now + 3600000).toISOString(), zone) : ''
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
// Pausing must not run an existing plan through the editor's defaults.
export function toggleSpec(row: Automation): AutomationSpecWritable {
	return {
		title: row.title,
		prompt: row.prompt,
		kind: row.kind,
		enabled: !row.enabled,
		timezone: row.timezone,
		schedule: row.schedule,
		options: row.options,
		notify_on_success: row.notify_on_success,
		notify_on_failure: row.notify_on_failure,
		max_runtime_seconds: row.max_runtime_seconds,
	}
}
export function makeRule(d: Draft, previous?: Automation): AutomationSchedule | undefined {
	const { schedule: kind, time, days, month, day, interval, when, fold } = d
	if (!validZone(d.zone)) return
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
// An editor estimate only. Persisted plans always display the server's next_run.
export function estimate(rule: AutomationSchedule, zone: string, now: number): string | undefined {
	if (!validZone(zone)) return
	if (rule.kind === 'once') return rule.at && Date.parse(rule.at) > now ? rule.at : undefined
	if (rule.kind === 'interval')
		return rule.interval_minutes ? new Date(now + rule.interval_minutes * 60000).toISOString() : undefined
	if (!rule.time) return
	// Advance civil dates, not 24-hour instants. Eight years cover 29 Feb across a skipped leap year.
	const day = new Date(calendarDateAt(new Date(now), zone) + 'T00:00:00Z')
	for (let i = 0; i < 366 * 8; i++, day.setUTCDate(day.getUTCDate() + 1)) {
		const dow = day.getUTCDay()
		if (rule.kind === 'weekdays' && (dow === 0 || dow === 6)) continue
		if (rule.kind === 'weekly' && !rule.weekdays?.includes(dow)) continue
		if (rule.kind === 'yearly' && day.getUTCMonth() + 1 !== rule.month) continue
		if ((rule.kind === 'monthly' || rule.kind === 'yearly') && day.getUTCDate() !== rule.day) continue
		const wall = resolveCalendarWallTime(day.toISOString().slice(0, 10) + 'T' + rule.time, zone)
		if (wall.kind === 'invalid') continue
		const first = wall.kind === 'ambiguous' ? wall.instants[0] : wall.instant
		if (first && Date.parse(first) > now) return first
	}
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
		const options = normalize(d.scenario, true)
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
export function stamp(iso: string | null | undefined, zone: string | undefined, zh: boolean, offset = false) {
	if (!zone || !iso) return '—'
	const date = calendarDateAt(iso, zone)
	if (!date) return '—'
	const locale = zh ? 'zh-CN' : 'en-GB'
	return calendarDateLabel(date, locale) + ' ' + calendarTimeLabel(iso, zone, locale, false, offset)
}
export function describe(row: Automation, zh: boolean) {
	const rule = row.schedule ?? {}
	const { kind, day: num, month, weekdays, interval_minutes, at, time } = rule
	let s = frequency(kind, zh)
	if (kind === 'once') return s + ' · ' + stamp(at, row.timezone, zh, true)
	if (kind === 'interval') return (zh ? '每 ' : 'Every ') + interval_minutes + (zh ? ' 分钟' : ' min')
	if (kind === 'weekly')
		s +=
			' ' +
			week
				.filter((n) => weekdays?.includes(n))
				.map((n) => day(n, zh))
				.join(zh ? '、' : ', ')
	if (kind === 'monthly') s += ' ' + num + (zh ? ' 日' : '')
	if (kind === 'yearly' && month && num) {
		const value = '2024-' + String(month).padStart(2, '0') + '-' + String(num).padStart(2, '0')
		s += ' ' + calendarDateLabel(value, zh ? 'zh-CN' : 'en-GB', { month: 'short', day: 'numeric' })
	}
	return s + ' · ' + time
}
const failures: Record<string, [string, string]> = {
	MODEL_AUTOMATION_DENIED: [
		'共享者未授权这条连接用于自动化。',
		'The owner has not granted automation access to this model.',
	],
	MODEL_NOT_CONFIGURED: [
		'请选择可用于自动化的模型连接。',
		'Choose a model connection available for automations.',
	],
	MCP_CONNECTION_UNAVAILABLE: [
		'请检查本计划选择的 MCP 连接。',
		'Check the MCP servers selected for this schedule.',
	],
	INVALID_OPTIONS: ['请编辑计划并核对执行选项。', 'Edit this schedule and check the execution settings.'],
	CONVERSATION_LIMIT: [
		'会话数量已达上限。请先检查存储空间。',
		'Chat limit reached. Review your storage first.',
	],
	CONVERSATION_UNAVAILABLE: ['无法创建会话。', 'Could not open a private chat.'],
	CREDENTIAL_FAILED: ['无法为本次执行建立授权会话。', 'Could not authorize this run.'],
	NOTIFICATION_FAILED: ['未能保存站内通知。', 'Could not save the notification.'],
	STOPPED: ['已停止，已执行的改动会保留。', 'Stopped. Completed changes remain.'],
	NEEDS_ATTENTION: ['打开会话，审核操作或继续执行。', 'Open the chat to review actions or continue.'],
	TIMEOUT: ['执行超时，重试前请先核对会话。', 'Run timed out. Check the chat before retrying.'],
	AGENT_FAILED: ['模型或工具未能完成，请查看会话。', 'The model or tool did not finish. Check the chat.'],
	INTERRUPTED: [
		'执行中断，结果可能不完整。重试前请先核对会话。',
		'Run interrupted. Check the chat for completed changes before retrying.',
	],
}
export function runFailure(code: string | undefined, zh: boolean) {
	return code && Object.hasOwn(failures, code)
		? failures[code][zh ? 0 : 1]
		: zh
			? '执行遇到问题，请核对记录后再重试。'
			: 'Check the run details before retrying.'
}

export function runFeedback(key: string | undefined, zh: boolean) {
	const labels: Record<string, [string, string]> = {
		running: ['执行中。可离开此页，执行会继续。', 'Run in progress. You can leave this page.'],
		succeeded: ['执行已完成。', 'Run completed.'],
		failed: ['执行失败。请查看执行记录。', 'Run failed. Check the run details.'],
		interrupted: ['执行已中断，结果可能不完整。', 'Run interrupted. The result may be incomplete.'],
		canceled: ['执行已停止。已完成的改动会保留。', 'Run stopped. Completed changes remain.'],
		needs_attention: ['执行需要处理。请查看执行记录。', 'Run needs attention. Check the run details.'],
	}
	const index = zh ? 0 : 1
	return key && Object.hasOwn(labels, key)
		? labels[key][index]
		: zh
			? '已收到执行回执。请查看历史记录核对结果。'
			: 'Run receipt received. Check the history for the outcome.'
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
