import * as sdk from '@sdk/sdk.gen'
import type { Label, Task } from '@sdk/types.gen'
import { projectIndex } from '../core/projects'
import type { Relation } from '../board/types'
import type { Session } from '../core/session'
import {
	Ineligible,
	label,
	request,
	receipt,
	target,
	type Bindings,
	type Directory,
	type Options,
	type Ready,
} from './plan'

export function service(s: Session, signal: AbortSignal) {
	const client = s.client
	function check() {
		s.check()
		signal.throwIfAborted()
		if (s.guest) throw new Ineligible('permission')
	}
	const directory: Directory = {
		projects: () => {
			check()
			return projectIndex(s).queryFn({ signal })
		},
		async people(project, q) {
			check()
			const { data } = await sdk.projectsUsersSearch({ client, path: { project }, query: { q }, signal })
			check()
			if ((data.total_pages ?? 1) > 1) throw new Ineligible('person', q)
			return data.items ?? []
		},
		async labels(q) {
			const result: Label[] = []
			for (let page = 1; ; page++) {
				check()
				const { data } = await sdk.labelsList({ client, query: { q, page, per_page: 50 }, signal })
				check()
				const items = data.items ?? []
				if (page > 1 && !items.length) throw new Ineligible('changed')
				result.push(...items)
				if (page >= (data.total_pages ?? 1)) return result
			}
		},
	}
	const bindings: Bindings = {
		check,
		async read(task) {
			check()
			const { data } = await sdk.tasksRead({ client, path: { task }, signal })
			check()
			return data
		},
		async newLabel(name) {
			const existing = label(await directory.labels(name), name)
			if (existing.id) return existing.id
			check()
			const { data } = await sdk.labelsCreate({ client, signal, body: { title: name } })
			check()
			if (!data.id || data.title !== name) throw new Ineligible('changed')
			return data.id
		},
		async apply(task, type, id) {
			check()
			if (type === 'person')
				await sdk.taskAssigneesCreate({ client, path: { task }, signal, body: { user_id: id } })
			else await sdk.taskLabelsCreate({ client, path: { task }, signal, body: { label_id: id } })
			check()
		},
	}
	async function checkProject(id: number) {
		check()
		const { data } = await sdk.projectsRead({ client, path: { id }, signal })
		check()
		const current = target(data, undefined, [])
		if (current.id !== id) throw new Ineligible('changed')
		return current
	}
	async function create(ready: Ready, options: Options) {
		check()
		const project = ready.target.id
		// Explicit selectors are revalidated before every project write.
		if (ready.rows.some((item) => item.row.project)) {
			const current = await checkProject(project)
			if (current.title !== ready.target.title || current.identifier !== ready.target.identifier)
				throw new Ineligible('changed')
		}
		const tasks = request(ready, options)
		const args = { client, signal, path: { project } }
		const saved =
			tasks.length === 1
				? [(await sdk.tasksCreate({ ...args, body: tasks[0] })).data]
				: ((await sdk.tasksBulkCreate({ ...args, body: { tasks } })).data.tasks ?? [])
		check()
		return receipt(ready, saved)
	}
	async function refresh(id: number, tasks?: Task[]) {
		if (s.signal.aborted) return
		const keys: unknown[][] = [
			['views', id],
			['board', id],
			['upcoming'],
			['calendar-tasks'],
			['history'],
			['labels'],
		]
		for (const t of tasks ?? []) if (t.id && s.cache.getQueryState(['task', t.id])) keys.push(['task', t.id])
		await Promise.all(keys.map((queryKey) => s.cache.invalidateQueries({ queryKey })))
	}
	async function relate(item: Task, anchor: Task, kind: Relation) {
		const parent = await bindings.read(anchor.id!)
		if (parent.id !== anchor.id || parent.project_id !== anchor.project_id) throw new Ineligible('changed')
		check()
		await sdk.tasksRelationsCreate({
			client,
			signal,
			path: { task: item.id! },
			body: { other_task_id: anchor.id!, relation_kind: kind },
		})
		check()
	}
	return { directory, bindings, checkProject, create, refresh, relate }
}
