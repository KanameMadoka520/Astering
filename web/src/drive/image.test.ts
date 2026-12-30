import { afterEach, describe, expect, it, vi } from 'vitest'
import { encode } from './image'

const bmp = new File(['bmp'], 'coast.bmp', { type: 'image/bmp' })
const original = { webp: false, quality: 88, longSide: 0 }
const compass = { ...original, bmpPixelLimit: 50_000_000 }

function raster(width: number, height: number) {
	const bitmap = { width, height, close: vi.fn() }
	const decoding = vi.fn().mockResolvedValue(bitmap)
	const drawing = vi.fn()
	const canvas = {
		width: 0,
		height: 0,
		getContext: vi.fn().mockReturnValue({ drawImage: drawing }),
		toBlob: vi.fn((finish: (blob: Blob) => void) => finish(new Blob(['webp'], { type: 'image/webp' }))),
	}
	const createElement = vi.fn().mockReturnValue(canvas)
	vi.stubGlobal('createImageBitmap', decoding)
	vi.stubGlobal('document', { createElement })
	return { bitmap, decoding, drawing, canvas, createElement }
}

describe('Image upload encoding', () => {
	afterEach(() => vi.unstubAllGlobals())

	it('retains the original BMP in Drive and retains other original images in Compass', async () => {
		const { decoding } = raster(100, 50)
		const png = new File(['png'], 'coast.png', { type: 'image/png' })
		const signal = new AbortController().signal
		await expect(encode(bmp, original, signal)).resolves.toBe(bmp)
		await expect(encode(png, compass, signal)).resolves.toBe(png)
		expect(decoding).not.toHaveBeenCalled()
	})

	it('converts a Compass BMP once and retains its requested size', async () => {
		const { bitmap, decoding, drawing, canvas } = raster(100, 50)
		const file = await encode(bmp, compass, new AbortController().signal)
		expect(file.name).toBe('coast.webp')
		expect(file.type).toBe('image/webp')
		expect(decoding).toHaveBeenCalledExactlyOnceWith(bmp)
		expect(drawing).toHaveBeenCalledExactlyOnceWith(bitmap, 0, 0, 100, 50)
		expect(canvas.toBlob).toHaveBeenCalledTimes(1)
		expect(bitmap.close).toHaveBeenCalledTimes(1)
	})

	it('rejects an oversized Compass BMP before allocating a canvas', async () => {
		const { bitmap, createElement } = raster(10_000, 5_001)
		await expect(encode(bmp, compass, new AbortController().signal)).rejects.toThrow('size exceeds')
		expect(createElement).not.toHaveBeenCalled()
		expect(bitmap.close).toHaveBeenCalledTimes(1)
	})
})
