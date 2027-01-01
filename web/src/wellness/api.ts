import * as sdk from '@sdk/sdk.gen'
import type {
	WellnessAnalysisStatus,
	WellnessAnalyze,
	WellnessEntriesData,
	WellnessFeed,
} from '@sdk/types.gen'
import type { Session } from '../core/session'
import { Failure } from '../core/session'
import { creationKey } from '../core/creation'
import type { SleepEdit, SleepNew } from './types'
import { rasterPreview } from '../core/animatedImage'
import { invalidateDrive } from '../drive/service'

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

export async function picture(session: Session, id: number, photoId: string | null, signal: AbortSignal) {
	const { data, response } = await sdk.wellnessPhoto({
		client: session.client,
		signal,
		path: { id },
		query: photoId ? { photo_id: photoId } : undefined,
		parseAs: 'blob',
		cache: 'no-cache',
	})
	current(session, signal)
	if (!rasterPreview(data)) throw new Error('Invalid image')
	const tag = response.headers.get('ETag')
	return { data, tag: tag && /^"[^"]+"$/.test(tag) ? tag : null }
}

export async function uploadPhoto(
	session: Session,
	file: Blob,
	signal: AbortSignal,
	progress: (sent: number, total: number | undefined) => void,
) {
	current(session, signal)
	const { data } = await sdk.wellnessUploadPhoto({
		client: session.client,
		body: { file },
		signal,
		fetch: session.upload(progress),
	})
	return data.id
}

export async function discardPhoto(session: Session, id: string) {
	await sdk.wellnessDiscardPhoto({ client: session.client, path: { id }, signal: session.signal })
}

const analysisRequests = new WeakMap<Session, Map<number, { body: WellnessAnalyze; lastSeen: number }>>()

export async function analyzeMeal(
	session: Session,
	id: number,
	input: Pick<WellnessAnalyze, 'language' | 'model_binding' | 'revision'>,
	signal: AbortSignal,
	progress: (status: WellnessAnalysisStatus) => void,
) {
	current(session, signal)
	let requests = analysisRequests.get(session)
	if (!requests) analysisRequests.set(session, (requests = new Map()))
	const now = Date.now()
	for (const [entry, request] of requests) if (now - request.lastSeen > 15 * 60_000) requests.delete(entry)
	let pending = requests.get(id)
	if (pending?.body.revision !== input.revision) {
		pending = { body: { ...input, client_id: creationKey(), follow: true }, lastSeen: now }
		requests.set(id, pending)
	}
	const forget = () => {
		if (requests.get(id) === pending) requests.delete(id)
	}
	try {
		for (;;) {
			current(session, signal)
			const { data } = await sdk.wellnessAnalyze({
				client: session.client,
				path: { id },
				body: pending.body,
				signal,
			})
			current(session, signal)
			if ('id' in data) {
				forget()
				return
			}
			pending.lastSeen = Date.now()
			progress(data)
		}
	} catch (e) {
		if (
			!signal.aborted &&
			e instanceof Failure &&
			e.status !== 429 &&
			(e.status < 500 || e.detail?.startsWith('wellness_'))
		)
			forget()
		throw e
	}
}

export function changed(session: Session) {
	session.check()
	void session.cache.invalidateQueries({ queryKey: root })
}

export function mealFilesChanged(session: Session) {
	void invalidateDrive(session)
	session.workspaceChanged('wellness')
}

export function sleepPage(session: Session, range: { start: string; end: string }) {
	return {
		...live,
		queryKey: [...root, 'sleep', range],
		queryFn: async ({ signal }: { signal: AbortSignal }) => {
			const { data } = await sdk.wellnessSleep({ client: session.client, query: range, signal })
			current(session, signal)
			return data
		},
	}
}
export async function createSleep(session: Session, body: SleepNew) {
	const { data } = await sdk.wellnessCreateSleep({ client: session.client, body })
	session.check()
	return data
}
export async function updateSleep(session: Session, id: number, body: SleepEdit) {
	const { data } = await sdk.wellnessUpdateSleep({ client: session.client, path: { id }, body })
	session.check()
	return data
}
export async function removeSleep(session: Session, id: number, revision: number) {
	await sdk.wellnessRemoveSleep({ client: session.client, path: { id }, query: { revision } })
	session.check()
}
export function reviewPreview(
	session: Session,
	range: { date_from: string; date_until: string; include_sleep: boolean },
	enabled: boolean,
) {
	return {
		...live,
		queryKey: [...root, 'review-preview', range],
		enabled,
		queryFn: async ({ signal }: { signal: AbortSignal }) => {
			const { data } = await sdk.wellnessPreview({ client: session.client, signal, query: range })
			current(session, signal)
			return data
		},
	}
}
export function reviewHistory(session: Session, before?: number) {
	return {
		...live,
		queryKey: [...root, 'reviews', before],
		queryFn: async ({ signal }: { signal: AbortSignal }) => {
			const { data } = await sdk.wellnessReviews({
				client: session.client,
				signal,
				query: { before_id: before },
			})
			current(session, signal)
			return data
		},
	}
}
export function reviewDetail(session: Session, id: number) {
	return {
		...live,
		queryKey: [...root, 'review', id],
		enabled: id > 0,
		queryFn: async ({ signal }: { signal: AbortSignal }) => {
			const { data } = await sdk.wellnessReview({ client: session.client, path: { id }, signal })
			current(session, signal)
			return data
		},
	}
}
