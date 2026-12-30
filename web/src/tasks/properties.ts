import type { Task, TaskReminder } from '@sdk/types.gen'
import { localize } from '../i18n/messages.svelte'
import { EMPTY, dateShift, isDay, type Clock } from '../views/schedule'

export const units = [604800, 86400, 3600, 60, 1] as const
export function priorities(zh: boolean) {
	return [
		localize('task.priority.unset', zh ? '未设置' : 'Unset'),
		localize('task.priority.low', zh ? '低' : 'Low'),
		localize('task.priority.medium', zh ? '中' : 'Medium'),
		localize('task.priority.high', zh ? '高' : 'High'),
		localize('task.priority.urgent', zh ? '紧急' : 'Urgent'),
		localize('task.priority.doNow', zh ? '立即处理' : 'Do now'),
	]
}
const maxDelay = 10 * 365 * 86400
export function period(seconds: number) {
	const unit = seconds ? (units.find((n) => seconds % n === 0) ?? 1) : 60
	return { amount: Math.abs(seconds) / unit, unit }
}
export const repeated = (task: Task) => !!task.repeat_after || task.repeat_mode === 1
const wholeSecond = (instant: string) => Math.floor(Date.parse(instant) / 1000)
const selectionValue = (instant: string) => new Date(wholeSecond(instant) * 1000).toISOString()
export function reminder(
	clock: Clock,
	r: TaskReminder = { relative_to: 'due_date', relative_period: -600 },
) {
	const at = clock.local(r.reminder)
	const originalInstant = !r.relative_to && at ? (r.reminder ?? '') : ''
	return {
		anchor: r.relative_to || '',
		at,
		originalInstant,
		selectedInstant: originalInstant ? selectionValue(originalInstant) : '',
		sign: (r.relative_period ?? 0) > 0 ? 1 : -1,
		...period(r.relative_period ?? 0),
	}
}
type ReminderDraft = ReturnType<typeof reminder>
const withSeconds = (at: string) => (at.length === 16 ? at + ':00' : at)
export function setReminderTime(row: ReminderDraft, value: string, clock: Clock) {
	const at = withSeconds(value)
	if (at === row.at) return
	row.at = at
	row.selectedInstant =
		row.originalInstant && at === clock.local(row.originalInstant) ? selectionValue(row.originalInstant) : ''
}
function reminderInstant(row: ReminderDraft, clock: Clock) {
	if (
		row.originalInstant &&
		withSeconds(row.at) === clock.local(row.originalInstant) &&
		row.selectedInstant === selectionValue(row.originalInstant)
	) {
		return row.originalInstant
	}
	const candidates = clock.instants(row.at)
	return candidates.length === 1 ? candidates[0] : candidates.find((instant) => instant === row.selectedInstant)
}
export function initialize(task: Task, clock: Clock) {
	return {
		priority: task.priority ?? 0,
		progress: Math.round((task.percent_done ?? 0) * 100),
		color: task.hex_color ?? '',
		favorite: !!task.is_favorite,
		description: task.description ?? '',
		allDay: !!task.all_day,
		dates: clock.draft(task),
		mode: repeated(task) ? (task.repeat_mode ?? 0) : -1,
		repeat: period(task.repeat_after || 86400),
		reminders: (task.reminders ?? []).map((r) => reminder(clock, r)),
	}
}
export type Form = ReturnType<typeof initialize>
export function newReminder(form: Form, clock: Clock) {
	const order = form.allDay ? (['due_date'] as const) : (['due_date', 'start_date', 'end_date'] as const)
	const anchor = order.find((key) => form.dates[key]) ?? ''
	return reminder(clock, { relative_to: anchor, relative_period: anchor ? -86400 : 0 })
}
export type Issue = 'range' | 'delay' | 'reminder' | 'duplicate' | 'missing' | 'progress'
export function switchDay(f: Form, day: boolean, clock: Clock) {
	const dates = f.dates
	if (day) {
		const first = (
			dates.start_date ||
			dates.end_date ||
			dates.due_date ||
			clock.local(new Date().toISOString())
		).slice(0, 10)
		dates.start_date = first
		dates.end_date = dates.end_date.slice(0, 10) || first
	} else {
		dates.start_date = ''
		dates.end_date = ''
	}
	f.allDay = day
}
export function changes(f: Form, task: Task, clock: Clock): Issue | Partial<Task> {
	const old = initialize(task, clock)
	const out: Partial<Task> = {}
	if (f.favorite !== old.favorite) out.is_favorite = f.favorite
	if (f.color !== old.color) out.hex_color = f.color
	if (f.priority !== old.priority) out.priority = f.priority
	if (f.description !== old.description) out.description = f.description
	if (f.progress !== old.progress) {
		if (!Number.isInteger(f.progress) || f.progress < 0 || f.progress > 100) return 'progress'
		out.percent_done = f.progress / 100
	}
	const changed = f.allDay !== old.allDay
	const dates = clock.changes(f.dates, changed ? { all_day: f.allDay, due_date: task.due_date } : task)
	if (!dates || (f.allDay && (!isDay(f.dates.end_date) || !isDay(dateShift(f.dates.end_date, 1)))))
		return 'range'
	Object.assign(out, dates)
	if (changed) {
		out.all_day = f.allDay
		if (f.allDay) {
			out.start_date = EMPTY
			out.end_date = EMPTY
		} else {
			out.all_day_start = ''
			out.all_day_end = ''
		}
	}
	const interval = f.mode === 0 || f.mode === 2 ? f.repeat.amount * f.repeat.unit : 0
	if (
		(f.mode === 0 || f.mode === 2) &&
		(!Number.isSafeInteger(interval) ||
			interval <= 0 ||
			interval > maxDelay ||
			(f.allDay && interval % 86400))
	)
		return 'delay'
	if (f.mode !== old.mode || (f.mode !== 1 && interval !== (task.repeat_after ?? 0))) {
		out.repeat_mode = Math.max(f.mode, 0)
		out.repeat_after = interval
	}
	if (JSON.stringify(f.reminders) !== JSON.stringify(old.reminders)) {
		const rows: TaskReminder[] = []
		const seen = new Set<string>()
		for (const r of f.reminders) {
			if (!r.anchor) {
				const iso = reminderInstant(r, clock)
				if (!iso) return 'reminder'
				const key = String(wholeSecond(iso))
				if (seen.has(key)) return 'duplicate'
				seen.add(key)
				rows.push({ reminder: iso, relative_to: '', relative_period: 0 })
			} else {
				const period = r.amount * r.unit
				if (
					!Number.isSafeInteger(period) ||
					period < 0 ||
					period > maxDelay ||
					!['start_date', 'end_date', 'due_date', 'routine_period_end'].includes(r.anchor) ||
					(r.anchor === 'routine_period_end' && r.sign > 0 && period > 0)
				)
					return 'reminder'
				if (
					r.anchor !== 'routine_period_end' &&
					(!f.dates[r.anchor as keyof Form['dates']] || (f.allDay && r.anchor !== 'due_date'))
				)
					return 'missing'
				const key = r.anchor + '/' + r.sign * period
				if (seen.has(key)) return 'duplicate'
				seen.add(key)
				rows.push({ relative_to: r.anchor, relative_period: r.sign * period })
			}
		}
		out.reminders = rows
	}
	return out
}
