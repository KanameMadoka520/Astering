import { compassImagesRead } from '@sdk/sdk.gen'
import type { Session } from '../core/session'
import { guard } from '../drive/service'
import { COMPASS_IMAGE_LIMITS, isCompassImageType } from './images'
import { id } from './model'

// Limit transfers across the reader, revision comparison, editor and exporter.
// Do not cache an image by file ID. Membership is specific to each space.
const queued = new Set<() => void>()
let active = 0
async function slot(signal: AbortSignal) {
	signal.throwIfAborted()
	if (active < 4) {
		active++
		return
	}
	await new Promise<void>((pass, fail) => {
		const cancel = () => {
			queued.delete(take)
			fail(signal.reason)
		}
		const take = () => {
			signal.removeEventListener('abort', cancel)
			pass()
		}
		queued.add(take)
		signal.addEventListener('abort', cancel, { once: true })
	})
}
function release() {
	const next = queued.values().next().value
	if (next) {
		queued.delete(next)
		next()
	} else active--
}
export async function readImage(session: Session, space: number, file: number, cancel: AbortSignal) {
	if (!id(space) || !id(file)) throw new Error('Invalid image reference')
	const signal = AbortSignal.any([session.signal, cancel])
	await slot(signal)
	try {
		guard(session, signal)
		const { data } = await compassImagesRead({
			client: session.client,
			path: { space, file },
			parseAs: 'blob',
			cache: 'no-cache',
			signal,
		})
		guard(session, signal)
		if (!(data instanceof Blob) || !isCompassImageType(data.type) || !data.size)
			throw new Error('Unexpected image')
		return data
	} finally {
		release()
	}
}
export async function dimensions(blob: Blob, signal: AbortSignal) {
	signal.throwIfAborted()
	const img = new Image()
	const url = URL.createObjectURL(blob)
	try {
		img.src = url
		await img.decode()
		signal.throwIfAborted()
		const { naturalHeight: height, naturalWidth: width } = img
		if (!width || !height || width * height > COMPASS_IMAGE_LIMITS.pixels) throw new Error('Invalid size')
		return { width, height }
	} finally {
		URL.revokeObjectURL(url)
	}
}
export function attachPhoto(
	session: Session,
	space: number,
	file: number,
	target: HTMLImageElement,
	failed: (reason: unknown) => void,
	ok?: () => void,
	verified?: Blob,
) {
	const life = new AbortController()
	const signal = AbortSignal.any([life.signal, session.signal])
	let url = ''
	target.decoding = 'async'
	// A removal check can already have fetched these bytes for this view.
	// Reuse only that response; never cache across accounts or spaces.
	const reading = verified ? Promise.resolve(verified) : readImage(session, space, file, signal)
	reading
		.then(async (data) => {
			guard(session, signal)
			target.src = url = URL.createObjectURL(data)
			await target.decode()
			guard(session, signal)
			ok?.()
		})
		.catch((reason: unknown) => {
			if (!signal.aborted) failed(reason)
		})
	function clear() {
		life.abort()
		if (url) {
			URL.revokeObjectURL(url)
			url = ''
		}
		target.removeAttribute('src')
	}
	signal.addEventListener('abort', clear, { once: true })
	return clear
}
