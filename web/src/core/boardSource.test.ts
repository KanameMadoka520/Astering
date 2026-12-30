import { beforeEach, expect, it, vi } from 'vitest'
import { QueryClient, QueryObserver } from '@tanstack/svelte-query'
import type { Bucket } from '@sdk/types.gen'
import { Failure, type Session } from './session'
import { boardSource, confirmedRead, recheckOpenTask, taskQuery } from './projects'
import { revokeTaskDrafts } from '../tasks/drafts'

const handlers = vi.hoisted(() => ({
	bucketsUpdate: vi.fn(),
	taskRoutineCheckIn: vi.fn(),
	taskBucketUpdate: vi.fn(),
	projectViewBucketsTasksList: vi.fn(),
	tasksRead: vi.fn(),
}))
vi.mock('@sdk/sdk.gen', () => handlers)
vi.mock('./session', () => ({ Failure: class Failure extends Error {} }))
vi.mock('../tasks/drafts', () => ({ revokeTaskDrafts: vi.fn() }))

beforeEach(() => {
	vi.resetAllMocks()
	handlers.bucketsUpdate.mockResolvedValue({ data: { id: 8 } })
	handlers.taskRoutineCheckIn.mockResolvedValue({ data: { id: 14, project_id: 7 } })
})

const moving = { id: 14, project_id: 7, bucket_id: 8 }
const target = { id: 9, tasks: [{ id: 14 }, { id: 15 }], count: 2 }

it('restores each filtered page before selecting a lane, including a parent outside that lane', async () => {
	const cache = new QueryClient()
	const session = { cache, check: vi.fn(), client: {} } as unknown as Session
	const { getBoard } = boardSource(session, { id: 7 }, { id: 17, bucket_configuration_mode: 'filter' })
	cache.setQueryData(getBoard.queryKey, [{ id: 8, count: 26, tasks: Array.from({ length: 26 }) }])
	for (const [id, description] of [
		[11, 'First'],
		[12, 'Next'],
	] as const) {
		const ref = { id, project_id: 7 }
		handlers.projectViewBucketsTasksList.mockResolvedValueOnce({
			data: {
				shared_relation_descriptions: true,
				items: [
					{ id: 8, count: 26, tasks: [{ id: id + 2, related_tasks: { parenttask: [ref] } }] },
					{ id: 9, tasks: [{ ...ref, description }] },
				],
			},
		})
	}
	const result = await getBoard.queryFn({ signal: new AbortController().signal })
	const requests = handlers.projectViewBucketsTasksList.mock.calls.map(([args]) => args)
	expect(requests.map((request) => request.query.page ?? 1)).toEqual([1, 2])
	for (const request of requests)
		expect(request.headers).toEqual({ 'X-Astering-Board': 'shared-descriptions-v1' })
	expect(result[0].tasks?.map((row) => row.related_tasks?.parenttask?.[0]?.description)).toEqual([
		'First',
		'Next',
	])
	cache.clear()
})

it.each([true, false])(
	'waits for the replacement network verdict after another tab cancels an open task (mounted %s)',
	async (mounted) => {
		const cache = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } })
		const session = {
			cache,
			signal: new AbortController().signal,
			check: vi.fn(),
			client: {},
			user: { id: 77 },
			workspaceChanged: vi.fn(),
		} as unknown as Session
		const query = taskQuery(session, moving.id)
		cache.setQueryData(query.queryKey, moving)
		const verdicts: ((cause: Error) => void)[] = []
		handlers.tasksRead.mockImplementation(() => new Promise<never>((_, reject) => verdicts.push(reject)))
		const stop = new QueryObserver(cache, query).subscribe(() => {})
		const check = recheckOpenTask(session, moving.id)
		if (!mounted) stop()
		const settled = vi.fn()
		void check.then(settled, settled)
		const filters = { queryKey: query.queryKey, exact: true }
		await cache.cancelQueries(filters)
		const refreshed = cache.invalidateQueries({ ...filters, refetchType: 'active' })
		await vi.waitFor(() => {
			expect(verdicts.length).toBeGreaterThan(1)
			expect(handlers.tasksRead.mock.calls.at(-1)![0].signal.aborted).toBe(false)
		})
		expect(handlers.tasksRead.mock.calls[0][0].signal.aborted).toBe(true)
		expect(settled).not.toHaveBeenCalled()
		expect(cache.getQueryData(query.queryKey)).toEqual(moving)
		const error = Object.assign(new Failure(403), { status: 403 })
		verdicts.at(-1)!(error)
		await expect(check).rejects.toBe(error)
		await refreshed
		expect(revokeTaskDrafts).toHaveBeenCalledTimes(1)
		expect(cache.getQueryData(query.queryKey)).toBeNull()
		if (mounted) stop()
		expect(cache.getQueryCache().find(filters)?.getObserversCount()).toBe(0)
		cache.clear()
	},
)

