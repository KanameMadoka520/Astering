import type { Session } from '../core/session'
import type { VersionReceipt } from './receipts'
// A completed run can restore the same project more than once. Invalidate the union of
// touched rows, then ask the server which entities are still accessible. Never patch
// user-visible tasks or permissions with model output or a historic snapshot.
export async function syncSnapshots(session: Session, events: VersionReceipt[]) {
	if (!events.length || session.signal.aborted) return
	const projects = new Set<number>(),
		ids = new Set<number>()
	let restored = false
	for (const event of events) {
		projects.add(event.project)
		if (event.tasks) {
			restored = true
			for (const set of [event.tasks.active, event.tasks.removed]) for (const id of set) ids.add(id)
		}
	}
	const lists = new Set(['projects', 'history', 'calendar-tasks', 'upcoming'])
	const regional = new Set(['views', 'board', 'columns', 'announcement'])
	const taskKeys = new Set([
		'task',
		'task-reactions',
		'comments',
		'routine',
		'routine-history',
		'attachments',
	])
	const affected = ({ queryKey: [key, id] }: { queryKey: readonly unknown[] }) =>
		taskKeys.has(String(key)) && ids.has(Number(id))
	const match = (q: { queryKey: readonly unknown[] }) => {
		const [key, id] = q.queryKey
		if (key === 'project-versions') return projects.has(Number(id))
		if (key === 'drive' || key === 'storage') return true
		return (
			restored &&
			(lists.has(String(key)) || (regional.has(String(key)) && projects.has(Number(id))) || affected(q))
		)
	}
	await session.cache.cancelQueries({ predicate: match })
	if (session.signal.aborted) return
	session.cache.removeQueries({ type: 'inactive', predicate: affected })
	await session.cache.invalidateQueries({ predicate: match })
}
