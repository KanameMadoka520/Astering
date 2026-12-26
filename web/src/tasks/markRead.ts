import { tasksMarkRead } from '@sdk/sdk.gen'
import type { Bucket, Task } from '@sdk/types.gen'
import type { QueryClient } from '@tanstack/svelte-query'
import type { Session } from '../core/session'

// A receipt changes only our copy of the unread indicator. Preserve all
// other fields (including pending edits) and the original cache age.
export function patchRead(cache: QueryClient, id: number) {
	function mark(task: Task) {
		return task.id === id && task.is_unread ? { ...task, is_unread: false } : task
	}
	function markList(tasks: Task[] | null | undefined) {
		return tasks?.some((task) => task.id === id && task.is_unread) ? tasks.map(mark) : tasks
	}
	type Page = { items?: Task[] | null }
	function apply<T>(key: readonly unknown[], change: (value: T) => T) {
		for (const [queryKey, data] of cache.getQueriesData<T>({ queryKey: key })) {
			if (!data) continue
			const next = change(data)
			if (next !== data)
				cache.setQueryData(queryKey, next, { updatedAt: cache.getQueryState(queryKey)?.dataUpdatedAt })
		}
	}
	apply<Task>(['task', id], mark)
	apply<Page>(['views'], (page) => {
		const items = markList(page.items)
		return items === page.items ? page : { ...page, items }
	})
	apply<Bucket[]>(['board'], (lanes) => {
		let changed = false
		const next = lanes.map((lane) => {
			const tasks = markList(lane.tasks)
			if (tasks === lane.tasks) return lane
			changed = true
			return { ...lane, tasks }
		})
		return changed ? next : lanes
	})
}

const active = new WeakMap<Session, Map<number, Promise<void>>>()
export function acknowledge(session: Session, id: number) {
	const calls = active.get(session) ?? new Map<number, Promise<void>>()
	const pending = calls.get(id)
	if (pending) return pending
	active.set(session, calls)
	const call = tasksMarkRead({ client: session.client, path: { task: id }, signal: session.signal })
		.then(() => {
			session.check()
			patchRead(session.cache, id)
		})
		.finally(() => calls.delete(id))
	calls.set(id, call)
	return call
}
