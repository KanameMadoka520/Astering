import { drivePreview, driveList, driveUsages, driveChange, driveDownload } from '@sdk/sdk.gen'
import type {
	DrivePreviewData,
	DrivePreviewResponses,
	DrivePreviewErrors,
	DriveChangeWritable,
	DriveListData,
} from '@sdk/types.gen'
import type { Session } from '../core/session'
import { categoryIndex } from './categoryIndex'
import { criteria, entry, legacyChatScope, safeName, toQuery, trashed, type Entry, type Filter } from './model'

// Only a successfully read private directory can advertise this extension.
// Sessions on .81 and those that never opened Drive retain single previews.
const grouped = new WeakSet<Session>()
export function groupedPreviews(session: Session) {
	return grouped.has(session)
}

export function guard(session: Session, signal: AbortSignal) {
	session.check()
	signal.throwIfAborted()
}

// Direct navigation and the mounted page must observe the same private
// query. Capture its normalized scope now, even if a filter changes later.
export function directoryQuery(session: Session, filter: Filter | URLSearchParams, includeLegacy = true) {
	const selected = filter instanceof URLSearchParams ? criteria(filter) : filter
	const scope = {
		...toQuery(selected),
		...(includeLegacy && !session.guest && legacyChatScope(selected) && { include_legacy: true }),
	}
	return {
		queryKey: ['drive', 'list', scope],
		gcTime: 8000,
		queryFn: ({ signal }: { signal: AbortSignal }) => list(session, scope, signal),
	}
}

export async function list(session: Session, query: DriveListData['query'], signal: AbortSignal) {
	const index = categoryIndex(session)
	const { data, response } = await driveList({
		client: session.client,
		query,
		headers: index.headers,
		signal,
	})
	guard(session, signal)
	if (response.headers.get('x-astering-drive-previews') === '4') grouped.add(session)
	else grouped.delete(session)
	return {
		...data,
		categories: index.complete(response.headers, data.categories ?? []),
		files: (data.files ?? []).map(entry),
	}
}
export async function references(session: Session, file: number, signal: AbortSignal) {
	guard(session, signal)
	const { data } = await driveUsages({ client: session.client, path: { file }, signal })
	guard(session, signal)
	if (data !== null && !Array.isArray(data)) throw new Error('Invalid usage data')
	return data ?? []
}
export function referencesQuery(session: Session, file: number) {
	return {
		queryKey: ['drive', 'references', file],
		gcTime: 0,
		staleTime: 0,
		queryFn: ({ signal }: { signal: AbortSignal }) => references(session, file, signal),
	}
}
export async function save(session: Session, item: Entry, body: DriveChangeWritable, signal: AbortSignal) {
	guard(session, signal)
	const { data } = await driveChange({ client: session.client, path: { file: item.file_id }, body, signal })
	guard(session, signal)
	const result = entry(data)
	if (
		result.file_id !== item.file_id ||
		result.revision <= item.revision ||
		(body.action === 'edit' &&
			(result.file.name !== body.name?.trim() ||
				result.category !== body.category?.trim() ||
				result.pinned !== body.pinned ||
				(body.temporary !== undefined && result.temporary !== body.temporary))) ||
		(body.action === 'trash' && !trashed(result)) ||
		(body.action === 'restore' && trashed(result)) ||
		(body.action === 'purge' && !result.purging)
	)
		throw new Error('Invalid acknowledgement')
}
export async function invalidateDrive(session: Session) {
	if (session.signal.aborted) return
	const filters = {
		predicate: ({ queryKey }: { queryKey: readonly unknown[] }) => queryKey[0] === 'drive' || queryKey[0] === 'storage',
	}
	await session.cache.cancelQueries(filters)
	if (!session.signal.aborted) await session.cache.invalidateQueries(filters)
}
export async function original(session: Session, item: Entry, signal: AbortSignal) {
	guard(session, signal)
	const { data } = await driveDownload({
		client: session.client,
		path: { file: item.file_id },
		signal,
		parseAs: 'blob',
	})
	guard(session, signal)
	if (!(data instanceof Blob)) throw new Error('Invalid file')
	return data
}
export async function download(session: Session, item: Entry, signal: AbortSignal) {
	const data = await original(session, item, signal)
	guard(session, signal)
	await saveDownload(session, data, item.file.name, signal)
}
export async function saveDownload(
	session: Session,
	data: Blob,
	name: string,
	signal: AbortSignal,
	progress?: (saved: number, total: number) => void,
) {
	const active = AbortSignal.any([signal, session.signal])
	guard(session, active)
	if ('AsteringNative' in window) {
		const { saveNativeBlob } = await import('./nativeSave')
		guard(session, active)
		const result = await saveNativeBlob(data, name, active, progress)
		if (result !== 'unavailable') return result
	}
	guard(session, active)
	downloadBlob(session, data, name)
	return 'browser'
}
export function downloadBlob(session: Session, data: Blob, name: string) {
	session.check()
	if (!(data instanceof Blob)) throw new Error('Invalid file')
	const link = document.createElement('a')
	link.href = URL.createObjectURL(data.slice(0, data.size, 'application/octet-stream'))
	link.download = safeName(name)
	link.rel = 'noopener'
	document.body.append(link)
	const revoke = () => {
		URL.revokeObjectURL(link.href)
		clearTimeout(timer)
		session.signal.removeEventListener('abort', revoke)
	}
	const timer = setTimeout(revoke, 15000)
	session.signal.addEventListener('abort', revoke, { once: true })
	try {
		link.click()
	} finally {
		link.remove()
	}
}

export type PreviewSize = 'sm' | 'md' | 'lg'
type Link = { saveData?: boolean; effectiveType?: string; downlink?: number }
export function previewSize(
	compact: boolean,
	density = window.devicePixelRatio,
	connection = (navigator as Navigator & { connection?: Link }).connection,
): PreviewSize {
	if (connection?.saveData || ['slow-2g', '2g', '3g'].includes(connection?.effectiveType ?? '')) {
		return 'sm'
	}
	// List cells are at most 48 CSS pixels. Preserve the larger image for
	// the grid and the inspector when moving between layouts.
	const constrained =
		connection?.downlink !== undefined && connection.downlink > 0 && connection.downlink <= 1
	if (compact) return density > 2 && !constrained ? 'md' : 'sm'
	if (constrained) return 'md'
	return 'lg'
}

// v3 size extends the v81 operation (its query type is never). Always use
// the authenticated generated client and the original typed operation path.
// The private preview validates on every HTTP cache reuse.
export async function preview(
	session: Session,
	id: number,
	signal: AbortSignal,
	size: PreviewSize | 'xl' = previewSize(false),
) {
	const options = { path: { file: id }, signal, parseAs: 'blob' as const, cache: 'no-cache' as const }
	if (size === 'sm') {
		return (await drivePreview({ ...options, client: session.client })).data
	}
	const url: DrivePreviewData['url'] = '/drive/files/{file}/preview'
	const result = await session.client.get<DrivePreviewResponses, DrivePreviewErrors, true>({
		...options,
		url,
		query: { size },
		throwOnError: true,
	})
	return result.data
}

export async function previewSet(session: Session, ids: number[], signal: AbortSignal, size: PreviewSize) {
	guard(session, signal)
	const { data } = await session.client.get<{ 200: FormData }, DrivePreviewErrors, true>({
		url: '/drive/previews',
		query: { size, ids: [...ids].sort((a, b) => a - b).join(',') },
		signal,
		parseAs: 'formData',
		cache: 'no-cache',
		throwOnError: true,
	})
	guard(session, signal)
	return data
}
