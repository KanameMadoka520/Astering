import * as sdk from '@sdk/sdk.gen'
import type { TimeEntryWritable } from '@sdk/types.gen'
import { Failure, type Session } from '../core/session'
import { canTrack } from './gate'
import { expression, normalize, sameEntry, type Filters, type Entry } from './model'
import { zoneFor } from '../history/dates'

const fresh = { gcTime: 0, staleTime: 0, retry: false }
const key = ['time-entries']
function check(s: Session) {
	s.check()
	const info = s.cache.getQueryData<{ enabled_pro_features?: string[] | null }>(['settings', 'capabilities'])
	if (!s.user.id || !canTrack(!!s.guest, info?.enabled_pro_features)) throw new Failure(404)
}
async function resolve(s: Session, user: string, signal: AbortSignal) {
	if (!user) return 0
	if (user === s.user.username) return s.user.id!
	const rows = await people(s, user).queryFn({ signal })
	const match = rows.find((p) => p.username === user)
	if (!match?.id) throw new Failure(422)
	return match.id
}
export function people(s: Session, q: string) {
	return {
		...fresh,
		queryKey: ['time-people', q],
		queryFn: async ({ signal }: { signal: AbortSignal }) => {
			check(s)
			const { data } = await sdk.usersSearch({ client: s.client, signal, query: { q } })
			check(s)
			return (data.items ?? [])
				.filter((u) => u.id && u.username)
				.map((u) => ({ id: u.id!, name: u.name, username: u.username! }))
		},
	}
}
export function tasks(s: Session, q: string, ids: number[] = []) {
	return {
		...fresh,
		queryKey: ['time-tasks', q, ids],
		queryFn: async ({ signal }: { signal: AbortSignal }) => {
			check(s)
			const { data } = await sdk.tasksList({
				client: s.client,
				signal,
				query: ids.length ? { filter: 'id in ' + ids.join(','), per_page: ids.length } : { q, per_page: 20 },
			})
			check(s)
			return (data.items ?? [])
				.filter((t) => t.id && (!ids.length || ids.includes(t.id)))
				.map((t) => ({ id: t.id!, name: t.title || '#' + t.id, project: t.project_id }))
		},
	}
}
export function entries(s: Session, f: Filters) {
	const zone = zoneFor(s.user.settings?.timezone)
	return {
		...fresh,
		queryKey: [...key, 'list', f, zone],
		queryFn: async ({ signal }: { signal: AbortSignal }) => {
			check(s)
			const filter = expression(f, await resolve(s, f.user, signal))
			if (filter === undefined) throw new Failure(422)
			const { data } = await sdk.timeEntriesList({
				client: s.client,
				signal,
				query: { filter, filter_timezone: zone, q: f.q, page: f.page, per_page: 30 },
			})
			check(s)
			const items = (data.items ?? []).map(normalize).filter((row) => !!row)
			return {
				items,
				total: data.total ?? items.length,
				pages: data.total_pages ?? 1,
				skipped: (data.items?.length ?? 0) - items.length,
			}
		},
	}
}
export function timer(s: Session) {
	return {
		...fresh,
		queryKey: [...key, 'timer'],
		staleTime: 15000,
		refetchInterval: 60000,
		queryFn: async ({ signal }: { signal: AbortSignal }) => {
			check(s)
			const { data } = await sdk.timeEntriesList({
				client: s.client,
				signal,
				query: { filter: 'user_id = ' + s.user.id + ' && end_time = null', per_page: 1 },
			})
			check(s)
			if (!data.items?.length) return null
			const row = normalize(data.items[0])
			if (!row || row.user_id !== s.user.id || row.end_time) throw new Failure(409)
			return row
		},
	}
}
export async function freshEntry(s: Session, row: Entry) {
	check(s)
	if (row.user_id !== s.user.id) throw new Failure(403)
	const { data, response } = await sdk.timeEntriesRead({ client: s.client, path: { id: row.id } })
	check(s)
	if (!sameEntry(row, normalize(data))) throw new Failure(412)
	const version = response.headers.get('etag')
	return version ? { 'If-Match': version } : {}
}
export async function refresh(s: Session, targets: number[] = []) {
	if (s.signal.aborted) return
	await s.cache.invalidateQueries({ queryKey: key })
	for (const id of new Set(targets)) if (id) void s.cache.invalidateQueries({ queryKey: ['task', id] })
}
export async function save(s: Session, entry?: Entry, body?: TimeEntryWritable, active?: Entry | null) {
	check(s)
	const client = s.client
	if (entry) {
		const headers = await freshEntry(s, entry)
		const path = { id: entry.id }
		if (body) await sdk.timeEntriesUpdate({ client, path, headers, body })
		else await sdk.timeEntriesDelete({ client, path, headers })
	} else if (body) {
		if (!body.end_time) {
			const current = await timer(s).queryFn({ signal: s.signal })
			if (active ? !sameEntry(active, current ?? undefined) : !!current) throw new Failure(412)
		}
		await sdk.timeEntriesCreate({ client, body })
	} else throw new Failure(422)
	check(s)
}
export async function stop(s: Session, entry: Entry) {
	check(s)
	const current = await timer(s).queryFn({ signal: s.signal })
	if (!sameEntry(entry, current ?? undefined)) throw new Failure(412)
	await sdk.timeEntriesTimerStop({ client: s.client })
	check(s)
}
