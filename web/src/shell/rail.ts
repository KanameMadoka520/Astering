import type { Project } from '@sdk/types.gen'

export const railSize = 24
/** Keep the source order; locate the current project on first open only. */
export function railPage(projects: Project[], current: number | undefined, term: string, page?: number) {
	const needle = term.trim().toLowerCase()
	const matches = needle
		? projects.filter((p) =>
				[p.title, p.identifier, '#' + p.id].some((value) => value?.toLowerCase().includes(needle)),
			)
		: projects
	const pages = Math.max(1, Math.ceil(matches.length / railSize))
	const initial = current && !needle ? Math.floor(matches.findIndex((p) => p.id === current) / railSize) : 0
	const selected = Math.min(pages - 1, Math.max(0, page ?? initial))
	const first = selected * railSize
	return { selected, pages, count: matches.length, rows: matches.slice(first, first + railSize) }
}
