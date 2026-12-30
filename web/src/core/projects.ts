import { checkTaskScope, revokeTaskRead } from './taskAccess'
import { QueryObserver, isCancelledError, type QueryKey } from '@tanstack/svelte-query'
import { receiptRoute } from './creation'
import { instanceQuery, supportsCreationReceipt } from './instanceInfo'
import { ownsFilter, sourceWritable } from '../filters/access'
import { projectPages } from './projectPages'
import { boardHeaders, readBoardPage } from './boardDescriptions'
import { completed } from '../board/cards'
import type { Relation } from '../board/types'
import * as api from '@sdk/sdk.gen'
import type {
	JsonPatchOp,
	SavedFilter,
	Project,
	Task,
	Bucket,
	ProjectView,
	ProjectViewBucketsTasksListData,
} from '@sdk/types.gen'
import { Failure, type Session } from './session'

function validateTaskReceipt(
	tasks: Task[] | null | undefined,
	project: number,
	titles: string[],
): asserts tasks is Task[] {
	if (
		!Array.isArray(tasks) ||
		tasks.length !== titles.length ||
		tasks.some(
			(task, index) =>
				!Number.isSafeInteger(task?.id) ||
				task.id! <= 0 ||
				task.project_id !== project ||
				task.title !== titles[index],
		) ||
		new Set(tasks.map((task) => task.id)).size !== titles.length
	)
		throw new TypeError('Unverified task receipt')
}

export const projectIndex = (session: Session, first?: (items: readonly Project[]) => void) => ({
	queryKey: ['projects'],
	queryFn: async ({ signal }: { signal: AbortSignal }) => {
		const list = await projectPages(
			async (page, active) => {
				const { data } = await api.projectsList({
					client: session.client,
					headers: { 'X-Astering-Catalog': 'paged' },
					query: { expand: 'permissions', is_archived: true, page, per_page: 50 },
					signal: active,
				})
				if (
					first &&
					page === 1 &&
					data.items?.length &&
					Number.isSafeInteger(data.total_pages) &&
					data.total_pages! > 1
				) {
					active.throwIfAborted()
					session.check()
					first(data.items)
				}
				return data
			},
			AbortSignal.any([session.signal, signal]),
		)
		session.check()
		return list
	},
})

export function taskQuery(session: Session, id: number | null) {
	return {
		queryKey: ['task', id],
		enabled: !!id,
		refetchOnWindowFocus: 'always' as const,
		queryFn: async ({ signal }: { signal: AbortSignal }) => {
			try {
				const { data } = await api.tasksRead({
					client: session.client,
					path: { task: id! },
					query: { expand: ['buckets', 'comment_count', 'is_unread'] },
					signal,
				})
				signal.throwIfAborted()
				session.check()
				checkTaskScope(session, data)
				return data
			} catch (error) {
				if (!signal.aborted && error instanceof Failure && (error.status === 403 || error.status === 404))
					revokeTaskRead(session, id!)
				throw error
			}
		},
	}
}

// A query cancelled with revert can resolve refetch() with the old cache.
// The in-flight promise still reports cancellation. Follow a replacement
// read (e.g. another tab changed a task) but never turn an old value into a
// new grant. Stop on real errors and let the user retry a busy connection.
export async function confirmedRead<T>(session: Session, queryKey: QueryKey, start: () => Promise<T>) {
	const queries = session.cache.getQueryCache()
	for (let attempt = 0; ; attempt++) {
		session.check()
		const read = start()
		const query = queries.find({ queryKey, exact: true })
		const network = query?.promise
		try {
			const [value] = await Promise.all([read, network])
			session.check()
			if (
				network &&
				query &&
				query === queries.find({ queryKey, exact: true }) &&
				query.state.status === 'success' &&
				!query.state.isInvalidated &&
				query.state.fetchStatus === 'idle'
			)
				return value
		} catch (error) {
			if (!isCancelledError(error) || attempt >= 2) throw error
		}
		if (attempt >= 2) throw new Error('Unconfirmed read')
	}
}

