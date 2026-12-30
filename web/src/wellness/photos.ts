import { keepAnimatedOriginal } from '../core/animatedImage'

const maximum = 2 * 1024 * 1024
export async function preparePicture(file: File, signal: AbortSignal) {
	signal.throwIfAborted()
	if (file.size > 24 * 1024 * 1024) throw new RangeError()
	if (await keepAnimatedOriginal(file)) {
		if (file.size > maximum) throw new RangeError()
		signal.throwIfAborted()
		return file
	}
	if (file.type && !/^image\/(jpe?g|png|webp|avif|heic|heif|bmp)$/i.test(file.type)) throw new TypeError()
	// Resize and orient before upload. Limit peak canvas size on phones.
	const bitmap = await createImageBitmap(file)
	const canvas = document.createElement('canvas')
	try {
		signal.throwIfAborted()
		const scale = Math.min(1, 1600 / Math.max(bitmap.width, bitmap.height))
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
			if (image && image.size <= maximum) return image
		}
		throw new RangeError()
	} finally {
		bitmap.close()
		canvas.width = canvas.height = 0
	}
}
export function encodePicture(photo: Blob) {
	return new Promise<string>((resolve, reject) => {
		const reader = new FileReader()
		reader.onload = () => resolve(String(reader.result).split(',', 2)[1])
		reader.onerror = reader.onabort = () => reject(new Error())
		reader.readAsDataURL(photo)
	})
}
