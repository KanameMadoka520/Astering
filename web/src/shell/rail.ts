import type { Project } from '@sdk/types.gen'

export const railSize = 24
export function projectOrder(projects: Project[], from: number, to: number) {
	if (from < 0 || to < 0 || from >= projects.length || to >= projects.length || from === to) return
	const source = projects[from]
	if (
		!source.id ||
		source.id < 0 ||
		source.is_archived ||
		(source.max_permission ?? 0) < 1 ||
		!source.updated
	)
		return
	const lower = projects[to - (from > to ? 1 : 0)]
	const upper = projects[to + (from < to ? 1 : 0)]
	if (!lower && !upper) return
	const before = lower?.position,
		after = upper?.position
	if ((lower && before === undefined) || (upper && after === undefined)) return
	const position =
		before === undefined
			? after! - 65536
			: after === undefined
				? before + 65536
				: before + (after - before) / 2
	if (
		!Number.isFinite(position) ||
		(before !== undefined && position <= before) ||
		(after !== undefined && position >= after)
	)
		return
	return { id: source.id, updated: source.updated, parent: source.parent_project_id ?? 0, position }
}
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
