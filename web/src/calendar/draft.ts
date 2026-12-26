import type { TaskReminder, TaskWritable } from '@sdk/types.gen'
import { addCalendarDays, resolveCalendarWallTime } from './calendar'
import { isDay } from '../views/schedule'
import type { Slot } from './model'

export const units = { minute: 60, hour: 3600, day: 86400, week: 604800 } as const
export const reminderKinds = ['start_date', 'end_date', 'due_date'] as const
export type Moment = 'start' | 'end' | 'due' | 'absolute'
export interface Repeat {
	mode: 'none' | 'regular' | 'monthly' | 'after'
	number: number
	unit: keyof typeof units
}
export type Issue = 'time' | 'order' | 'repeat' | 'reminders' | 'offset' | 'relative' | 'due'
export type Draft = ReturnType<typeof draft>
export function draft(slot: Slot, project: number) {
	return {
		title: '',
		notes: '',
		priority: 0,
		project,
		allDay: slot.allDay ?? false,
		first: slot.date,
		last: slot.date,
		dates: {
			start: slot.start ?? slot.date + 'T09:00',
			end: slot.end ?? slot.date + 'T10:00',
			due: '',
			absolute: '',
		},
		offset: { start: '', end: '', due: '', absolute: '' },
		reminders: [] as TaskReminder[],
		repeat: { mode: 'none', number: 1, unit: 'day' } as Repeat,
	}
}
const timePattern = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/
export function resolve(input: Draft, key: Moment, zone: string) {
	const value = input.dates[key]
	if (!timePattern.test(value) || !isDay(value.slice(0, 10))) return
	const result = resolveCalendarWallTime(value, zone)
	return result.kind === 'valid'
		? result.instant
		: result.kind === 'ambiguous' && result.instants.includes(input.offset[key])
			? input.offset[key]
			: undefined
}
export function notesHTML(value: string) {
	// Plain text only. Each line is a separate escaped paragraph.
	return value
		.trim()
		.split(/\r?\n/)
		.map(
			(line) =>
				'<p>' +
				(line.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;') || '<br>') +
				'</p>',
		)
		.join('')
}
export function prepare(input: Draft, zone: string): TaskWritable | Issue {
	const body: TaskWritable = {
		title: input.title.trim(),
		project_id: input.project,
		priority: input.priority,
	}
	if (input.notes.trim()) body.description = notesHTML(input.notes)
	if (input.allDay) {
		if (!isDay(input.first) || !isDay(input.last) || input.last >= '9998-12-31') return 'time'
		if (input.first > input.last) return 'order'
		body.all_day = true
		body.all_day_start = input.first
		body.all_day_end = addCalendarDays(input.last, 1)
	} else {
		const start = resolve(input, 'start', zone),
			end = resolve(input, 'end', zone)
		if (!start || !end) return 'offset'
		if (Date.parse(start) >= Date.parse(end)) return 'order'
		body.start_date = start
		body.end_date = end
	}
	if (input.dates.due) {
		body.due_date = resolve(input, 'due', zone)
		if (!body.due_date) return 'offset'
	}
	const repeat = input.repeat
	if (repeat.mode !== 'none') {
		const seconds = repeat.mode === 'monthly' ? 0 : repeat.number * units[repeat.unit]
		if (
			repeat.mode !== 'monthly' &&
			(!Number.isSafeInteger(repeat.number) ||
				seconds <= 0 ||
				!Number.isSafeInteger(seconds) ||
				seconds > 2147483647 ||
				(input.allDay && seconds % 86400 !== 0))
		)
			return 'repeat'
		body.repeat_after = seconds
		body.repeat_mode = repeat.mode === 'monthly' ? 1 : repeat.mode === 'after' ? 2 : 0
	}
	const reminders = [...input.reminders]
	if (input.dates.absolute) {
		const instant = resolve(input, 'absolute', zone)
		if (!instant) return 'offset'
		if (!reminders.some((r) => r.reminder === instant && !r.relative_to))
			reminders.push({ reminder: instant, relative_to: '', relative_period: 0 })
	}
	if (input.allDay && reminders.some((r) => r.relative_to === 'start_date' || r.relative_to === 'end_date'))
		return 'relative'
	if (!body.due_date && reminders.some((r) => r.relative_to === 'due_date')) return 'due'
	if (reminders.length) body.reminders = reminders
	return body
}
