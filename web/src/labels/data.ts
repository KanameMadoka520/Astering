import { refreshTaskLists } from '../filters/access'
import * as api from '@sdk/sdk.gen'
import type { Label, JsonPatchOp, Task } from '@sdk/types.gen'
import type { Session } from '../core/session'

export const defaultLabelColor = '0577c6'

export function lookup(session: Session, q: string, page: number, enabled = true) {
	return {
		queryKey: ['labels', 'list', q, page],
		enabled,
		staleTime: 0,
		queryFn: async ({ signal }: { signal: AbortSignal }) =>
			(await api.labelsList({ client: session.client, query: { q, page, per_page: 24 }, signal })).data,
	}
}
function refresh(session: Session, task?: Task) {
	session.check()
	if (task) void refreshTaskLists(session.cache, task.project_id)
	const keys = task
		? [['labels'], ['task', task.id], ['upcoming'], ['calendar-tasks']]
		: [['labels'], ['task'], ['views'], ['board'], ['upcoming'], ['calendar-tasks']]
	return Promise.all(keys.map((queryKey) => session.cache.invalidateQueries({ queryKey })))
}
export async function save(
	session: Session,
	input: { title: string; hex_color: string; description: string },
	original?: Label,
) {
	const client = session.client
	let result: Label
	if (original) {
		const ops: JsonPatchOp[] = []
		for (const key of ['title', 'hex_color', 'description'] as const) {
			const path = '/' + key
			if ((original[key] ?? '') !== input[key])
				ops.push({ op: 'test', path, value: original[key] ?? '' }, { op: 'replace', path, value: input[key] })
		}
		if (!ops.length) return original
		result = (await api.patchLabelsRead({ client, path: { id: original.id! }, body: ops })).data
	} else result = (await api.labelsCreate({ client, body: input })).data
	if (original) await refresh(session)
	else await session.cache.invalidateQueries({ queryKey: ['labels', 'list'] })
	return result
}
export async function remove(session: Session, id: number) {
	await api.labelsDelete({ client: session.client, path: { id } })
	await refresh(session)
}
export async function assign(session: Session, task: Task, id: number, adding: boolean) {
	const client = session.client,
		path = { task: task.id! }
	if (adding) await api.taskLabelsCreate({ client, path, body: { label_id: id } })
	else await api.taskLabelsDelete({ client, path: { ...path, label: id } })
	await refresh(session, task)
}
