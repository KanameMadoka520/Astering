import * as sdk from '@sdk/sdk.gen'
import type {
	Conversation,
	ConversationSummary,
	ConversationMetadata,
	PaginatedConversationSummary,
	ChatAttachment,
} from '@sdk/types.gen'
import { Failure, type Session } from '../core/session'

export type Scope = 'active' | 'archived' | 'all'
export type Format = 'md' | 'json' | 'zip'
export type Progress = (bytes: number, total: number | undefined, rate: number) => void
const histories = ['arona', 'list'] as const
const detail = (id: string) => ['arona', 'record', id] as const
const account = (session: Session) => ({ client: session.client, signal: session.signal })

export function directory(session: Session, scope: Scope, page: number, q: string) {
	return {
		queryKey: [...histories, scope, page, q],
		queryFn: async ({ signal }: { signal: AbortSignal }) => {
			const { data } = await sdk.tcyAiConversationsList({
				client: session.client,
				signal,
				query: { scope, page, per_page: 30, q },
			})
			session.check()
			return data
		},
		gcTime: 30000,
	}
}

export function record(session: Session, id: string) {
	return {
		queryKey: detail(id),
		enabled: !!id,
		queryFn: async ({ signal }: { signal: AbortSignal }) => {
			if (!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(id)) throw new Failure(404)
			const { data } = await sdk.tcyAiConversationsRead({ client: session.client, signal, path: { id } })
			session.check()
			if (data.id !== id) throw new Error('conversation_mismatch')
			return data
		},
		// Only retain the active document. The lightweight directory is separately cached.
		gcTime: 0,
		structuralSharing: false,
	}
}

function updateHistory(session: Session, change: (row: ConversationSummary) => ConversationSummary) {
	session.cache.setQueriesData<PaginatedConversationSummary>({ queryKey: histories }, (data) =>
		!data?.items ? data : { ...data, items: data.items.map(change) },
	)
}

export function forget(session: Session, id: string) {
	session.cache.setQueriesData<PaginatedConversationSummary>({ queryKey: histories }, (data) =>
		!data?.items?.some((item) => item.id === id)
			? data
			: { ...data, items: data.items.filter((item) => item.id !== id) },
	)
	session.cache.removeQueries({ queryKey: detail(id) })
	session.cache.removeQueries({ queryKey: histories, type: 'inactive' })
}

async function invalidate(session: Session, id?: string) {
	session.check()
	if (id) void session.cache.invalidateQueries({ queryKey: detail(id) })
	await session.cache.invalidateQueries({ queryKey: histories })
}

export async function acknowledge(session: Session, id: string, reply: string) {
	const { data } = await sdk.tcyAiConversationsMarkRead({
		...account(session),
		path: { id },
		body: { through_reply_id: reply },
	})
	session.check()
	if (data.latest_reply_id !== reply) {
		await invalidate(session, id)
		return
	}
	const matches = (value: ConversationSummary | Conversation) =>
		value.id === id && value.latest_reply_id === reply
	const apply = () => {
		updateHistory(session, (row) => (matches(row) ? { ...row, unread: data.unread } : row))
		session.cache.setQueryData<Conversation>(detail(id), (prev) =>
			prev && matches(prev) ? { ...prev, unread: data.unread } : prev,
		)
	}
	// A user may already be searching another list. Never cancel that request
	// to clear a read badge. Reconcile only the very same reply on arrival.
	const pending = [histories, detail(id)].flatMap((queryKey) =>
		session.cache.getQueryCache().findAll({ queryKey, fetchStatus: 'fetching' }),
	)
	apply()
	if (pending.length) {
		await Promise.allSettled(pending.map((query) => query.promise))
		session.check()
		apply()
	}
}

export async function create(session: Session, title: string) {
	const { data } = await sdk.tcyAiConversationsCreate({ ...account(session), body: { title } })
	session.check()
	if (!data.id) throw new Error('missing_conversation')
	void invalidate(session)
	return data.id
}

