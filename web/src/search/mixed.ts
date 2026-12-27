import { prefixed } from '../quick/prefixed'
import type { Project, Label } from '@sdk/types.gen'

export type Limits = { project?: string; labels: string[]; ambiguous?: boolean }
const fold = (s?: string) => s?.trim().toLowerCase()
export function mixedQuery(raw: string, prefix: { project: string; label: string }) {
	const source = raw.trim()
	if (/^(['"]).+\1$/.test(source)) return
	const limits: Limits = { labels: [] }
	const seen = new Set<string>()
	let flags = 0
	const text = source
		.replace(prefixed, (matched, space, marker, double, single, plain) => {
			const value = (double ?? single ?? plain).trim()
			if (!value) return matched
			if (marker === prefix.project) {
				if (limits.project && fold(limits.project) !== fold(value)) limits.ambiguous = true
				limits.project = value
			} else if (marker === prefix.label) {
				const key = value.toLowerCase()
				if (!seen.has(key)) {
					limits.labels.push(value)
					seen.add(key)
				}
			} else return matched
			flags++
			return space
		})
		.trim()
		.replace(/\s+/g, ' ')
	// A single prefix remains a directory lookup, including names with spaces.
	if (
		!flags ||
		(flags === 1 && (!text || ([prefix.project, prefix.label].includes(source[0]) && !/^.["']/.test(source))))
	)
		return
	return { scope: 'tasks' as const, text, limits }
}

function exact(items: { id?: number; title?: string; identifier?: string }[], title: string) {
	const name = fold(title)
	const rows = items.filter(
		(item) => item.id && item.id > 0 && (fold(item.title) === name || fold(item.identifier) === name),
	)
	return rows.length === 1 && Number.isSafeInteger(rows[0].id) ? rows[0].id : undefined
}
export function projectID(projects: Project[], limits: Limits) {
	return !limits.ambiguous && limits.project ? exact(projects, limits.project) : undefined
}
export function labelIDs(items: Label[], limits: Limits) {
	const ids: number[] = []
	for (const title of limits.labels) {
		const id = exact(items, title)
		if (!id) return
		ids.push(id)
	}
	return ids
}
