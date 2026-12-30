import { keepAnimatedOriginal } from '../core/animatedImage'

export type Crop = { left: number; top: number; side: number }
export function square(width: number, height: number, x: number, y: number, zoom: number): Crop {
	if (!(width > 0 && height > 0 && x >= 0 && x <= 100 && y >= 0 && y <= 100 && zoom >= 1 && zoom <= 4))
		throw new Error('Invalid crop')
	const side = Math.min(width, height) / zoom
	return { side, left: ((width - side) * x) / 100, top: ((height - side) * y) / 100 }
}
export async function picture(
	file: File,
	img: HTMLImageElement,
	area: Crop | undefined,
	webp: boolean,
	signal: AbortSignal,
) {
	if (!area && !webp) return file
	signal.throwIfAborted()
	if (await keepAnimatedOriginal(file)) return file
	signal.throwIfAborted()
	const canvas = document.createElement('canvas')
	const width = area?.side ?? img.naturalWidth,
		height = area?.side ?? img.naturalHeight
	const scale = Math.min(1, 1024 / Math.max(width, height))
	canvas.width = Math.max(1, Math.round(width * scale))
	canvas.height = Math.max(1, Math.round(height * scale))
	const type = webp ? 'image/webp' : 'image/png'
	try {
		const ctx = canvas.getContext('2d')
		if (!ctx) throw new Error('Missing canvas')
		ctx.imageSmoothingQuality = 'high'
		ctx.drawImage(img, area?.left ?? 0, area?.top ?? 0, width, height, 0, 0, canvas.width, canvas.height)
		const data = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, type, 0.9))
		signal.throwIfAborted()
		if (!data || data.type !== type) throw new Error('Unsupported codec')
		return new File([data], webp ? 'avatar.webp' : 'avatar.png', { type })
	} finally {
		canvas.width = 1
		canvas.height = 1
	}
}
