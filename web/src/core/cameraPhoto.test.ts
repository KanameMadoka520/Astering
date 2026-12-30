import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Session } from './session'
import { cameraHint, isCameraPhoto, maxPhotoBytes, oversizedPhoto } from './cameraPhoto'
import { cameraPreview, savedCameraPreview, photoFailure } from './photoPreview'
import { preparePicture } from '../wellness/photos'
import { encode } from '../drive/image'
import { batch } from '../conversations/transfers'

const convert = vi.hoisted(() => vi.fn())
vi.mock('@sdk/sdk.gen', () => ({ convertCameraPhoto: convert }))

function box(brands = 'heic0000mif1', type = '', name = 'img.HEIC') {
	return new File([new Uint8Array([0, 0, 0, 8 + brands.length]), 'ftyp' + brands], name, { type })
}
const jpeg = new Blob([new Uint8Array([0xff, 0xd8, 0xff, 0xe0])], { type: 'image/jpeg' })
const session = (controller = new AbortController()) =>
	({ client: {}, check: vi.fn(), signal: controller.signal }) as unknown as Session
const signal = new AbortController().signal
const sized = (file: File, bytes: number) => Object.defineProperty(file, 'size', { value: bytes })

function canvas() {
	const bitmap = { width: 4000, height: 3000, close: vi.fn() }
	const decode = vi.fn().mockResolvedValue(bitmap)
	const drawImage = vi.fn()
	const createElement = vi.fn(() => ({
		getContext: () => ({ drawImage, fillRect: vi.fn() }),
		toBlob: (done: (blob: Blob) => void) => done(jpeg),
	}))
	vi.stubGlobal('createImageBitmap', decode)
	vi.stubGlobal('document', { createElement })
	return { bitmap, decode, drawImage }
}

afterEach(() => {
	vi.unstubAllGlobals()
	convert.mockReset()
})

