import * as sdk from '@sdk/sdk.gen'
import type { WellnessEntriesData, WellnessFeed } from '@sdk/types.gen'
import type { Session } from '../core/session'
import { rasterPreview } from '../core/animatedImage'

const root = ['wellness'] as const
const live = {
	gcTime: 0,
	staleTime: 0,
	refetchOnWindowFocus: true,
	refetchOnReconnect: true,
	refetchIntervalInBackground: false,
}

function current(session: Session, signal: AbortSignal) {
	session.check()
	signal.throwIfAborted()
}
export function preferences(session: Session) {
	return {
		...live,
		queryKey: [...root, 'settings'],
		refetchInterval: 60_000,
		queryFn: async ({ signal }: { signal: AbortSignal }) => {
			const { data } = await sdk.wellnessSettings({ client: session.client, signal })
			current(session, signal)
			return data
		},
	}
}
export function overview(session: Session, range: { start: string; end: string }, enabled: boolean) {
	return {
		...live,
		queryKey: [...root, 'days', range],
		enabled,
		queryFn: async ({ signal }: { signal: AbortSignal }) => {
			const { data } = await sdk.wellnessSummary({ client: session.client, query: range, signal })
			current(session, signal)
			return data.days
		},
	}
}

type Cursor = { before_time: string; before_id: number } | undefined
export function feed(session: Session, query: WellnessEntriesData['query']) {
	return {
		...live,
		queryKey: [...root, 'feed', query],
		refetchInterval: query.scope === 'mine' ? 60_000 : 25_000,
		initialPageParam: undefined as Cursor,
		queryFn: async ({ signal, pageParam }: { signal: AbortSignal; pageParam: Cursor }) => {
			const { data } = await sdk.wellnessEntries({
				client: session.client,
				query: { ...query, ...pageParam },
				signal,
			})
			current(session, signal)
			return data
		},
		getNextPageParam: (last: WellnessFeed): Cursor => {
			const end = last.items.at(-1)
			if (last.more && end) return { before_time: end.logged_at, before_id: end.id }
		},
	}
}

export async function picture(session: Session, id: number, signal: AbortSignal) {
	const { data } = await sdk.wellnessPhoto({ client: session.client, signal, path: { id }, parseAs: 'blob' })
	current(session, signal)
	if (!rasterPreview(data)) throw new Error('Invalid image')
	return data
}

export function changed(session: Session) {
	session.check()
	void session.cache.invalidateQueries({ queryKey: root })
}
