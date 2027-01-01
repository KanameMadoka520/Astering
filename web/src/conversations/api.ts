import { withSteering } from './steering.svelte'
import { isConversationId } from './identifier'
import type { StopTarget } from './precondition'
import { clearComposition } from './composition.svelte'
import { markRead, status } from './companion'
import { follow, forgetObserver, ledgerFor, type Receipts } from './observer'
import { wellnessWrites } from './wellnessChanges'
import { syncActions } from './evidence'
import { syncRunSnapshots } from '../versions/refresh'
import * as sdk from '@sdk/sdk.gen'
import { activities } from './live'
import { isImage } from './format'
import type {
	RunInputWritable,
	RunResult,
	ReviewInputWritable,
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

export function directory(session: Session, scope: Scope, page: number, q: string, shown = false) {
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
		// Runs on another device have no local stream. While their rows are
		// visible, check only the current page until the last run finishes.
		refetchInterval: ({ state }: { state: { data?: PaginatedConversationSummary; error: unknown } }) => {
			if (!shown || (state.error instanceof Failure && [401, 403, 404].includes(state.error.status)))
				return false
			return state.data?.items?.some((row) => row.running) ? 3000 : false
		},
		refetchIntervalInBackground: false,
		refetchOnWindowFocus: 'always' as const,
		gcTime: 30000,
	}
}

export async function fetchRecord(session: Session, id: string, signal: AbortSignal) {
	if (!isConversationId(id)) throw new Failure(404)
	const { data } = await sdk.tcyAiConversationsRead({ client: session.client, signal, path: { id } })
	session.check()
	signal.throwIfAborted()
	if (data.id !== id) throw new Error('conversation_mismatch')
	return data
}

export function cacheRecord(session: Session, id: string, data?: Conversation) {
	if (!data) return session.cache.getQueryData<Conversation | null>(detail(id))
	return session.cache.setQueryData<Conversation | null>(detail(id), (current) =>
		current === undefined ? data : current,
	)
}

