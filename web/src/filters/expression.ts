import type { Project } from '@sdk/types.gen'

export function projectNames(projects: Project[]) {
	const byId = new Map<string, string>()
	const byName = new Map<string, string>()
	const rows = projects
		.filter((p) => p.id && p.id > 0 && !p.is_archived && p.title)
		.map((p) => ({ id: String(p.id), title: p.title! }))
	const seen = new Set<string>()
	for (const { id, title } of rows) {
		// Ambiguous names, numbers and expression delimiters stay numeric.
		if (/^[+-]?\d+$|[&|()'",\\\r\n]/.test(title) || title.trim() !== title) continue
		if (seen.has(title)) {
			const old = byName.get(title)
			if (old) byId.delete(old)
			byName.delete(title)
			continue
		}
		seen.add(title)
		byId.set(id, title)
		byName.set(title, id)
	}
	return { rows, byName, byId }
}

const dates = new Map([
	['dueDate', 'due_date'],
	['startDate', 'start_date'],
	['endDate', 'end_date'],
	['doneAt', 'done_at'],
	['due_date', 'due_date'],
	['start_date', 'start_date'],
	['end_date', 'end_date'],
	['done_at', 'done_at'],
	['created', 'created'],
	['updated', 'updated'],
])

type Slice = { from: number; to: number; value: string }
type Field = Slice & { field: string; name: number }
function* values(text: string): Generator<Field> {
	// A quoted search term can contain logical operators or complete rules.
	let start = 0,
		quote = ''
	for (let i = 0; i <= text.length; i++) {
		const c = text[i]
		if (quote) {
			if (c === '\\') i++
			else if (c === quote) quote = ''
			continue
		}
		if (c === '"' || c === "'") {
			quote = c
			continue
		}
		if (i < text.length && !'()&|'.includes(c)) continue
		const clause = text.slice(start, i)
		const rule = /^(\s*)(\w+)(\s*(?:!=|<=|>=|=|<|>|(?:not )?in\b)\s*)/.exec(clause)
		if (rule) {
			const [, pad, field, op] = rule
			const name = start + pad.length
			let from = start + rule[0].length
			const multi = op.trim().endsWith('in') && (field === 'project' || field === 'project_id')
			for (const part of multi ? text.slice(from, i).split(',') : [text.slice(from, i)]) {
				const value = part.trim()
				const left = from + part.length - part.trimStart().length
				yield { field, name, from: left, to: left + value.length, value }
				from += part.length + 1
			}
		}
		start = i + 1
	}
}

export function projectRule(text: string, names: ReturnType<typeof projectNames>, display: boolean) {
	let out = '',
		start = 0
	for (const { name, field, value, from, to } of values(text)) {
		const date = dates.get(field)
		if (date && !display && field !== date) {
			out += text.slice(start, name) + date
			start = name + field.length
		}
		if (field !== 'project' && field !== 'project_id') continue
		const mapped = (display ? names.byId : names.byName).get(value)
		if (mapped) {
			out += text.slice(start, from) + mapped
			start = to
		}
	}
	return out + text.slice(start)
}

export function suggestion(text: string, cursor: number) {
	for (const part of values(text)) {
		const { field, from, to, value } = part
		if (cursor < from || cursor > to) continue
		if (field === 'project' || field === 'project_id') return { ...part, kind: 'project' as const }
		if (dates.has(field) && /^\d{4}-\d{2}-\d{2}$/.test(value)) return { ...part, kind: 'date' as const }
	}
}

export function replaceValue(text: string, range: Slice, next: string) {
	return text.slice(0, range.from) + next + text.slice(range.to)
}
