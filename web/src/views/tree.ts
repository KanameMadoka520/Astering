import type { Task, Project } from '@sdk/types.gen'
import { displayParents, hasId, type Card, type Index } from '../board/hierarchy'

// The server paginates roots before adding all visible descendants. It may
// include the same child under another parent on a later page. Scope both the
// de-duplication and parent choice to the current page; never carry rows over.
export function pageTasks(page?: Task[] | null) {
	const seen = new Set<number>()
	const result: Card[] = []
	for (const task of page ?? []) {
		if (!hasId(task) || task.id <= 0 || seen.has(task.id)) continue
		seen.add(task.id)
		result.push(task)
	}
	return result
}
export function localParents(tasks: Card[], index: Index) {
	return displayParents(index.parents, new Set(tasks.map((task) => task.id)))
}
export function parentInfo(index: Index, id: number, zh: boolean) {
	const all = index.parents.get(id)
	if (!all?.size || all.size < 2) return
	return {
		count: all.size,
		label:
			(zh ? '上级任务 · ' : 'Parents · ') +
			[...all].map((parent) => index.known.get(parent)?.title || '#' + parent).join(' / '),
	}
}

// A saved filter has its own title, but that title is never a task's project.
// Only display names from the current, permission-filtered directory.
export function projectLabel(task: Task, project: Project, sources?: ReadonlyMap<number, Project>) {
	const id = task.project_id
	if (!id || id < 1) return '—'
	const source = id === project.id ? project : sources?.get(id)
	return source?.id === id && source.title ? source.title : '#' + id
}
