import { convertCameraPhoto } from '@sdk/sdk.gen'
import { isCameraPhoto, maxPhotoBytes, photoLimitText, photoReadError } from './cameraPhoto'
import type { Session } from './session'

class ConversionFailed extends Error {}

export function photoFailure(error: unknown, zh: boolean) {
	if (error instanceof RangeError) return photoLimitText(zh)
	if (error instanceof ConversionFailed)
		return zh
			? '本站未能转换这张 HEIC / HEIF 照片。请重试，或选择 JPEG 图片。'
			: 'This site could not convert the HEIC / HEIF photo. Try again or choose a JPEG.'
	return photoReadError(zh)
}

// Both local and server conversions produce a browser-readable static JPEG.
// Animated formats are handled separately by callers and never flattened here.
export async function resizedJpeg(file: Blob, edge: number, signal: AbortSignal) {
	signal.throwIfAborted()
	const bitmap = await createImageBitmap(file)
	const canvas = document.createElement('canvas')
	try {
		signal.throwIfAborted()
		if (!bitmap.width || !bitmap.height) throw new TypeError()
		const scale = Math.min(1, edge / Math.max(bitmap.width, bitmap.height))
		canvas.width = Math.max(1, Math.round(bitmap.width * scale))
		canvas.height = Math.max(1, Math.round(bitmap.height * scale))
		const ctx = canvas.getContext('2d', { alpha: false })
		if (!ctx) throw new Error()
		ctx.fillStyle = '#fff'
		ctx.fillRect(0, 0, canvas.width, canvas.height)
		ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height)
		for (const quality of [0.91, 0.78, 0.62]) {
			const image = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/jpeg', quality))
			signal.throwIfAborted()
			if (image?.type === 'image/jpeg' && image.size && (image.size <= 2 * 1024 * 1024 || quality === 0.62))
				return image
		}
		throw new TypeError()
	} finally {
		bitmap.close()
		canvas.width = canvas.height = 0
	}
}

export async function cameraPreview(session: Session, file: File, lifetime: AbortSignal, edge: number) {
	const signal = AbortSignal.any([lifetime, session.signal])
	signal.throwIfAborted()
	if (file.size > maxPhotoBytes) throw new RangeError()
	const camera = await isCameraPhoto(file)
	signal.throwIfAborted()
	if (!camera) return file
	let jpeg: Blob
	try {
		jpeg = await resizedJpeg(file.slice(0, file.size, 'image/heic'), edge, signal)
	} catch {
		signal.throwIfAborted()
		session.check()
		try {
			const { data } = await convertCameraPhoto({
				client: session.client,
				body: { file },
				query: { max_edge: edge },
				signal,
				parseAs: 'blob',
			})
			signal.throwIfAborted()
			session.check()
			if (!(data instanceof Blob) || data.type !== 'image/jpeg' || !data.size || data.size > maxPhotoBytes)
				throw new TypeError()
			const header = new Uint8Array(await data.slice(0, 3).arrayBuffer())
			if (header[0] !== 255 || header[1] !== 216 || header[2] !== 255) throw new TypeError()
			// The server generated this exact preview size. Reuse its JPEG.
			jpeg = data
		} catch {
			signal.throwIfAborted()
			throw new ConversionFailed()
		}
	}
	signal.throwIfAborted()
	return new File([jpeg], file.name.replace(/\.[^.]*$/, '') + '.jpg', { type: 'image/jpeg' })
}

// Existing attachments retain their original bytes for downloads. Only a
// signature-checked JPEG copy is passed to the image element for HEIC.
export async function savedCameraPreview(session: Session, blob: Blob, name: string, signal: AbortSignal) {
	const original = new File([blob], name, { type: blob.type })
	const photo = await cameraPreview(session, original, signal, 4096)
	if (photo === original) throw new TypeError()
	return photo
}
