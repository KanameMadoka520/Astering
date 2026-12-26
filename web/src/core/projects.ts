import * as api from '@sdk/sdk.gen'
import type {
	JsonPatchOp,
	Project,
	Task,
	Bucket,
	ProjectView,
	ProjectViewBucketsTasksListData,
} from '@sdk/types.gen'
import { Failure, type Session } from './session'

export const projectIndex = (session: Session) => ({
	queryKey: ['projects'],
	queryFn: async ({ signal }: { signal: AbortSignal }) => {
		const list: Project[] = []
		const seen = new Set<number>()
		for (let page = 1; ; page++) {
			const { data } = await api.projectsList({
				client: session.client,
				query: { expand: 'permissions', page, per_page: 50 },
				signal,
			})
			const old = list.length
			for (const p of data.items ?? [])
				if (p.id && !seen.has(p.id)) {
					list.push(p)
					seen.add(p.id)
				}
			if (list.length === old || page >= (data.total_pages ?? 1)) break
		}
		session.check()
		return list
	},
})

export function taskQuery(session: Session, id: number | null) {
	return {
		queryKey: ['task', id],
		enabled: !!id,
		queryFn: async ({ signal }: { signal: AbortSignal }) => {
			const { data } = await api.tasksRead({
				client: session.client,
				path: { task: id! },
				query: { expand: ['buckets', 'comment_count'] },
				signal,
			})
			session.check()
			return data
		},
	}
}

const size = 25
const query: ProjectViewBucketsTasksListData['query'] = {
	sort_by: ['position'],
	order_by: ['asc'],
	expand: ['comment_count', 'is_unread'],
	per_page: size,
}
const keyFor = (p: number, v: number) => ['board', p, v] as const
function patchBody(before: Partial<Task | Project>, patch: Partial<Task | Project>) {
	const ops = Object.entries(patch).flatMap<JsonPatchOp>(([k, value]) => {
		const path = '/' + k
		const original = Reflect.get(before, k)
		return [
			...(original === undefined ? [] : [{ op: 'test' as const, path, value: original }]),
			{ op: 'replace', path, value },
		]
	})
	return { body: ops }
}

export function boardSource(session: Session, project: Project, view: ProjectView) {
	const { cache, client } = session
	const path = { project: project.id!, view: view.id! }
	const queryKey = keyFor(path.project, path.view)
	const snapshot = () => cache.getQueryData<Bucket[]>(queryKey)
	const extra = async (id: number, page: number, signal: AbortSignal) => {
		const { data } = await api.projectViewTasksList({
			client,
			path,
			signal,
			query: { ...query, page, filter: 'bucket_id = ' + id },
		})
		session.check()
		return (data.items ?? []).map((t) => ({ ...t, bucket_id: id }))
	}
	const getBoard = {
		queryKey,
		queryFn: async ({ signal }: { signal: AbortSignal }) => {
			const { data } = await api.projectViewBucketsTasksList({ client, path, query, signal })
			session.check()
			const existing = snapshot()
			const lanes = data.items ?? []
			if (!existing) return lanes
			// Keep the user's loaded pages across refetches. Avoid fetching any unopened lane tail.
			for (const b of lanes) {
				const loaded = existing.find((l) => l.id === b.id)?.tasks?.length ?? 0
				const count = Math.min(loaded, b.count ?? 0)
				for (let page = 2; (page - 1) * size < count; page++) {
					b.tasks = (b.tasks ?? []).concat(await extra(b.id!, page, signal))
				}
			}
			return lanes
		},
	}
	const invalidate = (key: readonly unknown[]) => cache.invalidateQueries({ queryKey: key })
	async function changed(task?: Task) {
		session.check()
		await cache.cancelQueries({ queryKey: ['board', path.project] })
		if (task?.id) {
			const key = ['task', task.id]
			await cache.cancelQueries({ queryKey: key })
			session.check()
			cache.setQueryData<Task>(key, (old) => (old ? { ...old, ...task } : undefined))
			void invalidate(key)
		}
		void invalidate(['upcoming'])
		await invalidate(['board', path.project])
	}
	const actions = {
		async oncreate(bucket_id: number, title: string) {
			const { data } = await api.tasksCreate({
				client,
				path: { project: path.project },
				body: { bucket_id, title },
			})
			await changed(data)
			return data
		},
		async onupdate(task: Task, changes: Partial<Task>) {
			const { data } = await api.patchTasksRead({
				client,
				path: { task: task.id! },
				...patchBody(task, changes),
			})
			await changed(data)
			return data
		},
		async onmove(task: Task, bucket: number, before_task_id?: number) {
			const body = { task_id: task.id, from_bucket_id: task.bucket_id, before_task_id }
			const { data } = await api.taskBucketUpdate({ client, path: { ...path, bucket }, body })
			await changed(data.task)
		},
		async onloadmore(id: number) {
			const before = snapshot()
			const lane = before?.find((b) => b.id === id)
			const loaded = lane?.tasks ?? []
			if (!lane || loaded.length >= (lane.count ?? 0)) return
			const page = Math.floor(loaded.length / size) + 1
			const items = await extra(id, page, session.signal)
			if (before !== snapshot() || !items.length || items.some((x) => loaded.some((y) => x.id === y.id))) {
				await invalidate(queryKey)
				throw new Failure(409)
			}
			cache.setQueryData(
				queryKey,
				before?.map((b) => (b === lane ? { ...b, tasks: [...loaded, ...items] } : b)),
			)
		},
		async oncreatebucket(title: string) {
			const { data } = await api.bucketsCreate({ client, path, body: { title } })
			await changed()
			return data
		},
		async onupdatebucket(b: Bucket, changes: Partial<Bucket>) {
			const { data } = await api.bucketsUpdate({
				client,
				path: { ...path, bucket: b.id! },
				body: { title: b.title, limit: b.limit, ...changes },
			})
			await changed()
			return data
		},
		async onfavorite(is_favorite: boolean) {
			const { data } = await api.patchProjectsRead({
				client,
				path: { id: path.project },
				...patchBody({}, { is_favorite }),
			})
			await cache.cancelQueries({ queryKey: ['projects'] })
			session.check()
			cache.setQueryData<Project[]>(['projects'], (old) =>
				old?.map((p) => (p.id === data.id ? { ...p, is_favorite: data.is_favorite } : p)),
			)
		},
		async getcover(task: Task, signal: AbortSignal): Promise<Blob> {
			const { data } = await api.taskAttachmentsDownload({
				client,
				path: { task: task.id!, attachment: task.cover_image_attachment_id! },
				signal,
				parseAs: 'blob',
			})
			if (!(data instanceof Blob)) throw new Failure(404)
			return data
		},
	}
	return { getBoard, actions }
}
