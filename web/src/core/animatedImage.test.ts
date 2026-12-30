import { afterEach, describe, expect, it, vi } from 'vitest'
import { asWebp } from '../conversations/format'
import { encode } from '../drive/image'
import { picture } from '../settings/crop'
import { keepAnimatedOriginal, rasterPreview } from './animatedImage'

function pngChunk(tag: string, data = new Uint8Array()) {
	const result = new Uint8Array(data.length + 12)
	new DataView(result.buffer).setUint32(0, data.length)
	result.set(new TextEncoder().encode(tag), 4)
	result.set(data, 8)
	return result
}
function png(animated: boolean) {
	return new File(
		[
			Uint8Array.of(137, 80, 78, 71, 13, 10, 26, 10),
			pngChunk('IHDR', new Uint8Array(13)),
			pngChunk('iCCP', new Uint8Array(128 * 1024)),
			...(animated ? [pngChunk('acTL', Uint8Array.of(0, 0, 0, 2, 0, 0, 0, 0))] : []),
			pngChunk('IDAT'),
		],
		'source.png',
		{ type: 'image/png' },
	)
}
function webp(animated: boolean) {
	return new File(
		['RIFF', Uint8Array.of(22, 0, 0, 0), 'WEBPVP8X', Uint8Array.of(10, 0, 0, 0, animated ? 2 : 16)],
		'source.webp',
		{ type: 'image/webp' },
	)
}
const gif = new File(['GIF89a'], 'source.gif', { type: 'image/gif' })
const mislabeled = new File([gif], 'source.jpg', { type: 'image/jpeg' })
const signal = new AbortController().signal
afterEach(() => vi.unstubAllGlobals())

describe('animation preservation', () => {
	it('recognizes GIF even with a JPEG label, and finds APNG and WebP control markers', async () => {
		for (const image of [gif, mislabeled, png(true), webp(true)])
			await expect(keepAnimatedOriginal(image)).resolves.toBe(true)
		for (const image of [png(false), webp(false), new Blob(['still'], { type: 'image/jpeg' })])
			await expect(keepAnimatedOriginal(image)).resolves.toBe(false)
	})

	it('preserves the source file in avatar crop, Drive conversion and Arona conversion', async () => {
		const bitmap = vi.fn()
		const create = vi.fn()
		vi.stubGlobal('createImageBitmap', bitmap)
		vi.stubGlobal('document', { createElement: create })
		for (const image of [gif, mislabeled, png(true), webp(true)]) {
			await expect(
				picture(image, {} as HTMLImageElement, { left: 0, top: 0, side: 32 }, true, signal),
			).resolves.toBe(image)
			await expect(encode(image, { webp: true, quality: 80, longSide: 64 }, signal)).resolves.toBe(image)
			await expect(asWebp(image)).resolves.toBe(image)
		}
		expect(bitmap).not.toHaveBeenCalled()
		expect(create).not.toHaveBeenCalled()
	})

	it('keeps animated previews renderable while rejecting empty or active document formats', () => {
		for (const image of [gif, png(true), webp(true)]) expect(rasterPreview(image)).toBe(true)
		expect(rasterPreview(new Blob([], { type: 'image/gif' }))).toBe(false)
		expect(rasterPreview(new Blob(['<svg/>'], { type: 'image/svg+xml' }))).toBe(false)
		expect(rasterPreview(new Blob(['<img/>'], { type: 'text/html' }))).toBe(false)
	})

	it('still converts static PNG through the existing WebP paths', async () => {
		const still = png(false)
		const drawImage = vi.fn()
		const webp = new Blob(['converted'], { type: 'image/webp' })
		vi.stubGlobal(
			'createImageBitmap',
			vi.fn(async () => ({ width: 40, height: 24, close: vi.fn() })),
		)
		vi.stubGlobal('document', {
			createElement: () => ({
				getContext: () => ({ drawImage }),
				toBlob: (finish: (blob: Blob) => void) => finish(webp),
			}),
		})
		const originalImage = { naturalWidth: 40, naturalHeight: 24 } as HTMLImageElement
		const converted = await Promise.all([
			picture(still, originalImage, { left: 0, top: 0, side: 24 }, true, signal),
			encode(still, { webp: true, quality: 80, longSide: 64 }, signal),
			asWebp(still),
		])
		expect(converted.map((file) => file.name)).toEqual(['avatar.webp', 'source.webp', 'source.webp'])
		expect(drawImage).toHaveBeenCalledTimes(3)
	})
})
