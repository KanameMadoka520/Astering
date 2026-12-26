import {
	userStorageCleanupExecute,
	userStorageCleanupPreview,
	userStorageConversations,
	userStorageFiles,
	userStorageSummary,
} from '@sdk/sdk.gen'
import { guard } from '../drive/service'
import { forget } from '../conversations/api'
import type { Session } from '../core/session'
import {
	inventory,
	key,
	receipt,
	review,
	type Accepted,
	type Filter,
	type Item,
	type Outcome,
	type Selection,
} from './model'
const options = { gcTime: 0, staleTime: 0, retry: false as const, refetchOnWindowFocus: false as const }
type Request = { signal: AbortSignal }
export function summary(session: Session) {
	return {
		...options,
		queryKey: ['storage', 'summary'],
		queryFn: async ({ signal }: Request) => {
			const { data } = await userStorageSummary({ client: session.client, signal })
			guard(session, signal)
			if (!Number.isSafeInteger(data.total_bytes) || data.total_bytes < 0)
				throw new Error('Invalid storage summary')
			return data
		},
	}
}
export function rows(session: Session, filter: Filter) {
	const q = inventory(filter)
	return {
		...options,
		queryKey: ['storage', q.tab, q.query],
		queryFn: async ({ signal }: Request) => {
			const client = session.client
			const { data } =
				q.tab === 'files'
					? await userStorageFiles({ client, query: q.query, signal })
					: await userStorageConversations({ client, query: q.query, signal })
			guard(session, signal)
			const items: Item[] = data.items ?? []
			if (
				data.page !== q.query.page ||
				items.length > q.query.per_page ||
				new Set(items.map(key)).size !== items.length ||
				items.some(
					(item) => item.kind !== (q.tab === 'files' ? 'file' : 'conversation') || !item.id || !item.revision,
				)
			)
				throw new Error('Invalid inventory')
			return {
				items,
				total: data.total,
				pages: Math.max(data.total_pages, 1),
				complete: data.complete,
				unreadable: 'unreadable_count' in data ? data.unreadable_count : 0,
			}
		},
	}
}
export async function inspect(session: Session, items: Selection[], signal: AbortSignal) {
	guard(session, signal)
	const { data } = await userStorageCleanupPreview({ client: session.client, body: { items }, signal })
	guard(session, signal)
	return review(items, data)
}
export async function execute(session: Session, item: Accepted, signal: AbortSignal): Promise<Outcome> {
	guard(session, signal)
	if (!item.allowed || !item.token) throw new Error('Missing confirmation')
	try {
		const { data } = await userStorageCleanupExecute({
			client: session.client,
			body: { confirm: true, tokens: [item.token] },
			signal,
		})
		guard(session, signal)
		const result = receipt(item, data.items)
		if (result.kind === 'conversation' && (result.status === 'completed' || result.status === 'already_done'))
			forget(session, result.id)
		return result
	} catch {
		guard(session, signal)
		return {
			name: item.name,
			id: item.id,
			kind: item.kind,
			action: item.action,
			status: 'unknown',
			reason: 'request_failed',
			bytes_complete: false,
			freed_bytes: 0,
		}
	}
}
