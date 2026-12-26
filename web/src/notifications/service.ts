import * as sdk from '@sdk/sdk.gen'
import { Failure, type Session } from '../core/session'
import { entries, positive, unreadCount, type Kind } from './model'

function ensure(s: Session) {
	s.check()
	if (s.guest) throw new Failure(403)
}

const perPage = 20
export function inbox(s: Session, page: number) {
	return {
		queryKey: ['notifications', page],
		staleTime: 12000,
		retry: false,
		enabled: !s.guest,
		queryFn: async ({ signal }: { signal: AbortSignal }) => {
			ensure(s)
			const { data, response } = await sdk.notificationsList({
				client: s.client,
				query: { page, per_page: perPage },
				signal,
			})
			ensure(s)
			const rows = entries(data.items)
			const total = data.total ?? rows.length
			const pages = data.total_pages ?? Math.ceil(total / perPage)
			const unread = unreadCount(response.headers.get('X-Astering-Unread'), total, rows)
			return { rows, total, pages, unread }
		},
	}
}
export type Change = { op: 'read'; id: number; value: boolean } | { op: 'remove' | 'all' }

/** Never synthesize a read receipt or retry a mutation after lost transport.
 * Refresh only open pages after a change, invalidate the remaining pages in this session. */
export async function change(s: Session, action: Change) {
	ensure(s)
	const client = s.client
	try {
		if (action.op === 'remove') await sdk.notificationsDeleteAll({ client })
		else if (action.op === 'all') await sdk.notificationsMarkAllRead({ client })
		else if (action.op === 'read' && positive(action.id)) {
			const { data } = await sdk.notificationsMarkRead({
				client,
				path: { notificationid: action.id },
				body: { read: action.value },
			})
			if (data.id !== action.id || data.read !== action.value) throw new Failure(500)
		} else throw new Failure(400)
		ensure(s)
	} finally {
		if (!s.signal.aborted) await s.cache.invalidateQueries({ queryKey: ['notifications'] })
	}
}

export async function follow(s: Session, kind: Kind, id: number, wasSubscribed: boolean) {
	ensure(s)
	if (!positive(id)) throw new Failure(400)
	const req = { client: s.client, path: { entity: kind, entityID: id } }
	try {
		if (wasSubscribed) await sdk.subscriptionsDelete(req)
		else await sdk.subscriptionsCreate(req)
		ensure(s)
	} finally {
		// Inheritance can change for every descendant of a project, not just
		// currently visible tasks. No need to reload entire board pages.
		if (!s.signal.aborted)
			await Promise.all(
				(kind === 'project' ? [['projects'], ['task']] : [['task', id]]).map((queryKey) =>
					s.cache.invalidateQueries({ queryKey }),
				),
			)
	}
}