// On reconnect a faster catalog response may unmount the drawer before
// the task GET settles. Keep that one read observed until its own verdict
// so only a confirmed 403/404 can retire this user's local drafts.
export async function recheckOpenTask(session: Session, id: number) {
	session.check()
	const query = taskQuery(session, id)
	const observer = new QueryObserver(session.cache, { ...query, enabled: false })
	const release = observer.subscribe(() => {})
	try {
		await confirmedRead(session, query.queryKey, () =>
			observer.refetch({ cancelRefetch: false, throwOnError: true }),
		)
	} finally {
		release()
	}
}

const size = 25
const boardDefaults: ProjectViewBucketsTasksListData['query'] = {
	sort_by: ['position'],
	order_by: ['asc'],
	expand: ['comment_count', 'is_unread'],
	per_page: size,
}
const keyFor = (p: number, v: number, revision?: string) => ['board', p, v, revision] as const

// A lost response can be reconciled only from the actual, visible destination.
// The end of a partially loaded lane is not the end of the server's ordering.
function atDropPosition(lanes: Bucket[], task: Task, target: number, before?: number) {
	if (!task.id || (before === undefined && target === task.bucket_id)) return false
	const lane = lanes.find((item) => item.id === target)
	const cards = lane?.tasks ?? []
	const index = cards.findIndex((row) => row.id === task.id)
	if (index < 0 || cards.some((row, i) => row.id === task.id && i !== index)) return false
	if (
		target !== task.bucket_id &&
		lanes.find((item) => item.id === task.bucket_id)?.tasks?.some((row) => row.id === task.id)
	)
		return false
	if (before === undefined) return true
	if (before === 0) return cards.length === lane?.count && index === cards.length - 1
	return cards[index + 1]?.id === before
}

function patchBody(before: Partial<Task | Project>, patch: Partial<Task | Project>) {
	const ops = Object.entries(patch).flatMap<JsonPatchOp>(([k, value]) => {
		const path = '/' + k
		const original = Reflect.get(before, k)
		return [
			...(original === undefined ? [] : [{ op: 'test' as const, path, value: original }]),
			{ op: 'replace', path, value },
		]
	})
	if (
		'done' in patch &&
		patch.done &&
		'done_at' in before &&
		before.done_at &&
		(before.repeat_after || before.repeat_mode === 1)
	) {
		ops.unshift({ op: 'test', path: '/done_at', value: before.done_at })
	}
	return { body: ops }
}

