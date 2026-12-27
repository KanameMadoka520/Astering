import type { BoardProps, ProjectView } from './types'

export type LaneRole = 'default_bucket_id' | 'done_bucket_id'
export function mayChangeRole({ project, view, session, privateMode }: BoardProps) {
	return (
		!!session &&
		!session.guest &&
		!privateMode &&
		(project.id ?? 0) > 0 &&
		project.max_permission === 2 &&
		!project.is_archived &&
		!!view.id &&
		view.view_kind === 'kanban' &&
		view.bucket_configuration_mode === 'manual'
	)
}
export function viewChanged(current: ProjectView, before: ProjectView) {
	return (
		current.id !== before.id ||
		current.updated !== before.updated ||
		current.default_bucket_id !== before.default_bucket_id ||
		current.done_bucket_id !== before.done_bucket_id
	)
}
export function roleTarget(before: ProjectView, role: LaneRole, id: number) {
	return before[role] === id ? 0 : id
}

/** A column role belongs to the project view, not to the named bucket. Keep
 * this operation separate from rename/limit edits; neither can silently
 * overwrite another administrator's concurrent change. */
export async function changeRole(
	source: () => BoardProps | undefined,
	before: ProjectView,
	role: LaneRole,
	id: number,
) {
	const initial = source()
	const session = initial?.session
	const pid = initial?.project.id
	if (!session || !pid || !mayChangeRole(initial)) throw new DOMException('Closed', 'AbortError')
	const { persist, initialize } = await import('../views/layouts')
	session.check()
	const props = source()
	if (!props || props.session !== session || props.project.id !== pid)
		throw new DOMException('Closed', 'AbortError')
	if (
		!mayChangeRole(props) ||
		viewChanged(props.view, before) ||
		!props.buckets.some((bucket) => bucket.id === id)
	)
		throw Object.assign(new Error('stale'), { status: 409 })
	try {
		const draft = initialize(before)
		draft[role === 'default_bucket_id' ? 'defaultId' : 'doneId'] = roleTarget(before, role, id)
		await persist(session, pid, before, draft)
		session.check()
		session.workspaceChanged()
	} finally {
		if (!session.signal.aborted) {
			await Promise.all(
				[['projects'], ['views', pid], ['board', pid], ['columns', pid]].map((queryKey) =>
					session.cache.invalidateQueries({ queryKey }),
				),
			)
			session.check()
		}
	}
}
