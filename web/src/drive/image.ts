import { isCameraPhoto } from '../core/cameraPhoto'
import { keepAnimatedOriginal } from '../core/animatedImage'
import { imageInput } from './model'
export const isBitmap = (file: File) => file.type === 'image/bmp'
export type ImageChoice = { webp: boolean; quality: number; longSide: number; bmpPixelLimit?: number }
export async function encode(file: File, choice: ImageChoice, signal: AbortSignal) {
	const bitmapLimit = isBitmap(file) ? choice.bmpPixelLimit : undefined
	if ((!choice.webp && !bitmapLimit) || !imageInput(file)) return file
	signal.throwIfAborted()
	if ((await isCameraPhoto(file)) || (await keepAnimatedOriginal(file))) return file
	signal.throwIfAborted()
	const bitmap = await createImageBitmap(file)
	try {
		signal.throwIfAborted()
		if (bitmapLimit && bitmap.width * bitmap.height > bitmapLimit)
			throw new Error('Image size exceeds the conversion limit')
		const canvas = document.createElement('canvas')
		try {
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
			canvas.width = 1
			canvas.height = 1
		}
	} finally {
		bitmap.close()
	}
}
