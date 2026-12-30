import { QueryObserver } from '@tanstack/svelte-query'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { NoteActivity, NoteActivityPage, NoteCollaboration } from '@sdk/types.gen'
import type { Session } from '../core/session'

const origin = 'https://notes.fixture.invalid'
const id = 12
const owner = { id: 8, username: 'owner', name: 'Owner' }
const reader = { id: 9, username: 'reader', name: 'Reader' }
const joined = '2030-06-02T10:00:00Z'
const sessions = new Set<Session>()
const observers: (() => void)[] = []

beforeEach(() => vi.stubGlobal('location', { origin }))
afterEach(() => {
	for (const unsubscribe of observers.splice(0)) unsubscribe()
	for (const session of sessions) session.close()
	sessions.clear()
	vi.unstubAllGlobals()
})

function members(version: number, role: 'owner' | 'viewer' = 'owner'): NoteCollaboration {
	return {
		version,
		role,
		members: [
			{ role: 'owner', user: owner, joined_at: joined },
			...(version > 1 ? ([{ role: 'viewer', user: reader, joined_at: joined }] as const) : []),
		],
	}
}
function change(id: number, fields: Partial<NoteActivity> = {}): NoteActivity {
	return {
		id,
		author: owner,
		revision: 1,
		created: joined,
		kind: 'edit',
		added: 2,
		removed: 0,
		after: '新段',
		...fields,
	}
}
const list = (items: NoteActivity[], next_cursor?: number): NoteActivityPage => ({
	items,
	next_cursor,
	has_more: next_cursor !== undefined,
})

function deferred<T>() {
	let resolve!: (value: T) => void
	const promise = new Promise<T>((settle) => (resolve = settle))
	return { promise, resolve }
}

async function fixture(user = owner) {
	const { Session } = await import('../core/session')
	const panel = await import('./collabPanel')
	const token = `fixture.${btoa(JSON.stringify({ id: user.id, sid: 'panel' }))}.fixture`
	const session = new Session(token, vi.fn())
	session.user = user
	sessions.add(session)
	const scope = panel.collaborationScope(session, id)
	const membersQuery = new QueryObserver(session.cache, panel.collaborationQuery(scope))
	function watch() {
		observers.push(membersQuery.subscribe(() => undefined))
		return membersQuery
	}
	const path = '/api/v2/notes/' + id
	return { panel, session, scope, watch, path }
}