export function record(session: Session, id: string, enabled = true, seeded = false) {
	return {
		queryKey: detail(id),
		enabled: !!id && enabled,
		// An idle tab has no run stream. Recheck the open conversation when
		// returning to it so a turn started in another tab can be observed.
		refetchOnWindowFocus: (query: { state: { data?: Conversation } }) => {
			const open = query.state.data
			if (open?.compacting || open?.turns?.at(-1)?.status === 'running') return false
			return 'always' as const
		},
		queryFn: ({ signal }: { signal: AbortSignal }) => fetchRecord(session, id, signal),
		// The initial window endpoint has already returned a complete record.
		// Focus and explicit invalidations still revalidate it as usual.
		staleTime: seeded ? Infinity : 0,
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
	clearComposition(session, id)
	forgetObserver(session, id)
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
	const { data } = await sdk
		.tcyAiConversationsMarkRead({
			...account(session),
			path: { id },
			body: { through_reply_id: reply },
		})
		.catch(async (error: unknown) => {
			// A retry can replace a final reply in the same turn. Refresh the
			// transcript before letting the reader act on the old receipt.
			if (error instanceof Failure && error.status === 409 && !session.signal.aborted) {
				await Promise.all([
					session.cache.invalidateQueries({ queryKey: detail(id) }),
					session.cache.invalidateQueries({ queryKey: histories }),
				])
			}
			throw error
		})
	session.check()
	if (data.latest_reply_id !== reply) {
		await invalidate(session, id)
		return data
	}
	if (!data.unread) markRead(session, id, reply)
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
	return data
}

export async function create(session: Session, title: string) {
	const { data } = await sdk.tcyAiConversationsCreate({ ...account(session), body: { title } })
	session.check()
	if (!data.id) throw new Error('missing_conversation')
	session.cache.setQueryData<Conversation>(detail(data.id), data)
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
	return fields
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

export async function editDraft(
	session: Session,
	id: string,
	file: number | File | string,
	options?: { signal: AbortSignal; progress?: (loaded: number, total?: number) => void },
) {
	const signal = options ? AbortSignal.any([options.signal, session.signal]) : session.signal
	session.check()
	signal.throwIfAborted()
	const args = { client: session.client, signal, path: { id } }
	if (typeof file === 'string') {
		await sdk.tcyAiAttachmentsRemove({ ...args, path: { id, file } })
	} else {
		const { data } =
			typeof file === 'number'
				? await sdk.tcyAiAttachmentsFromDrive({ ...args, body: { file_id: file } })
				: await sdk.tcyAiAttachmentsUpload({
						...args,
						body: { file },
						...(options?.progress ? { fetch: session.upload(options.progress) } : {}),
					})
		if (
			!data?.id ||
			!/^[a-f0-9]{64}$/.test(data.id) ||
			!data.name ||
			!(data.size && data.size > 0) ||
			data.missing
		)
			throw new Error('invalid_attachment_receipt')
	}
	session.check()
	signal.throwIfAborted()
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
		cache: isImage(file) ? 'no-cache' : 'no-store',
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
	limit = Infinity,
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
		if (total && total > limit) throw new RangeError('export_limit')
		while (true) {
			const { done, value } = await bytes.read()
			session.check()
			signal.throwIfAborted()
			if (done) break
			transferred += value.length
			if (transferred > limit) throw new RangeError('export_limit')
			chunks.push(value as Uint8Array<ArrayBuffer>)
			const now = performance.now()
			if (now - last > 160) {
				progress(transferred, total, (transferred * 1000) / Math.max(1, now - started))
				last = now
			}
		}
		return new Blob(chunks, { type: response.headers.get('content-type') || 'application/octet-stream' })
	} finally {
		await bytes.cancel().catch(() => undefined)
		bytes.releaseLock()
	}
}

export async function verifyExportAccess(session: Session, id: string, signal: AbortSignal) {
	const { response } = await sdk.tcyAiConversationsRead({
		client: session.client,
		path: { id },
		signal,
		cache: 'no-store',
		parseAs: 'stream',
	})
	await response.body?.cancel()
	session.check()
	signal.throwIfAborted()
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

export { settings } from './modelQuery'
type Command =
	| { send: RunInputWritable; headers?: Record<string, string> }
	| { review: ReviewInputWritable }
	| { stop: StopTarget }
	| { compact: string }

export async function issue(session: Session, id: string, command: Command) {
	const args = { ...account(session), path: { id } }
	if ('stop' in command) {
		await sdk.tcyAiConversationsStop({
			...args,
			headers: { 'x-astering-stop-target': JSON.stringify(command.stop) },
		})
		session.check()
		void invalidate(session, id)
		return
	}
	const prior = session.cache.getQueryData<Conversation>(detail(id))?.turns?.at(-1)
	const { data } =
		'review' in command
			? await sdk.tcyAiConversationsReview({ ...args, body: command.review })
			: 'compact' in command
				? await sdk.tcyAiConversationsCompact({ ...args, body: { connection_id: command.compact } })
				: await sdk.tcyAiConversationsSend({ ...args, headers: command.headers, body: command.send })
	session.check()
	if (data.id !== id) throw new Error('conversation_mismatch')
	await session.cache.cancelQueries({ queryKey: detail(id) })
	session.check()
	let superseded = false
	// The stream can settle before the response reaches this tab.
	// Keep the final receipt when a stale request resolves out of order.
	session.cache.setQueryData<Conversation>(detail(id), (prev) => {
		if (!prev) return
		if ((prev.turns?.length ?? 0) > (data.turns?.length ?? 0)) {
			superseded = true
			return prev
		}
		return data
	})
	void invalidate(session)
	const active = data.turns?.at(-1)
	if (!active?.id || superseded) return
	const compact = !!data.compacting || 'compact' in command
	const ledger = ledgerFor(
		session,
		id,
		active.id,
		compact,
		prior?.id === active.id ? prior.result : undefined,
	)
	reconcile(session, ledger, active.result)
	if (active.status === 'running' || data.compacting)
		observe(session, id, active.id, compact, undefined, ledger)
	else if (!compact) status(session, id, terminal(active.status, data.unread), data.latest_reply_id)
}

export function observe(
	s: Session,
	id: string,
	turn: string,
	compact: boolean,
	listener?: (lost: boolean) => void,
	ledger?: Receipts,
) {
	const current = listener ? s.cache.getQueryData<Conversation>(detail(id))?.turns?.at(-1) : undefined
	return follow(
		s,
		id,
		turn,
		compact,
		watchRun(s, id, turn),
		() => void invalidate(s, id),
		listener,
		ledger ?? ledgerFor(s, id, turn, compact, current?.id === turn ? current.result : undefined),
	)
}
function terminal(state?: string, unread?: boolean) {
	const waiting = ['paused', 'awaiting_approval', 'awaiting_input'].includes(state ?? '')
	return waiting ? 'waiting' : unread ? 'unread' : ''
}
function reconcile(session: Session, ledger: Receipts, data?: RunResult) {
	const result = ledger.take(data)
	if (!result) return
	syncRunSnapshots(session, result)
	void syncActions(session, result)
	if (
		result.operations?.some(
			(op) =>
				op.tool &&
				!wellnessWrites.has(op.tool) &&
				!op.tool.includes('compass') &&
				!op.tool.endsWith('_note') &&
				op.tool !== 'save_chat_image_to_drive',
		)
	)
		session.workspaceChanged()
}
function watchRun(session: Session, id: string, turn: string) {
	let recheck = false
	return async (signal: AbortSignal, ledger: Receipts, connected: () => void) => {
		const lifetime = new AbortController()
		const reading = AbortSignal.any([signal, lifetime.signal])
		window.addEventListener('pagehide', () => lifetime.abort(), { signal: reading })
		try {
			if (recheck && (await reconcileRun(session, id, turn, reading, ledger))) return true
			recheck = false
			return await receive(session, id, turn, reading, ledger, connected)
		} catch (error) {
			reading.throwIfAborted()
			// A gateway can drop the stream before its terminal frame. Check
			// the saved record on the scheduled reconnect, including in the
			// background. WebKit cancels reads before firing pagehide.
			recheck =
				session.site.online && !(error instanceof Failure && [400, 401, 403, 404, 429].includes(error.status))
			throw error
		} finally {
			lifetime.abort()
		}
	}
}
async function reconcileRun(
	session: Session,
	id: string,
	turn: string,
	signal: AbortSignal,
	ledger: Receipts,
) {
	const { data } = await sdk.tcyAiConversationsRead({ client: session.client, signal, path: { id } })
	session.check()
	signal.throwIfAborted()
	if (data.id !== id) throw new Error('conversation_mismatch')
	const active = data.turns?.at(-1)
	if (turn !== active?.id) {
		status(session, id, '')
		void invalidate(session, id)
		return true
	}
	session.cache.setQueryData<Conversation>(detail(id), (prev) => {
		const prior = prev?.turns?.at(-1)
		return prior?.id === turn && (prior.status === 'running' || prev?.compacting) ? data : prev
	})
	reconcile(session, ledger, active.result)
	if (active.status === 'running' || data.compacting) return false
	status(session, id, terminal(active.status, data.unread), data.latest_reply_id)
	void invalidate(session)
	return true
}
async function receive(
	session: Session,
	id: string,
	turn: string,
	signal: AbortSignal,
	ledger: Receipts,
	connected: () => void,
) {
	const { response } = await sdk.tcyAiConversationsEvents({
		client: session.client,
		path: { id },
		signal,
		parseAs: 'stream',
		headers: { Accept: 'text/event-stream; vikunja-events=delta-v1' },
	})
	if (!response.body || !response.headers.get('content-type')?.startsWith('text/event-stream'))
		throw new Error('stream_unavailable')
	let received = false
	for await (const event of activities(response.body, signal)) {
		session.check()
		signal.throwIfAborted()
		if (event.turn.id !== turn) {
			status(session, id, '')
			void invalidate(session, id)
			return true
		}
		session.cache.setQueryData<Conversation>(detail(id), (prev) => {
			const old = prev?.turns?.at(-1)
			if (!prev?.turns || old?.id !== turn || (old.status !== 'running' && !prev.compacting)) return prev
			if (prev.compacting) {
				return {
					...prev,
					compacting: event.compacting,
					compact_error: event.compact_error,
					compact_progress: event.compact_progress,
					compact_text: event.compact_text,
					compactions: event.compactions ?? prev.compactions,
				}
			}
			return {
				...prev,
				turns: [...prev.turns.slice(0, -1), withSteering(event.turn, old)],
				unread: event.unread ?? prev.unread,
				latest_reply_id: event.latest_reply_id ?? prev.latest_reply_id,
			}
		})
		reconcile(session, ledger, event.turn.result)
		if (!received) {
			received = true
			connected()
		}
		if (event.turn.status !== 'running' && !event.compacting) {
			status(session, id, terminal(event.turn.status, event.unread), event.latest_reply_id)
			void invalidate(session, id)
			return true
		}
	}
	session.check()
	signal.throwIfAborted()
	if (!received) throw new Error('stream_empty')
	return false
}
