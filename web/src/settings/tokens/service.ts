import * as sdk from '@sdk/sdk.gen'
import type { ApiTokenWritable } from '@sdk/types.gen'
import { Failure, type Session } from '../../core/session'
import { listing, catalog } from './model'
import type { Bot } from '../../integrations/model'
function owner(s: Session, bot?: Bot) {
	if (!bot) return undefined
	if (bot.bot_owner_id !== s.user.id || !Number.isSafeInteger(bot.id) || bot.id <= 0 || bot.id === s.user.id)
		throw new Failure(403)
	return bot.id
}
function check(s: Session) {
	s.check()
	if (s.guest) throw new Failure(403)
}
export function list(s: Session, dav: boolean, page: number, bot?: Bot) {
	return {
		queryKey: ['personal-keys', dav, bot?.id ?? 'self', page],
		retry: false,
		gcTime: 0,
		staleTime: 0,
		queryFn: async ({ signal }: { signal: AbortSignal }) => {
			check(s)
			const owner_id = owner(s, bot)
			if (dav && owner_id) throw new Failure(403)
			const request = {
				client: s.client,
				signal,
				query: { page, per_page: 20, ...(owner_id ? { owner_id } : {}) },
			}
			const { data } = dav ? await sdk.caldavTokensList(request) : await sdk.tokensList(request)
			check(s)
			const items = (data.items ?? [])
				.map(listing)
				.filter(
					(item) =>
						item.id &&
						item.id > 0 &&
						(owner_id ? item.owner_id === owner_id : !item.owner_id || item.owner_id === s.user.id),
				)
			return { items, pages: data.total_pages ?? 1, total: data.total ?? items.length }
		},
	}
}
export function routes(s: Session) {
	return {
		queryKey: ['personal-routes'],
		gcTime: 0,
		staleTime: 0,
		retry: false,
		queryFn: async ({ signal }: { signal: AbortSignal }) => {
			check(s)
			const { data } = await sdk.tokenRoutes({ client: s.client, signal })
			check(s)
			return catalog(data)
		},
	}
}
export async function create(s: Session, draft?: ApiTokenWritable, bot?: Bot) {
	check(s)
	const owner_id = owner(s, bot)
	if (bot && (!draft || bot.status !== 0)) throw new Failure(403)
	const client = s.client
	const { data } = draft
		? await sdk.tokensCreate({
				client,
				body: {
					title: draft.title,
					expires_at: draft.expires_at,
					permissions: draft.permissions,
					...(owner_id ? { owner_id } : {}),
				},
			})
		: await sdk.caldavTokensCreate({ client })
	check(s)
	if (
		!data.id ||
		!data.token ||
		(draft && (!('owner_id' in data) || data.owner_id !== (owner_id ?? s.user.id)))
	)
		throw new Failure(500)
	return { id: data.id, secret: data.token }
}
export async function revoke(s: Session, dav: boolean, id: number) {
	check(s)
	const args = { client: s.client, path: { id } }
	if (dav) await sdk.caldavTokensDelete(args)
	else await sdk.tokensDelete(args)
	check(s)
}