export function boardSource(
	session: Session,
	project: Project,
	view: ProjectView,
	filter?: Pick<
		NonNullable<ProjectViewBucketsTasksListData['query']>,
		'q' | 'filter' | 'filter_timezone' | 'filter_include_nulls'
	>,
) {
	const { cache, client } = session
	const path = { project: project.id!, view: view.id! }
	const query = filter ? { ...boardDefaults, ...filter } : boardDefaults
	const key = keyFor(path.project, path.view, view.updated)
	const queryKey = filter ? [...key, filter] : key
	const snapshot = () => cache.getQueryData<Bucket[]>(queryKey)
	const extra = async (
		id: number,
		page: number,
		signal: AbortSignal,
		pages = new Map<number, Bucket[]>(),
	) => {
		if (filter || view.bucket_configuration_mode === 'filter' || path.project < -1) {
			let lanes = pages.get(page)
			if (!lanes) {
				const { data } = await api.projectViewBucketsTasksList({
					client,
					headers: boardHeaders,
					path,
					query: { ...query, page },
					signal,
				})
				session.check()
				lanes = readBoardPage(data)
				pages.set(page, lanes)
			}
			return lanes.find((b) => b.id === id)?.tasks ?? []
		}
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
			const { data } = await api.projectViewBucketsTasksList({
				client,
				headers: boardHeaders,
				path,
				query,
				signal,
			})
			session.check()
			const existing = snapshot()
			const lanes = readBoardPage(data)
			if (!existing) return lanes
			// Keep the user's loaded pages across refetches. Avoid fetching any unopened lane tail.
			const pages = new Map<number, Bucket[]>()
			for (const b of lanes) {
				const loaded = existing.find((l) => l.id === b.id)?.tasks?.length ?? 0
				const count = Math.min(loaded, b.count ?? 0)
				for (let page = 2; (page - 1) * size < count; page++) {
					b.tasks = (b.tasks ?? []).concat(await extra(b.id!, page, signal, pages))
				}
			}
			return lanes
		},
	}
	const invalidate = (key: readonly unknown[]) => cache.invalidateQueries({ queryKey: key })
	async function changed(task?: Task, origin = task?.project_id) {
		session.check()
		await cache.cancelQueries({ queryKey: ['board', path.project] })
		if (task?.id) {
			const key = ['task', task.id]
			await cache.cancelQueries({ queryKey: key })
			session.check()
			cache.setQueryData<Task>(key, (old) => (old ? { ...old, ...task } : undefined))
			void invalidate(key)
		}
		void cache.invalidateQueries({
			predicate: ({ queryKey: [kind, id] }) =>
				(kind === 'board' || kind === 'views') && typeof id === 'number' && id < 0 && id !== path.project,
		})
		void invalidate(['upcoming'])
		void invalidate(['calendar-tasks'])
		void invalidate(['history'])
		if (origin && origin > 0 && origin !== path.project) {
			void invalidate(['views', origin])
			void invalidate(['board', origin])
		}
		void invalidate(['views', path.project])
		await invalidate(['board', path.project])
	}
	async function verifyMove(task: Task, bucket: number, before?: number) {
		const queries = cache.getQueryCache()
		const board = queries.find({ queryKey, exact: true })
		let readBack = false
		const stop = queries.subscribe((event) => {
			// Loading more cards also writes to the cache. Only accept the query's own response.
			if (event.type === 'updated' && event.query === board && event.action.type === 'success')
				readBack = !event.action.manual
		})
		try {
			await changed({ id: task.id }, task.project_id)
			session.check()
			const current = cache.getQueryState<Bucket[]>(queryKey)
			return (
				readBack &&
				queries.find({ queryKey, exact: true }) === board &&
				current?.status === 'success' &&
				current.fetchStatus === 'idle' &&
				!current.isInvalidated &&
				atDropPosition(current.data ?? [], task, bucket, before)
			)
		} finally {
			stop()
		}
	}
	const saved = path.project < -1
	// Never infer column ownership from the signed id alone. Repeat the check at
	// dispatch time; the directory may have changed since a drag or form began.
	async function mutation<T>(request: () => Promise<T>, task?: Task) {
		session.check()
		try {
			if (path.project === -1) {
				const sources = cache.getQueryData<Project[]>(['projects'])
				if (
					session.guest ||
					!task ||
					!sourceWritable(
						sources?.find((p) => p.id === task.project_id),
						task,
					)
				)
					throw new Failure(403)
				return await request()
			}
			if (!saved) return await request()
			const record = cache.getQueryData<SavedFilter>(['saved-filter', path.project])
			const list = cache.getQueryData<Project[]>(['projects'])
			if (
				session.guest ||
				!ownsFilter(path.project, session.user.id!, record) ||
				(task &&
					!sourceWritable(
						list?.find((p) => p.id === task.project_id),
						task,
					))
			)
				throw new Failure(403)
			return await request()
		} catch (error) {
			if (
				!session.signal.aborted &&
				error instanceof Failure &&
				[403, 404, 409, 412].includes(error.status)
			) {
				const accessError = error.status === 403 || error.status === 404
				if (!saved && !accessError) throw error
				// Read back the selected task first. Refreshing the project directory
				// in parallel could unmount the drawer and cancel this permission
				// check before distinguishing a downgrade from loss of read access.
				if (accessError && task?.id) {
					await invalidate(['task', task.id])
					if (session.signal.aborted || cache.getQueryData(['task', task.id]) === null) throw error
				}
				const keys: unknown[][] = [
					['board', path.project],
					['views', path.project],
				]
				if (saved) keys.push(['saved-filter', path.project])
				if (!accessError && task?.id) keys.push(['task', task.id])
				if (accessError && !session.guest) keys.push(['projects'])
				if (task?.project_id && task.project_id !== path.project)
					keys.push(['board', task.project_id], ['views', task.project_id])
				await Promise.all(keys.map(invalidate))
			}
			throw error
		}
	}
	const noCompletion = '0001-01-01T00:00:00Z'
	type ExpectedProgress = { expected_current_amount: number; expected_completed_at: string }
	async function checkIn(task: Task, done: boolean, expected?: ExpectedProgress) {
		const routine = task.routine
		const id = task.id
		const date = routine?.date
		if (!id || !date || !routine?.enabled || routine.paused) throw new Failure(409)
		const body = { date, revision: routine.revision, completed: done, ...expected }
		try {
			const { data } = await mutation(
				() => api.taskRoutineCheckIn({ client, path: { task: id }, body }),
				task,
			)
			await changed(data)
			return data
		} catch (error) {
			if (expected && !session.signal.aborted) {
				void invalidate(['views', path.project])
				void invalidate(['board', path.project])
			}
			throw error
		} finally {
			if (!session.signal.aborted) {
				void invalidate(['routine', id])
				void invalidate(['routine-history', id])
				void invalidate(['task', id])
			}
		}
	}
	const actions = {
		session,
		ontaskreceipts: (fresh: boolean) => supportsCreationReceipt(session, 'task_creation_receipts', fresh),
		async oncheckin(task: Task) {
			const done = !completed(task)
			const current = task.routine
			let expected: ExpectedProgress | undefined
			if (
				current?.period === 'daily' &&
				current.target === 1 &&
				current.current_amount !== undefined &&
				current.completed_at
			) {
				const info = await cache.ensureQueryData(instanceQuery(session))
				if ('routine_check_in_guards' in info && info.routine_check_in_guards === true)
					expected = {
						expected_current_amount: current.current_amount,
						expected_completed_at: current.completed_at,
					}
			}
			const offerUndo =
				done && expected?.expected_current_amount === 0 && expected.expected_completed_at === noCompletion
			const result = await checkIn(task, done, expected)
			const checked = result?.routine
			const at = checked?.completed_at
			if (
				!offerUndo ||
				!checked ||
				!at ||
				at === noCompletion ||
				checked.current_amount !== 1 ||
				checked.date !== current?.date ||
				checked.revision !== current?.revision
			)
				return {}
			return {
				undo: () =>
					checkIn({ ...task, routine: checked }, false, {
						expected_current_amount: 1,
						expected_completed_at: at,
					}),
			}
		},
		async findrelated(term: string, signal: AbortSignal) {
			const ticket = /^([A-Za-z0-9_]+)-(\d+)$/.exec(term)
			try {
				if (ticket) {
					const { data } = await api.tasksReadByIndex({
						client,
						signal,
						path: { project: ticket[1], index: Number(ticket[2]) },
					})
					session.check()
					return [data]
				}
				const direct = /^#(\d+)$/.exec(term)
				const { data } = await api.tasksList({
					client,
					signal,
					query: {
						per_page: 12,
						sort_by: ['updated'],
						order_by: ['desc'],
						...(direct ? { filter: 'id = ' + direct[1] } : { q: term }),
					},
				})
				session.check()
				return data.items ?? []
			} catch (error) {
				if (error instanceof Failure && [403, 404].includes(error.status)) return []
				throw error
			}
		},
		async relate(from: Task, to: Task, kind: Relation, remove: boolean) {
			if (remove)
				await api.tasksRelationsDelete({
					client,
					path: { task: from.id!, otherTask: to.id!, relationKind: kind },
				})
			else
				await api.tasksRelationsCreate({
					client,
					path: { task: from.id! },
					body: { relation_kind: kind, other_task_id: to.id! },
				})
			session.check()
			const keys: unknown[][] = [['task', from.id], ['task', to.id], ['upcoming'], ['calendar-tasks']]
			for (const pid of new Set([from.project_id, to.project_id]))
				if (pid) keys.push(['board', pid], ['views', pid])
			await Promise.all(keys.map(invalidate))
		},
		async oncreate(bucket_id: number, title: string, receiptKey?: string) {
			if (path.project <= 0) throw new Failure(403)
			const { data } = await mutation(() =>
				api.tasksCreate({
					client,
					path: { project: path.project },
					body: { bucket_id, title },
					...(receiptKey ? receiptRoute('/projects/{project}/tasks', receiptKey) : {}),
				}),
			)
			validateTaskReceipt([data], path.project, [title])
			await changed(data)
			return data
		},
		async oncreatebatch(bucket_id: number, titles: string[], receiptKey?: string) {
			if (path.project <= 0) throw new Failure(403)
			const { data } = await mutation(() =>
				api.tasksBulkCreate({
					client,
					path: { project: path.project },
					body: { tasks: titles.map((title) => ({ bucket_id, title })) },
					...(receiptKey ? receiptRoute('/projects/{project}/tasks/bulk', receiptKey) : {}),
				}),
			)
			validateTaskReceipt(data.tasks, path.project, titles)
			await changed()
			return data.tasks
		},
		async onupdate(task: Task, changes: Partial<Task>) {
			const { data } = await mutation(
				() =>
					api.patchTasksRead({
						client,
						path: { task: task.id! },
						...patchBody(task, changes),
					}),
				task,
			)
			await changed(data)
			return data
		},
		async onmove(task: Task, bucket: number, before_task_id?: number) {
			const body = {
				task_id: task.id,
				from_bucket_id: task.bucket_id,
				expected_done_at: task.repeat_after || task.repeat_mode === 1 ? task.done_at : undefined,
				before_task_id,
			}
			const reply = await mutation(
				() => api.taskBucketUpdate({ client, path: { ...path, bucket }, body }),
				task,
			).catch(async (error: unknown) => {
				if (!(error instanceof TypeError) || session.signal.aborted) throw error
				// Never replay a move. A completion lane may have advanced a recurring task.
				if (await verifyMove(task, bucket, before_task_id)) return null
				throw error
			})
			if (reply === null) return 'located' as const
			await changed(reply.data.task, task.project_id)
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
			const { data } = await mutation(() => api.bucketsCreate({ client, path, body: { title } }))
			await changed()
			return data
		},
		async onfindbuckets(title: string) {
			const ids = new Set<number>()
			let pages = 1
			try {
				for (let page = 1; page <= pages; page++) {
					const { data } = await api.bucketsList({
						client,
						path,
						query: { page },
						signal: session.signal,
					})
					session.check()
					const items = data.items ?? (data.total === 0 ? [] : undefined)
					if (!Array.isArray(items)) throw new TypeError('Missing column directory')
					const last = data.total_pages ?? 1
					if (!Number.isSafeInteger(last) || last < 0 || (page > 1 && last !== pages))
						throw new TypeError('Column directory changed while reading')
					pages = last
					for (const item of items) {
						if (item.title === title && Number.isSafeInteger(item.id) && item.id) ids.add(item.id)
					}
				}
			} catch (error) {
				if (error instanceof Failure && [403, 404].includes(error.status) && !session.signal.aborted)
					void Promise.all([invalidate(['projects']), invalidate(['board', path.project])])
				throw error
			}
			return [...ids]
		},
		onrefreshbuckets: () =>
			cache.invalidateQueries({ queryKey: ['board', path.project] }, { throwOnError: true }),
		async ondeletebucket(bucket: number) {
			await mutation(() => api.bucketsDelete({ client, path: { ...path, bucket } }))
			await Promise.all([invalidate(['projects']), changed()])
		},
		async onupdatebucket(b: Bucket, changes: Partial<Bucket>) {
			const { data } = await mutation(() =>
				api.bucketsUpdate({
					client,
					path: { ...path, bucket: b.id! },
					// .81 replaces omitted fields with zero. Preserve the lane position
					// on rename and send only writable properties, never embedded tasks.
					body: {
						title: changes.title ?? b.title,
						limit: changes.limit ?? b.limit,
						position: changes.position ?? b.position,
					},
				}),
			)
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
			const { data } = await api.taskAttachmentsPreview({
				query: { size: 'xl' },
				client,
				path: { task: task.id!, attachment: task.cover_image_attachment_id! },
				signal,
				parseAs: 'blob',
			})
			if (!(data instanceof Blob)) throw new Failure(404)
			return data
		},
	}
	return {
		getBoard,
		actions: session.guest
			? {
					...actions,
					identityType: 2,
					oncheckin:
						(project.max_permission ?? 0) >= 1 && !project.is_archived ? actions.oncheckin : undefined,
					onfavorite: undefined,
					relate: undefined,
					findrelated: undefined,
				}
			: saved
				? { ...actions, onfavorite: undefined }
				: actions,
	}
}