describe('note collaboration query lifecycle', () => {
	it('keeps the authoritative write ahead of older member reads and adopts later versions', async () => {
		const { panel, scope, watch, path } = await fixture()
		const beforeWrite = deferred<Response>()
		const fetch = vi.fn<(request: Request, init: RequestInit) => Promise<Response>>()
		fetch.mockResolvedValueOnce(Response.json(members(1)))
		fetch.mockReturnValueOnce(beforeWrite.promise)
		fetch.mockImplementationOnce(async (request) => {
			expect(request.method).toBe('PUT')
			expect(new URL(request.url).pathname).toBe(path + '/members')
			expect(await request.json()).toEqual({ username: 'reader', role: 'viewer', expected_version: 1 })
			return Response.json(members(2))
		})
		fetch.mockResolvedValueOnce(Response.json(members(1)))
		vi.stubGlobal('fetch', fetch)
		const observer = watch()
		await vi.waitFor(() => expect(observer.getCurrentResult().data?.version).toBe(1))
		const olderRead = observer.refetch()
		await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(2))
		await panel.updateMember(scope, { username: 'reader', role: 'viewer' }, 1)
		beforeWrite.resolve(Response.json(members(1)))
		await olderRead
		await vi.waitFor(() => expect(observer.getCurrentResult().isFetching).toBe(false))
		expect(observer.getCurrentResult().data).toEqual(members(2))
		expect(fetch.mock.calls[1][1].signal?.aborted).toBe(true)
		fetch.mockResolvedValueOnce(Response.json(members(3)))
		await observer.refetch()
		expect(observer.getCurrentResult().data).toEqual(members(3))
	})

	it('revalidates a conflict without replaying the submitted role', async () => {
		const { panel, scope, watch, path } = await fixture()
		const fetch = vi.fn<(request: Request) => Promise<Response>>()
		fetch.mockResolvedValueOnce(Response.json(members(2)))
		fetch.mockImplementationOnce(async (request) => {
			expect(new URL(request.url).pathname).toBe(path + '/members')
			expect(await request.json()).toEqual({
				username: '',
				user_id: reader.id,
				role: 'editor',
				expected_version: 2,
			})
			return Response.json({ detail: 'note_members_changed' }, { status: 409 })
		})
		fetch.mockResolvedValueOnce(Response.json(members(3)))
		vi.stubGlobal('fetch', fetch)
		const observer = watch()
		await vi.waitFor(() => expect(observer.getCurrentResult().data?.version).toBe(2))
		await expect(
			panel.updateMember(scope, { username: '', user_id: reader.id, role: 'editor' }, 2),
		).rejects.toMatchObject({ status: 409 })
		expect(fetch.mock.calls.map(([request]) => request.method)).toEqual(['GET', 'PUT', 'GET'])
		expect(observer.getCurrentResult().data).toEqual(members(3))
	})

	it('clears members and earlier history on a denied history read and fences an overlapping roster read', async () => {
		const { panel, scope, session, watch, path } = await fixture(reader)
		const old = deferred<Response>()
		const fetch = vi.fn<(request: Request, init: RequestInit) => Promise<Response>>()
		fetch.mockResolvedValueOnce(Response.json(members(3, 'viewer')))
		fetch.mockResolvedValueOnce(Response.json(list([change(6)], 6)))
		fetch.mockReturnValueOnce(old.promise)
		fetch.mockResolvedValueOnce(Response.json({ detail: 'missing' }, { status: 404 }))
		vi.stubGlobal('fetch', fetch)
		const observer = watch()
		await vi.waitFor(() => expect(observer.getCurrentResult().data?.role).toBe('viewer'))
		const first = panel.activityQuery(scope)
		const history = new QueryObserver(session.cache, first)
		observers.push(history.subscribe(() => undefined))
		await vi.waitFor(() => expect(history.getCurrentResult().data?.items[0].id).toBe(6))
		const stale = observer.refetch()
		await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(3))
		const older = panel.activityQuery(scope, 6)
		await expect(session.cache.fetchQuery(older)).resolves.toBeNull()
		const url = new URL(fetch.mock.calls[3][0].url)
		expect(url.pathname).toBe(path + '/activity')
		expect(url.searchParams.get('before')).toBe('6')
		expect(url.searchParams.get('per_page')).toBe('25')
		expect(observer.getCurrentResult().data).toBeNull()
		expect(history.getCurrentResult().data).toBeNull()
		old.resolve(Response.json(members(3, 'viewer')))
		await stale
		expect(fetch.mock.calls[2][1].signal?.aborted).toBe(true)
		expect(observer.getCurrentResult().data).toBeNull()
		expect(history.getCurrentResult().data).toBeNull()
	})

	it('retires current access when a leave request returns 204', async () => {
		const { panel, scope, watch, path } = await fixture(reader)
		const fetch = vi.fn<(request: Request) => Promise<Response>>()
		fetch.mockResolvedValueOnce(Response.json(members(2, 'viewer')))
		fetch.mockImplementationOnce(async (request) => {
			expect(request.method).toBe('POST')
			expect(new URL(request.url).pathname).toBe(path + '/leave')
			expect(await request.json()).toEqual({ expected_version: 2 })
			return new Response(null, { status: 204 })
		})
		vi.stubGlobal('fetch', fetch)
		const observer = watch()
		await vi.waitFor(() => expect(observer.getCurrentResult().data?.version).toBe(2))
		await panel.leaveCollaboration(scope, 2)
		expect(observer.getCurrentResult().data).toBeNull()
		expect(scope.revoked).toBe(true)
	})

	it('stops a write waiting in the generated client when the panel changes', async () => {
		const { panel, scope, session } = await fixture()
		const hold = deferred<void>()
		const entered = deferred<void>()
		const fetch = vi.fn()
		vi.stubGlobal('fetch', fetch)
		session.client.interceptors.request.use(async (request) => {
			entered.resolve()
			await hold.promise
			return request
		})
		const pending = panel.updateMember(scope, { username: 'reader', role: 'viewer' }, 1)
		await entered.promise
		scope.close()
		hold.resolve()
		await expect(pending).rejects.toMatchObject({ name: 'AbortError' })
		expect(fetch).not.toHaveBeenCalled()
	})

	it('rejects a cursor that would duplicate entries on the next page', async () => {
		const { panel, scope, session } = await fixture()
		const fetch = vi.fn().mockResolvedValueOnce(Response.json(list([change(5), change(4)], 5)))
		vi.stubGlobal('fetch', fetch)
		await expect(session.cache.fetchQuery(panel.activityQuery(scope, 6))).rejects.toThrow(
			'Invalid activity cursor',
		)
	})
})

it('groups only consecutive changes to the same content source by the same person within five minutes', async () => {
	const { groupActivity } = await import('./collabPanel')
	const events = [
		change(10, { created: '2030-06-02T11:10:00Z' }),
		change(9, { created: '2030-06-02T11:06:00Z' }),
		change(8, { created: '2030-06-02T11:02:00Z' }),
		change(7, { created: '2030-06-02T11:01:00Z', author: reader }),
		change(6, { created: '2030-06-02T11:00:00Z', kind: 'import' }),
		change(5, { created: '2030-06-02T10:59:00Z', kind: 'voice' }),
		change(4, { created: '2030-06-02T10:58:00Z', kind: 'voice' }),
		change(3, { created: '2030-06-02T10:57:00Z', kind: 'grant' }),
		change(2, { created: '2030-06-02T10:57:00Z', kind: 'grant' }),
	]
	expect(groupActivity(events).map((group) => group.map((event) => event.id))).toEqual([
		[10, 9],
		[8],
		[7],
		[6],
		[5, 4],
		[3],
		[2],
	])
})