describe('HEIC and HEIF camera stills', () => {
	it('sniffs the leading ISO box including compatible brands and the mif3 codec field', async () => {
		for (const brands of ['heic0000', 'heif0000', 'mif10000heix', 'miaf0000heic', 'mif3heic', 'mif20000'])
			expect(await isCameraPhoto(box(brands))).toBe(true)
		const extended = new Blob([
			new Uint8Array([0, 0, 0, 1]),
			'ftyp',
			new Uint8Array([0, 0, 0, 0, 0, 0, 0, 24]),
			'heix0000',
		])
		expect(await isCameraPhoto(extended)).toBe(true)
		expect(cameraHint('', 'IMG.HEIF')).toBe(true)
		expect(cameraHint('application/pdf', 'document.heic')).toBe(false)
	})
	it('excludes fake camera declarations, movies, sequence, truncated and AVIF boxes', async () => {
		for (const brands of [
			'avif0000mif1',
			'mif10000avif',
			'heic0000msf1',
			'heic0000mp41',
			'testheic',
			'heic0',
			'mif3av01mif1',
		])
			expect(await isCameraPhoto(box(brands, 'image/heic'))).toBe(false)
		expect(await isCameraPhoto(box().slice(0, 16))).toBe(false)
		const fake = new File(['This is a document'], 'wrong.heic', { type: 'image/heic' })
		expect(await cameraPreview(session(), fake, signal, 1600)).toBe(fake)
		await expect(preparePicture(session(), fake, signal)).rejects.toThrow()
		await expect(savedCameraPreview(session(), fake, fake.name, signal)).rejects.toThrow()
		expect(convert).not.toHaveBeenCalled()
	})
	it('uses native decoding first even if the MIME or extension is wrong', async () => {
		const { bitmap, drawImage } = canvas()
		const photo = await preparePicture(
			session(),
			box('heix0000', 'application/octet-stream', 'shot.txt'),
			signal,
		)
		expect(photo.type).toBe('image/jpeg')
		expect(drawImage).toHaveBeenCalledWith(bitmap, 0, 0, 1600, 1200)
		expect(bitmap.close).toHaveBeenCalledOnce()
		expect(convert).not.toHaveBeenCalled()
	})
	it.each(['', 'image/jpeg', 'image/gif', 'application/octet-stream'])(
		'requests a single right-sized JPEG in the same session when type is %j',
		async (type) => {
			const account = session()
			const { decode, drawImage } = canvas()
			decode.mockRejectedValueOnce(new Error())
			const file = box('mif10000heic', type, 'camera')
			convert.mockResolvedValue({ data: jpeg })
			const photo = await preparePicture(account, file, signal)
			expect(photo).toMatchObject({ name: 'camera.jpg', type: 'image/jpeg' })
			expect(convert).toHaveBeenCalledExactlyOnceWith({
				client: account.client,
				body: { file },
				query: { max_edge: 1600 },
				signal: expect.any(AbortSignal),
				parseAs: 'blob',
			})
			expect(decode).toHaveBeenCalledOnce()
			expect(drawImage).not.toHaveBeenCalled()
			expect(await photo.arrayBuffer()).toEqual(await jpeg.arrayBuffer())
		},
	)
	it('can use an authenticated JPEG when native bitmap creation is unavailable', async () => {
		vi.stubGlobal('createImageBitmap', undefined)
		convert.mockResolvedValue({ data: jpeg })
		const photo = await cameraPreview(session(), box(), signal, 2048)
		expect(photo.type).toBe('image/jpeg')
		expect(await photo.arrayBuffer()).toEqual(await jpeg.arrayBuffer())
	})
	it('does not contact the server after cancelling a native decode or changing accounts', async () => {
		const controller = new AbortController()
		vi.stubGlobal('createImageBitmap', async () => {
			controller.abort()
			throw new Error()
		})
		await expect(preparePicture(session(controller), box(), signal)).rejects.toMatchObject({
			name: 'AbortError',
		})
		expect(convert).not.toHaveBeenCalled()
	})
	it('rejects stale fallback responses after the consumer closes', async () => {
		const controller = new AbortController()
		convert.mockImplementation(async () => {
			controller.abort()
			return { data: jpeg }
		})
		await expect(cameraPreview(session(), box(), controller.signal, 4096)).rejects.toMatchObject({
			name: 'AbortError',
		})
	})
	it('reports actionable errors for failed or non-JPEG server conversions without exposing server messages', async () => {
		convert
			.mockRejectedValueOnce(new Error('private data'))
			.mockResolvedValueOnce({ data: new Blob(['<html>'], { type: 'image/jpeg' }) })
		for (const zh of [true, false]) {
			const error = await preparePicture(session(), box(), signal).catch((e) => e)
			expect(error).toBeInstanceOf(Error)
			expect(photoFailure(error, zh)).toContain(zh ? '本站未能转换' : 'could not convert')
			expect(photoFailure(error, zh)).not.toContain('private data')
		}
	})
	it('keeps animated originals through 30 MiB and limits photos before conversion', async () => {
		const decode = vi.fn()
		vi.stubGlobal('createImageBitmap', decode)
		const image = sized(new File(['GIF89a'], 'meal.gif', { type: 'image/gif' }), maxPhotoBytes)
		expect(await preparePicture(session(), image, signal)).toBe(image)
		const over = sized(box(), maxPhotoBytes + 1)
		await expect(preparePicture(session(), over, signal)).rejects.toThrow(RangeError)
		expect(await oversizedPhoto(over)).toBe(true)
		const pdf = sized(new File(['%PDF-1.6'], 'file.pdf'), 32 * 1024 * 1024)
		expect(await oversizedPhoto(pdf)).toBe(false)
		expect(
			batch([image, sized(box('heic0000', 'image/heic'), maxPhotoBytes + 1), pdf]).map((row) => row.phase),
		).toEqual(['ready', 'invalid', 'ready'])
		expect(convert).not.toHaveBeenCalled()
		expect(decode).not.toHaveBeenCalled()
	})
	it('leaves direct uploads intact even when a HEIC is mislabeled as JPEG in a WebP batch', async () => {
		const fakeJpeg = box('heic0000', 'image/jpeg')
		expect(await encode(fakeJpeg, { webp: true, quality: 80, longSide: 640 }, signal)).toBe(fakeJpeg)
		expect(convert).not.toHaveBeenCalled()
	})
})
