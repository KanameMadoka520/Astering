import { prefixed } from './prefixed'
import type { TaskWritable, UserGeneralSettings, TaskReminder } from '@sdk/types.gen'
import { zoneFor } from '../history/dates'
import { frontend } from '../settings/preferred'
import { deadline, repeat } from './dates'

type Shape = {
	task: TaskWritable & { title: string }
	labels: string[]
	people: string[]
	project?: string
	repeat?: string
	issue?: 'conflict' | 'date' | 'repeat' | 'reminders'
}
export type Row = Shape & { source: string }
export type Plan = { rows: Row[]; zone: string; parents?: Map<number, number> }

export function parseDraft(source: string, settings?: UserGeneralSettings): Plan | undefined {
	const lines = source.split(/\r\n?|\n/).filter((line) => line.trim())
	const entries = lines.map((line) => line.trim())
	const parsed = parse(entries, settings)
	if (entries.length < 2) return parsed

	const parents = new Map<number, number>()
	const stack: { row: number; width: number }[] = []
	for (const [row, line] of lines.entries()) {
		const indent = line.match(/^[ \t]*/)?.[0] ?? ''
		let width = 0
		for (const char of indent) width += char === '\t' ? 4 - (width % 4) : 1
		while (stack.length && stack.at(-1)!.width >= width) stack.pop()
		const parent = stack.at(-1)
		if (parent) parents.set(row, parent.row)
		stack.push({ row, width })
	}
	return {
		rows: parsed?.rows ?? entries.map(literal),
		zone: parsed?.zone ?? zoneFor(settings?.timezone),
		parents,
	}
}

export function literal(source: string): Row {
	return { source, task: { title: source }, labels: [], people: [] }
}
function reminderSettings(input: unknown) {
	if (!Array.isArray(input)) return []
	const reminders: TaskReminder[] = []
	for (const entry of input) {
		const period = entry?.relative_period
		if (!Number.isSafeInteger(period) || Math.abs(period) > 10 * 365 * 86400) return
		if (!reminders.some((r) => r.relative_period === period))
			reminders.push({ relative_to: 'due_date', relative_period: period })
	}
	return reminders
}

/** Parse only at submit. Return undefined for a completely literal batch, so
 * ordinary input does not incur lookups, network writes or a second prompt. */
export function parse(lines: string[], settings?: UserGeneralSettings, now = Date.now()): Plan | undefined {
	const f = frontend(settings)
	const mode = f.quick_add_magic_mode ?? 'vikunja'
	if (mode !== 'vikunja' && mode !== 'todoist') return
	const zone = zoneFor(settings?.timezone)
	const due = deadline(zone, f.default_due_time, now)
	const defaults = reminderSettings(f.quick_add_default_reminders)
	function parseLine(raw: string): Row {
		const source = raw.trim()
		if (/^(['"])[\s\S]+\1$/.test(source) && source.slice(1, -1).trim()) {
			const row = literal(source)
			row.task.title = source.slice(1, -1).trim()
			return row
		}
		const row = literal(source)
		const values = new Map<string[], Set<string>>()
		const unique = (list: string[], word: string) => {
			const k = word.toLowerCase()
			const seen = values.get(list) ?? new Set<string>()
			if (!seen.has(k)) {
				list.push(word)
				seen.add(k)
				values.set(list, seen)
			}
		}
		const stripped = source
			.replace(prefixed, (matched, space, key, double, single, plain) => {
				const word = (double ?? single ?? plain).trim()
				if (!word) return matched
				if (key === '!') {
					if (!/^[0-5]$/.test(word)) return matched
					if (row.task.priority !== undefined && row.task.priority !== Number(word)) row.issue = 'conflict'
					row.task.priority = Number(word)
				} else if (key === (mode === 'todoist' ? '#' : '+')) {
					if (row.project && row.project.toLowerCase() !== word.toLowerCase()) row.issue = 'conflict'
					row.project = word
				} else if (key === (mode === 'todoist' ? '@' : '*')) unique(row.labels, word)
				else if (key === (mode === 'todoist' ? '+' : '@')) unique(row.people, word)
				else return matched
				return space
			})
			.trim()
			.replace(/\s+/g, ' ')
		const cycle = repeat(stripped)
		const date = due(cycle ? stripped.replace(cycle.match, ' ').trim() : stripped, !!cycle)
		const title = date.text.replace(/\s+/g, ' ').trim()
		if (!title) return literal(source)
		if (cycle) {
			row.task.repeat_after = cycle.repeat_after
			row.task.repeat_mode = cycle.repeat_mode
			row.repeat = cycle.match.trim()
			if (!cycle.valid) row.issue = 'repeat'
		}
		if (!date.valid) row.issue = 'date'
		if (date.due_date) {
			row.task.due_date = date.due_date
			if (!defaults) row.issue = 'reminders'
			else if (defaults.length) row.task.reminders = defaults
		}
		if (
			row.project ||
			row.people.length ||
			row.labels.length ||
			row.task.priority !== undefined ||
			date.due_date ||
			row.issue ||
			cycle
		)
			row.task.title = title
		return row
	}
	const rows = lines.map(parseLine)
	if (rows.some((r) => r.source !== r.task.title)) return { rows, zone }
}