export async function branch(session: Session, id: string, turn: string) {
	const { data } = await sdk.tcyAiConversationsFork({
		...account(session),
		path: { id },
		body: { turn_id: turn },
	})
	session.check()
	if (!data.id) throw new Error('missing_conversation')
	void invalidate(session)
	return data.id
}

export async function change(session: Session, id: string, body: ConversationMetadata) {
	const args = { ...account(session), path: { id } }
	const { data } =
		body.title === undefined
			? await sdk.tcyAiConversationsOrganize({ ...args, body })
			: await sdk.tcyAiConversationsRename({ ...args, body: { title: body.title } })
	session.check()
	if (data.id !== id) throw new Error('conversation_mismatch')
	await session.cache.cancelQueries({ queryKey: detail(id) })
	session.check()
	const fields = { title: data.title, archived: data.archived, pinned: data.pinned }
	session.cache.setQueryData<Conversation>(detail(id), (prev) => (prev ? { ...prev, ...fields } : prev))
	updateHistory(session, (row) => (row.id === id ? { ...row, ...fields } : row))
	void invalidate(session)
}

export async function erase(session: Session, id: string) {
	await sdk.tcyAiConversationsDelete({ ...account(session), path: { id } })
	session.check()
	await session.cache.cancelQueries({ queryKey: detail(id) })
	session.check()
	session.cache.setQueryData<Conversation | null>(detail(id), null)
	forget(session, id)
	void invalidate(session)
}

export async function editDraft(session: Session, id: string, file: number | File | string) {
	const args = { ...account(session), path: { id } }
	if (typeof file === 'number') await sdk.tcyAiAttachmentsFromDrive({ ...args, body: { file_id: file } })
	else if (typeof file === 'string') await sdk.tcyAiAttachmentsRemove({ ...args, path: { id, file } })
	else await sdk.tcyAiAttachmentsUpload({ ...args, body: { file } })
	session.check()
}
export const refreshDraft = (session: Session, id: string) => invalidate(session, id)

export async function attachment(
	session: Session,
	id: string,
	file: ChatAttachment,
	signal: AbortSignal,
): Promise<Blob> {
	if (!file.id || file.missing) throw new Error('missing_attachment')
	const { data } = await sdk.tcyAiAttachmentsDownload({
		client: session.client,
		path: { id, file: file.id },
		signal,
		parseAs: 'blob',
		cache: 'default',
	})
	session.check()
	signal.throwIfAborted()
	const body: unknown = data
	if (!(body instanceof Blob) || file.size !== body.size) throw new Error('invalid_attachment')
	return body
}

export async function exportFile(
	session: Session,
	id: string,
	format: Format,
	signal: AbortSignal,
	progress: Progress,
): Promise<Blob> {
	const { response } = await sdk.tcyAiConversationsExport({
		client: session.client,
		path: { id },
		query: { format },
		signal,
		parseAs: 'stream',
	})
	session.check()
	const total = response.headers.has('content-encoding')
		? undefined
		: Number(response.headers.get('content-length')) || undefined
	const bytes = response.body?.getReader()
	if (!bytes) throw new Error('empty_response')
	const started = performance.now()
	const chunks: BlobPart[] = []
	let transferred = 0,
		last = 0
	try {
		while (true) {
			const { done, value } = await bytes.read()
			session.check()
			signal.throwIfAborted()
			if (done) break
			chunks.push(value as Uint8Array<ArrayBuffer>)
			transferred += value.length
			const now = performance.now()
			if (now - last > 160) {
				progress(transferred, total, (transferred * 1000) / Math.max(1, now - started))
				last = now
			}
		}
		return new Blob(chunks, { type: response.headers.get('content-type') || 'application/octet-stream' })
	} finally {
		bytes.releaseLock()
	}
}

export function save(blob: Blob, name: string) {
	const link = document.createElement('a')
	link.href = URL.createObjectURL(blob)
	link.download = name
	document.body.append(link)
	link.click()
	link.remove()
	setTimeout(() => URL.revokeObjectURL(link.href), 1000)
}