export async function saveProject(
	session: Session,
	input: {
		title: string
		identifier: string
		description?: string
		hex_color: string
		is_favorite: boolean
		parent_project_id?: number
	},
	current?: Project,
) {
	const { client, cache } = session
	const changes = Object.fromEntries(
		Object.entries(input).filter(([key, value]) => current?.[key as keyof Project] !== value),
	)
	if (current && !Object.keys(changes).length) return current
	const { data } = current
		? await api.patchProjectsRead({ client, path: { id: current.id! }, ...patchBody(current, changes) })
		: await api.projectsCreate({ client, body: input })
	session.check()
	await cache.cancelQueries({ queryKey: ['projects'] })
	session.check()
	if (current && 'parent_project_id' in changes) {
		purgeProjectData(session)
	}
	if (current) {
		cache.setQueryData<Project[]>(['projects'], (old) =>
			old?.map((p) => (p.id === current.id ? { ...p, ...data } : p)),
		)
		void cache.invalidateQueries({ queryKey: ['board', current.id] })
	}
	await cache.invalidateQueries({ queryKey: ['projects'] })
	void cache.invalidateQueries({ queryKey: ['history'] })
	void cache.invalidateQueries({ queryKey: ['calendar-tasks'] })
	return data
}

export async function completeProject(session: Session, project: Project, completed: boolean) {
	await api.projectCompletion({ client: session.client, path: { project: project.id! }, body: { completed } })
	session.check()
	await Promise.all(
		['projects', 'history'].map((name) => session.cache.invalidateQueries({ queryKey: [name] })),
	)
}

function purgeProjectData(session: Session) {
	const affected = new Set([
		'board',
		'task',
		'views',
		'upcoming',
		'calendar-tasks',
		'history',
		'announcement',
		'labels',
		'comments',
	])
	session.cache.removeQueries({ predicate: (q) => affected.has(String(q.queryKey[0])) })
}
export async function archiveProject(session: Session, project: Project) {
	await api.patchProjectsRead({
		client: session.client,
		path: { id: project.id! },
		...patchBody(project, { is_archived: !project.is_archived }),
	})
	session.check()
	purgeProjectData(session)
	await session.cache.invalidateQueries({ queryKey: ['projects'] })
}

// Find the entire branch in one pass so a project cannot be selected as its own ancestor.
export function subtree(projects: Project[], root: number) {
	const children = new Map<number, number[]>()
	for (const p of projects)
		if (p.id && p.parent_project_id) {
			const ids = children.get(p.parent_project_id) ?? []
			ids.push(p.id)
			children.set(p.parent_project_id, ids)
		}
	const ids = new Set([root])
	for (const id of ids) for (const child of children.get(id) ?? []) ids.add(child)
	return ids
}
