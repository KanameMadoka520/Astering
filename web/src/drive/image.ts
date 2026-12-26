import { imageInput } from './model'
export type ImageChoice = { webp: boolean; quality: number; longSide: number }
export async function encode(file: File, choice: ImageChoice, signal: AbortSignal) {
	if (!choice.webp || !imageInput(file)) return file
	signal.throwIfAborted()
	const bitmap = await createImageBitmap(file)
	const canvas = document.createElement('canvas')
	try {
		signal.throwIfAborted()
		const scale = choice.longSide ? Math.min(1, choice.longSide / Math.max(bitmap.width, bitmap.height)) : 1
		canvas.width = Math.max(1, Math.round(bitmap.width * scale))
		canvas.height = Math.max(1, Math.round(bitmap.height * scale))
		const context = canvas.getContext('2d')
		if (!context) throw new Error('Conversion unavailable')
		context.drawImage(bitmap, 0, 0, canvas.width, canvas.height)
		const blob = await new Promise<Blob | null>((resolve) =>
			canvas.toBlob(resolve, 'image/webp', choice.quality / 100),
		)
		signal.throwIfAborted()
		if (!blob || blob.type !== 'image/webp') throw new Error('Conversion unavailable')
		return new File([blob], file.name.replace(/\.[^.]*$/, '') + '.webp', { type: blob.type })
	} finally {
		bitmap.close()
		canvas.width = 1
		canvas.height = 1
	}
}
