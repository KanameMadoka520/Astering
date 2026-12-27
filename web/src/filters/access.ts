import type { Project, SavedFilter, Task } from '@sdk/types.gen'
import { filterID } from './model'

// A negative id is only a projection. Column ownership is checked separately
// from the right to edit each task in its actual source project.
export interface FilterScope {
	project: number
	user: number
	sources: ReadonlyMap<number, Project>
}

export function ownsFilter(id: number, user: number, record?: SavedFilter) {
	return id < -1 && user > 0 && record?.id === filterID(id) && record.owner?.id === user
}

export function scopeFor(
	id: number,
	user: number,
	projects: Project[],
	record?: SavedFilter,
): FilterScope | undefined {
	if (!ownsFilter(id, user, record)) return
	const sources = new Map<number, Project>()
	for (const source of projects) if (source.id && source.id > 0) sources.set(source.id, source)
	return { project: id, user, sources }
}

export function sourceWritable(source: Project | undefined, task: Task) {
	return (
		!!source &&
		(source.id ?? 0) > 0 &&
		source.id === task.project_id &&
		!source.is_archived &&
		(source.max_permission ?? 0) > 0
	)
}

// A task can enter, leave or change in several personal projections at once.
// Inactive projections are marked stale without loading all of them.
export function refreshTaskLists(cache: import('@tanstack/svelte-query').QueryClient, source?: number) {
	return cache.invalidateQueries({
		predicate: ({ queryKey: [kind, id] }) =>
			(kind === 'views' || kind === 'board') && typeof id === 'number' && (id === source || id < -1),
	})
}
