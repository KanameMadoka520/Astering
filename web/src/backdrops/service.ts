import * as sdk from '@sdk/sdk.gen'
import type { Project, Image } from '@sdk/types.gen'
import { Failure, type Session } from '../core/session'
import { type Entry, trashed } from '../drive/model'
import { invalidateDrive } from '../drive/service'
import { encode } from '../drive/image'
import { hasImage, imageId, raster, revision, sameImage, writable } from './model'

export type Source =
	| { kind: 'upload'; file: File; webp: boolean }
	| { kind: 'drive'; item: Entry }
	| { kind: 'unsplash'; image: Image }
	| { kind: 'remove' }
export type Snapshot = { project: Project; tag: string | null }
async function inspect(s: Session, id: number, signal: AbortSignal): Promise<Snapshot> {
	const { data, response } = await sdk.projectsRead({ client: s.client, path: { id }, signal })
	s.check()
	if (data.id !== id) throw new Failure(404)
	return { project: data, tag: revision(response.headers) }
}
export function snapshot(s: Session, id: number) {
	return {
		queryKey: ['background-editor', id],
		retry: false,
		gcTime: 0,
		refetchOnWindowFocus: false,
		queryFn: ({ signal }: { signal: AbortSignal }) => inspect(s, id, signal),
	}
}
export async function save(
	s: Session,
	before: Snapshot,
	source: Source,
	signal: AbortSignal,
	progress: (loaded: number, total?: number) => void,
) {
	const project = before.project.id!
	const args = { client: s.client, signal, path: { project } }
	const headers = before.tag ? { 'If-Match': before.tag } : {}
	s.check()
	if (!writable(before.project) || s.guest) throw new Failure(403)
	let file: File | undefined
	let compressed = false
	if (source.kind === 'upload') {
		if (!raster(source.file)) throw new Failure(400)
		file = await encode(source.file, { webp: source.webp, quality: 88, longSide: 2560 }, signal)
		compressed = source.webp && file !== source.file
		signal.throwIfAborted()
	}
	// Old servers have no conditional mutation support. Minimize the race
	// window there. On 3.0 the authoritative check happens under a write lock.
	if (!before.tag) {
		const after = await inspect(s, project, signal)
		if (!sameImage(after.project, before.project) || !writable(after.project)) throw new Failure(412)
	}
	s.check()
	let data: Project
	switch (source.kind) {
		case 'upload':
			data = (
				await sdk.projectsBackgroundUpload({
					...args,
					body: { background: file! },
					headers: { ...headers, 'X-Vikunja-Image-Mode': compressed ? 'webp' : 'original' },
					fetch: s.upload(progress),
				})
			).data
			break
		case 'drive':
			if (trashed(source.item)) throw new Failure(409)
			data = (
				await sdk.driveCover({
					client: s.client,
					path: { file: source.item.file_id },
					body: { project_id: project, revision: source.item.revision },
					headers,
					signal,
				})
			).data
			break
		case 'unsplash':
			if (!imageId(source.image.id)) throw new Failure(400)
			data = (await sdk.projectsBackgroundUnsplashSet({ ...args, body: source.image, headers })).data
			break
		case 'remove':
			data = (await sdk.projectsBackgroundDelete({ ...args, headers })).data
			break
	}
	s.check()
	if (data.id !== project || hasImage(data) === (source.kind === 'remove')) throw new Failure(500)
	await s.cache.cancelQueries({ queryKey: ['backdrop', project] })
	s.check()
	s.cache.setQueryData<Project[]>(['projects'], (old) =>
		old?.map((p) =>
			p.id === project
				? {
						...p,
						background_information: data.background_information,
						background_blur_hash: data.background_blur_hash,
						updated: data.updated,
					}
				: p,
		),
	)
	await refresh(s, project)
}
export async function refresh(s: Session, id: number, refetchEditor = true) {
	if (s.signal.aborted) return
	const keys = [['backdrop', id], ['projects']]
	if (refetchEditor) keys.push(['background-editor', id])
	await Promise.all([invalidateDrive(s), ...keys.map((queryKey) => s.cache.invalidateQueries({ queryKey }))])
}
export async function photo(s: Session, id: string, signal: AbortSignal, thumb = true) {
	if (!imageId(id)) throw new Failure(400)
	const get = thumb ? sdk.backgroundsUnsplashThumb : sdk.backgroundsUnsplashImage
	const { data } = await get({ client: s.client, path: { image: id }, parseAs: 'blob', signal })
	s.check()
	if (!raster(data)) throw new Failure(400)
	return data
}
