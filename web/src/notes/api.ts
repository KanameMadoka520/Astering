import * as sdk from '@sdk/sdk.gen'
import { receiptRoute } from '../core/creation'
import type { AsterNoteLookupBodyWritable, AsterNoteSegmentWritable, AsterNote } from '@sdk/types.gen'
import type { Session } from '../core/session'
import { directorySize } from './link'
import { article, segment, isId, type Page, type Text, type Article } from './model'
import { notifyNotebook } from './sync'
import { CAPTION_RECOVERY_PAGE_LIMIT } from './captions'
export const record = (id: number) => ['notes', 'record', id] as const
const lists = ['notes', 'list'] as const
export const pages = (id: number) => ['notes', 'segments', id] as const
export const latest = (id: number) => [...pages(id), -1] as const
function guard(session: Session, signal: AbortSignal) {
	session.check()
	signal.throwIfAborted()
}
export function library(
	session: Session,
	page: number,
	q: string,
	pinned: boolean,
	filter?: AsterNoteLookupBodyWritable,
	scope: 'all' | 'mine' | 'shared' | 'incoming' = 'all',
) {
	return {
		queryKey: [...lists, page, q, pinned, filter, scope],
		gcTime: 0,
		refetchOnMount: 'always' as const,
		refetchOnWindowFocus: false,
		refetchOnReconnect: false,
		queryFn: async ({ signal }: { signal: AbortSignal }) => {
			const options = { client: session.client, signal }
			const { data } = filter
				? await sdk.notesLookup({ ...options, body: filter })
				: await sdk.notesList({
						...options,
						query: {
							page,
							per_page: directorySize,
							q: q || undefined,
							pinned: pinned ? 'true' : undefined,
							scope: scope === 'all' ? undefined : scope,
						},
					})
			guard(session, signal)
			const items: AsterNote[] = (data.items ?? []).filter((n) => isId(n.id))
			return { items, pages: Math.max(data.total_pages ?? 0, 1), total: data.total ?? items.length }
		},
	}
}
export function noteQuery(session: Session, id: number) {
	return {
		queryKey: record(id),
		enabled: isId(id),
		gcTime: 0,
		structuralSharing: (previous: unknown, next: unknown) => {
			const fresh = next as Article
			const old = previous as Article | undefined
			if (!old || old.id !== fresh.id) return fresh
			// A slower full read may race a committed delta. Never regress an
			// access version or roll back a newer article / transcript count.
			const content =
				old.revision > fresh.revision ||
				(old.revision === fresh.revision && old.segment_count > fresh.segment_count)
					? old
					: fresh
			const access = (old.collab_version ?? 0) > (fresh.collab_version ?? 0) ? old : fresh
			if (access === content) return content
			return {
				...content,
				member_count: access.member_count,
				shared: access.shared,
				role: access.role,
				collab_version: access.collab_version,
			}
		},
		refetchOnWindowFocus: false,
		refetchOnReconnect: false,
		queryFn: async ({ signal }: { signal: AbortSignal }) => {
			const { data } = await sdk.notesRead({ client: session.client, path: { id }, signal })
			guard(session, signal)
			return article(data, id)
		},
	}
}
async function readSegments(session: Session, id: number, after: number, signal: AbortSignal): Promise<Page> {
	const { data } = await sdk.noteSegmentsList({
		client: session.client,
		path: { id },
		query: after < 0 ? { latest: true, per_page: 100 } : { after_id: after, per_page: 100 },
		signal,
	})
	guard(session, signal)
	const items = (data.items ?? []).map((r) => segment(r, id))
	const next = data.next_cursor ?? items.at(-1)?.id ?? 0
	if (
		items.length > 100 ||
		items.some((s, i) => s.id <= (items[i - 1]?.id ?? after)) ||
		(data.has_more && next <= after)
	)
		throw new Error('Invalid cursor')
	return { items, hasMore: !!data.has_more, total: data.total ?? items.length, next, incomplete: false }
}
export function segmentQuery(session: Session, id: number, after: number) {
	return {
		queryKey: [...pages(id), after],
		gcTime: 0,
		// The latest page can advance through a socket receipt while its GET
		// is in flight. A saved transcript is append-only.
		structuralSharing:
			after < 0
				? (previous: unknown, next: unknown) =>
						previous && (previous as Page).total > (next as Page).total ? previous : next
				: false,
		refetchOnWindowFocus: false,
		refetchOnReconnect: false,
		queryFn: ({ signal }: { signal: AbortSignal }) => readSegments(session, id, after, signal),
	}
}
export async function savedCaption(
	session: Session,
	id: number,
	draft: { clientID?: string; recordingID: string; after?: number },
	signal: AbortSignal,
) {
	let cursor = draft.after ?? -1
	// Only an exact match is conclusive. Bound the work when concurrent
	// edits move the original segment beyond the pages we can check here.
	for (let i = 0; i < CAPTION_RECOVERY_PAGE_LIMIT; i++) {
		const page = await readSegments(session, id, cursor, signal)
		const match = page.items.find(
			(row) => row.client_id === draft.clientID && row.recording_id === draft.recordingID,
		)
		if (match || !page.hasMore || !draft.clientID) return match
		cursor = page.next
	}
}
export function changed(session: Session, notify = false) {
	session.check()
	void session.cache.invalidateQueries({ queryKey: lists })
	void session.cache.invalidateQueries({ queryKey: ['storage'] })
	if (notify) notifyNotebook(session)
}
export async function publish(session: Session, note: Article) {
	session.check()
	const key = record(note.id)
	await session.cache.cancelQueries({ queryKey: key })
	session.check()
	session.cache.setQueryData<Article>(key, (old) => (old && old.revision > note.revision ? old : note))
	changed(session, true)
}
export async function save(
	session: Session,
	id: number,
	fields: Text,
	revision: number,
	signal: AbortSignal,
) {
	const { data } = await sdk.notesUpdate({
		client: session.client,
		path: { id },
		body: { ...fields, title: fields.title.trim(), expected_revision: revision },
		signal,
	})
	guard(session, signal)
	const note = article(data, id)
	await publish(session, note)
	return note
}
export async function add(session: Session, title: string, key: string, signal: AbortSignal) {
	const { data } = await sdk.notesCreate({
		client: session.client,
		...receiptRoute('/notes', key),
		signal,
		body: { title, pinned: false, content: '' },
	})
	guard(session, signal)
	const note = article(data)
	changed(session, true)
	return note
}
export async function remove(session: Session, note: Article, signal: AbortSignal) {
	const { id, revision } = note
	await sdk.notesDelete({
		client: session.client,
		path: { id },
		query: { expected_revision: revision, expected_segments: note.segment_count },
		signal,
	})
	guard(session, signal)
	await session.cache.cancelQueries({ queryKey: record(id) })
	session.cache.removeQueries({ queryKey: pages(id) })
	session.cache.removeQueries({ queryKey: record(id) })
	session.cache.removeQueries({ queryKey: lists, type: 'inactive' })
	changed(session, true)
}
export async function forgetUnavailableNote(session: Session, id: number, signal: AbortSignal) {
	guard(session, signal)
	const segments = { queryKey: pages(id) }
	const directory = { queryKey: lists }
	await Promise.all([session.cache.cancelQueries(segments), session.cache.cancelQueries(directory)])
	guard(session, signal)
	session.cache.removeQueries(segments)
	type Directory = Awaited<ReturnType<ReturnType<typeof library>['queryFn']>>
	session.cache.setQueriesData<Directory>(directory, (current) => {
		const items = current?.items.filter((note) => note.id !== id)
		if (!current || !items || items.length === current.items.length) return current
		return { ...current, items, total: current.total - 1 }
	})
	void session.cache.invalidateQueries(directory)
}
export async function append(
	session: Session,
	id: number,
	body: AsterNoteSegmentWritable,
	signal: AbortSignal,
) {
	const { data } = await sdk.noteSegmentsAppend({ client: session.client, path: { id }, body, signal })
	guard(session, signal)
	const item = segment(data, id)
	if (item.client_id !== body.client_id) throw new Error('Mismatched receipt')
	changed(session, true)
	await Promise.all([record(id), pages(id)].map((queryKey) => session.cache.invalidateQueries({ queryKey })))
	return item
}