it('does not confirm a stale catalog when repeated cancellation prevents every read', async () => {
	const cache = new QueryClient()
	const session = { cache, check: vi.fn() } as unknown as Session
	const key = ['projects']
	cache.setQueryData(key, [{ id: 7 }])
	const start = vi.fn(() => {
		const result = cache.fetchQuery({
			queryKey: key,
			staleTime: 0,
			queryFn: async () => new Promise<never>(() => {}),
		})
		void cache.cancelQueries({ queryKey: key })
		return result
	})
	await expect(confirmedRead(session, key, start)).rejects.toBeDefined()
	expect(start).toHaveBeenCalledTimes(3)
	cache.clear()
})

it.each([
	{ status: 403, stopped: false, revoke: true },
	{ status: 404, stopped: false, revoke: true },
	{ status: 503, stopped: false, revoke: false },
	{ status: 403, stopped: true, revoke: false },
])(
	'finishes one shared read across drawer teardown and respects session scope %#',
	async ({ status, stopped, revoke }) => {
		const cache = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } })
		const controller = new AbortController()
		const session = {
			cache,
			signal: controller.signal,
			check: () => controller.signal.throwIfAborted(),
			client: {},
			user: { id: 77 },
			workspaceChanged: vi.fn(),
		} as unknown as Session
		const query = taskQuery(session, moving.id)
		cache.setQueryData(query.queryKey, moving)
		let rejectRequest!: (error: Error) => void
		handlers.tasksRead.mockReturnValue(
			new Promise<never>((_, reject) => {
				rejectRequest = reject
			}),
		)
		const stop = new QueryObserver(cache, query).subscribe(() => {})
		const first = recheckOpenTask(session, moving.id)
		const second = recheckOpenTask(session, moving.id)
		stop()
		expect(handlers.tasksRead).toHaveBeenCalledTimes(1)
		expect(handlers.tasksRead.mock.calls[0][0].signal.aborted).toBe(false)
		if (stopped) controller.abort()
		const error = Object.assign(new Failure(status), { status })
		rejectRequest(error)
		await expect(first).rejects.toBe(error)
		await expect(second).rejects.toBe(error)
		expect(cache.getQueryCache().find({ queryKey: query.queryKey })?.getObserversCount()).toBe(0)
		expect(cache.getQueryData(query.queryKey)).toEqual(revoke ? null : moving)
		expect(revokeTaskDrafts).toHaveBeenCalledTimes(revoke ? 1 : 0)
		if (revoke) expect(revokeTaskDrafts).toHaveBeenCalledWith(77, moving.id)
		cache.clear()
	},
)

function moveScenario(active = true) {
	const cache = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } })
	const controller = new AbortController()
	const session = {
		cache,
		client: {},
		signal: controller.signal,
		check: () => controller.signal.throwIfAborted(),
	} as unknown as Session
	const { actions, getBoard } = boardSource(session, { id: 7 }, { id: 17 })
	cache.setQueryData(getBoard.queryKey, [target])
	const stop = active ? new QueryObserver(cache, getBoard).subscribe(() => {}) : () => {}
	const failure = new TypeError('no receipt')
	handlers.taskBucketUpdate.mockRejectedValue(failure)
	return { actions, stop, failure, controller, cache, getBoard }
}

it.each([
	{ before: 15, after: target, start: 8 },
	{ before: undefined, after: target, start: 8 },
	{ before: 15, after: target, start: 9 },
	{ before: 0, after: { id: 9, tasks: [{ id: 14 }], count: 1 }, start: 8 },
])(
	'uses one write and a current board read to verify the destination %#',
	async ({ before, after, start }) => {
		const { actions, stop } = moveScenario()
		handlers.projectViewBucketsTasksList.mockResolvedValue({ data: { items: [after] } })
		await expect(actions.onmove({ ...moving, bucket_id: start }, 9, before)).resolves.toBe('located')
		expect(handlers.taskBucketUpdate).toHaveBeenCalledTimes(1)
		expect(handlers.projectViewBucketsTasksList).toHaveBeenCalledTimes(1)
		stop()
	},
)

