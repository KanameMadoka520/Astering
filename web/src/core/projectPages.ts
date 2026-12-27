import type { PaginatedProject, Project, ProjectView } from '@sdk/types.gen'

/** One authenticated catalog may contain both real projects and saved filters.
 * Fetch the first page alone. Its declared page count is a ceiling for this read,
 * even when a concurrent import adds projects. Only schedule one small batch at
 * a time. Avoid large speculative queues and preserve server order. */
export async function projectPages(
	read: (page: number, signal: AbortSignal) => Promise<PaginatedProject>,
	lifetime: AbortSignal,
) {
	const list: Project[] = []
	const seen = new Set<number>()
	const append = (data: PaginatedProject) => {
		for (const item of data.items ?? []) {
			if (!item.id || seen.has(item.id)) continue
			list.push(item)
			seen.add(item.id)
		}
	}
	lifetime.throwIfAborted()
	const first = await read(1, lifetime)
	lifetime.throwIfAborted()
	append(first)
	let last = first.total_pages ?? 1
	if (!list.length || !Number.isSafeInteger(last) || last <= 1) return list
	const stop = new AbortController()
	const signal = AbortSignal.any([lifetime, stop.signal])
	try {
		for (let next = 2; next <= last; next += 3) {
			const batch = []
			const before = list.length
			for (let page = next; page <= last && page < next + 3; page++) batch.push(read(page, signal))
			const pages = await Promise.all(batch)
			signal.throwIfAborted()
			for (const [index, data] of pages.entries()) {
				if (next + index > last || !data.items?.length) return list
				append(data)
				const total = data.total_pages
				if (total !== undefined && Number.isSafeInteger(total) && total >= 0) last = Math.min(last, total)
			}
			if (before === list.length) break
		}
		return list
	} catch (e) {
		stop.abort()
		throw e
	}
}

export type CatalogBoard = { project: Project; view: ProjectView }
export type Destination = { name: string; project: number | null; view: number | null }

// Only an exact, positive, server-returned board may begin loading while
// later pages of the authenticated catalog are outstanding. In particular
// never derive a project from a task id or a saved filter.
export function firstBoard(items: readonly Project[], route: Destination): CatalogBoard | undefined {
	const { project: p, view: v } = route
	if (
		route.name !== 'project' ||
		!p ||
		!v ||
		p < 1 ||
		v < 1 ||
		!Number.isSafeInteger(p) ||
		!Number.isSafeInteger(v)
	)
		return
	const project = items.find((item) => item.id === p)
	if (!project || project.is_archived || ![0, 1, 2].includes(project.max_permission ?? -1)) return
	const view = project.views?.find((item) => item.id === v)
	if (view?.view_kind !== 'kanban' || view.project_id !== p) return
	return { project, view }
}
