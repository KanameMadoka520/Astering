import type { TimeEntry, TimeEntryWritable } from '@sdk/types.gen'
import { dateShift, isDay, epoch, type Clock } from '../views/schedule'

export type Entry = Required<
	Pick<
		TimeEntry,
		'id' | 'user_id' | 'start_time' | 'project_id' | 'task_id' | 'comment' | 'end_time' | 'updated'
	>
>
export interface Filters {
	from: string
	to: string
	task: number
	project: number
	user: string
	page: number
	q: string
}
export interface Draft {
	task: number
	project: number
	start: string
	end: string
	description: string
	live: boolean
}
export function draftFrom(row: Entry, clock: Clock): Draft {
	return {
		task: row.task_id,
		project: row.project_id,
		start: clock.local(row.start_time),
		end: clock.local(row.end_time ?? undefined),
		live: !row.end_time,
		description: row.comment,
	}
}
export function pendingDraft(submitted: Draft, latest: Draft, saved: Draft): Draft | undefined {
	if (JSON.stringify(submitted) === JSON.stringify(latest)) return
	// Preserve changes made in flight. A blank end previously meant "now".
	// Replaying it for a later comment change would silently extend this entry.
	return {
		...latest,
		start: submitted.start === latest.start ? saved.start : latest.start,
		end: submitted.end === latest.end && submitted.live === latest.live ? saved.end : latest.end,
	}
}
function valid(value?: number) {
	return value && value > 0 && Number.isSafeInteger(value) ? value : 0
}
export function normalize(row: TimeEntry): Entry | undefined {
	const id = valid(row.id),
		task_id = valid(row.task_id),
		project_id = valid(row.project_id),
		user_id = valid(row.user_id)
	const start = epoch(row.start_time),
		end = epoch(row.end_time ?? '')
	if (
		!id ||
		!user_id ||
		!!project_id === !!task_id ||
		!row.start_time ||
		start === undefined ||
		(row.end_time != null && (end === undefined || end < start))
	)
		return
	return {
		id,
		user_id,
		task_id,
		project_id,
		updated: row.updated ?? '',
		comment: row.comment ?? '',
		start_time: row.start_time,
		end_time: row.end_time ?? null,
	}
}
export function sameEntry(a: Entry, b: Entry | undefined) {
	return (
		!!b &&
		a.id === b.id &&
		a.user_id === b.user_id &&
		a.updated === b.updated &&
		a.task_id === b.task_id &&
		a.project_id === b.project_id &&
		a.comment === b.comment &&
		a.start_time === b.start_time &&
		a.end_time === b.end_time
	)
}
export function duration(row: Entry, now: number) {
	return Math.max(0, Math.floor(((epoch(row.end_time ?? '') ?? now) - Date.parse(row.start_time)) / 1000))
}
export function display(seconds: number) {
	return [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, Math.floor(seconds) % 60]
		.map((n) => String(n).padStart(2, '0'))
		.join(':')
}
export function fill(entries: Entry[], owner: number, clock: Clock, preference: string, now: string) {
	const explicit = /^([01]\d|2[0-3]):[0-5]\d$/.test(preference) ? preference : '09:00'
	const stamp = Date.parse(now)
	const start = entries.reduce<number | undefined>((best, entry) => {
		const epoch = entry.user_id === owner && entry.end_time ? Date.parse(entry.end_time) : NaN
		return !Number.isFinite(epoch) ? best : Math.max(best ?? 0, epoch)
	}, undefined)
	const fallback = clock.utc(clock.local(now).slice(0, 10) + 'T' + explicit)
	const first = start ?? (fallback ? Date.parse(fallback) : stamp)
	return { start: clock.local(new Date(Math.min(first, stamp)).toISOString()), end: clock.local(now) }
}
function unchanged(text: string, original: string | undefined, clock: Clock) {
	if (original && clock.local(original) === text) return original
	return text && clock.utc(text)
}
export function prepare(
	draft: Draft,
	clock: Clock,
	now: string,
	previous?: Entry,
): TimeEntryWritable | undefined {
	const start = unchanged(draft.start, previous?.start_time, clock)
	const end = draft.live
		? null
		: draft.end
			? unchanged(draft.end, previous?.end_time ?? undefined, clock)
			: now
	if (!start || (!draft.live && (!end || Date.parse(start) > Date.parse(end)))) return
	if (draft.live && (previous?.end_time || Date.parse(start) > Date.parse(now))) return
	const task = valid(draft.task),
		project = valid(draft.project)
	if (!!task === !!project) return
	return {
		start_time: start,
		end_time: end,
		comment: draft.description,
		...(task ? { task_id: task } : { project_id: project }),
	}
}
const relative = /^now(?:(?:[+-]\d{1,4}[smhdwMy])|(?:\/[smhdwMy])){0,3}$/
function boundary(value: string) {
	return !value || isDay(value) || relative.test(value)
}
export function defaults(): Filters {
	return { from: 'now/d', to: 'now/d+1d', task: 0, project: 0, user: '', page: 1, q: '' }
}
export function parse(params: URLSearchParams): Filters | undefined {
	const result = defaults()
	for (const key of ['project', 'task', 'page'] as const) {
		const value = params.get(key)
		if (value === null) continue
		if (!/^[1-9]\d*$/.test(value) || !valid(Number(value))) return
		result[key] = Number(value)
	}
	for (const key of ['from', 'to', 'user', 'q'] as const) result[key] = params.get(key) ?? result[key]
	if (
		!boundary(result.from) ||
		!boundary(result.to) ||
		(isDay(result.from) && isDay(result.to) && result.from >= result.to)
	)
		return
	return result
}
export function link(filters: Filters) {
	const params = new URLSearchParams()
	const base = defaults()
	for (const k of Object.keys(base) as (keyof Filters)[]) {
		if (base[k] !== filters[k]) params.set(k, String(filters[k]))
	}
	return '/time-tracking' + (params.size ? '?' + params : '')
}
export function expression(f: Filters, userId = 0) {
	if (!boundary(f.from) || !boundary(f.to) || (f.user && !valid(userId))) return
	const pieces: string[] = []
	if (f.from) pieces.push('start_time >= ' + f.from)
	if (f.to) pieces.push('start_time < ' + f.to)
	if (f.user) pieces.push('user_id = ' + userId)
	if (valid(f.task)) pieces.push('task_id = ' + f.task)
	if (valid(f.project)) pieces.push('project_id = ' + f.project)
	return pieces.join(' && ')
}
export function range(days: number, today: string) {
	return days < 1 ? { from: '', to: '' } : { from: dateShift(today, 1 - days), to: dateShift(today, 1) }
}
