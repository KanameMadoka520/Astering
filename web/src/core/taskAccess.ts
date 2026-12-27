import type { Bucket, Project, Task, TaskReadOneBody } from '@sdk/types.gen'
import type { Session } from './session'
import { revokeTaskDrafts } from '../tasks/drafts'

type Reader = Pick<Session, 'user' | 'cache' | 'signal' | 'guest' | 'workspaceChanged'>
const catalog = ['projects'] as const

// A task read returns the effective project permission. Never grant a new
// capability from a card. Narrow permissions first, then re-read the catalog.
export function checkTaskScope(session: Reader, task: TaskReadOneBody) {
	const { cache } = session
	const grant = task.max_permission
	if (session.guest || session.signal.aborted || !task.project_id || ![0, 1, 2].includes(grant ?? -1)) return
	const entries = cache.getQueryData<Project[]>(catalog)
	const entry = entries?.find((p) => p.id === task.project_id)
	if (!entry || entry.max_permission === grant) return
	if (grant! < (entry.max_permission ?? 0)) {
		// Only a transition emits a session-scoped, data-free notification.
		// A repeated denial after another tab refreshes cannot ping-pong.
		session.workspaceChanged()
		cache.setQueryData(
			catalog,
			entries!.map((row) => (row === entry ? { ...row, max_permission: grant } : row)),
		)
	}
	void cache.invalidateQueries({ queryKey: catalog })
}

const privateData = new Set(['comments', 'task-reactions', 'routine', 'routine-history', 'task-image'])
const timelines = new Set(['upcoming', 'calendar-tasks', 'history'])
function mentions(task: Task, id: number) {
	return (
		task.id === id ||
		!!(
			task.related_tasks &&
			Object.values(task.related_tasks).some((group) => group?.some((row) => row.id === id))
		)
	)
}

// Call only after a denied GET on the task itself. A rejected write, missing
// attachment or transient failure says nothing about continued read access.
export function revokeTaskRead(session: Reader, id: number) {
	if (session.signal.aborted || !Number.isSafeInteger(id) || id < 1) return
	const { cache } = session
	if (!session.guest) {
		if (cache.getQueryData<Task>(['task', id])?.id === id) session.workspaceChanged()
		revokeTaskDrafts(session.user.id, id)
	}
	// Clear the stale response even when the observer stays mounted for retry.
	// Its in-flight query will publish the real failure immediately afterwards.
	cache.setQueryData(['task', id], null)
	cache.removeQueries({
		predicate: ({ queryKey: [kind, key] }) => key === id && privateData.has(String(kind)),
	})
	void cache.resetQueries({
		predicate: ({ queryKey: [kind, key], state }) => {
			if (timelines.has(String(kind))) return true
			if (!state.data) return false
			if (kind === 'task' && key !== id) return mentions(state.data as Task, id)
			if (kind === 'board')
				return (state.data as Bucket[]).some((lane) => lane.tasks?.some((task) => mentions(task, id)))
			if (kind === 'views')
				return !!(state.data as { items?: Task[] }).items?.some((task) => mentions(task, id))
			return false
		},
	})
	if (!session.guest) void cache.invalidateQueries({ queryKey: catalog })
}