const unresolved: Array<[string, number | undefined, Bucket[], number?]> = [
	['partial destination', 0, [{ id: 9, tasks: [{ id: 14 }], count: 2 }]],
	['card still in the source', 15, [{ id: 8, tasks: [moving] }, target]],
	['missing destination', 15, []],
	['anchor no longer next', 15, [{ id: 9, tasks: [{ id: 15 }, { id: 14 }] }]],
	['duplicate card', undefined, [{ id: 9, tasks: [moving, moving] }]],
	['same lane without ordering', undefined, [target], 9],
]

it.each(unresolved)('keeps lost receipts uncertain for %s', async (_, before, items, start = 8) => {
	const { actions, stop, failure } = moveScenario()
	handlers.projectViewBucketsTasksList.mockResolvedValue({ data: { items } })
	await expect(actions.onmove({ ...moving, bucket_id: start }, 9, before)).rejects.toBe(failure)
	expect(handlers.taskBucketUpdate).toHaveBeenCalledTimes(1)
	stop()
})

it('does not trust a concurrent local page append as a server read', async () => {
	const { actions, stop, failure, cache, getBoard } = moveScenario(false)
	const invalidate = cache.invalidateQueries.bind(cache)
	vi.spyOn(cache, 'invalidateQueries').mockImplementation(async (filter, options) => {
		await invalidate(filter, options)
		if (filter?.queryKey?.[0] === 'board') cache.setQueryData(getBoard.queryKey, [target])
	})
	await expect(actions.onmove(moving, 9, 15)).rejects.toBe(failure)
	expect(handlers.projectViewBucketsTasksList).not.toHaveBeenCalled()
	expect(handlers.taskBucketUpdate).toHaveBeenCalledTimes(1)
	stop()
})

it.each(['inactive', 'lost read', 'sign out', 'conflict'])(
	'never confirms a cached position after %s',
	async (scenario) => {
		const { actions, stop, controller, failure } = moveScenario(scenario !== 'inactive')
		const reason = scenario === 'conflict' ? new Error('conflict') : failure
		handlers.taskBucketUpdate.mockImplementation(async () => {
			if (scenario === 'sign out') controller.abort()
			throw reason
		})
		handlers.projectViewBucketsTasksList.mockRejectedValue(new TypeError('read unavailable'))
		await expect(actions.onmove(moving, 9, 15)).rejects.toBe(reason)
		expect(handlers.taskBucketUpdate).toHaveBeenCalledTimes(1)
		expect(handlers.projectViewBucketsTasksList).toHaveBeenCalledTimes(scenario === 'lost read' ? 1 : 0)
		stop()
	},
)

function actions(guest?: number, permission = 1, archived = false) {
	const session = {
		cache: new QueryClient(),
		client: {},
		signal: new AbortController().signal,
		check: vi.fn(),
		guest,
	} as unknown as Session
	return boardSource(session, { id: 7, max_permission: permission, is_archived: archived }, { id: 17 })
		.actions
}

it('keeps the existing lane position on rename even when the server replaces the row', async () => {
	const original = { id: 8, position: 13.25, limit: 50, title: '旧标题', tasks: [{ id: 14 }] }
	await actions().onupdatebucket(original, { title: '修订', limit: 0 })
	expect(handlers.bucketsUpdate.mock.calls[0][0]).toEqual({
		client: {},
		path: { project: 7, view: 17, bucket: 8 },
		body: { title: '修订', position: 13.25, limit: 0 },
	})
	await actions().onupdatebucket(original, { position: 0, tasks: [] })
	expect(handlers.bucketsUpdate.mock.calls[1][0].body).toEqual({ title: '旧标题', limit: 50, position: 0 })
})

it('allows check-ins on writable shared boards only and never grants account actions', async () => {
	expect(actions(12, 0).oncheckin).toBeUndefined()
	expect(actions(12, 2, true).oncheckin).toBeUndefined()
	const write = actions(12)
	expect(write.onfavorite).toBeUndefined()
	expect(write.relate).toBeUndefined()
	await write.oncheckin!({
		id: 14,
		project_id: 7,
		routine: { enabled: true, date: '2026-12-28', revision: 3 },
	})
	expect(handlers.taskRoutineCheckIn.mock.calls[0][0]).toEqual({
		client: {},
		path: { task: 14 },
		body: { date: '2026-12-28', completed: true, revision: 3 },
	})
})
