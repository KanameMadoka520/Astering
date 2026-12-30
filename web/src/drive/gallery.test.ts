import { afterEach, describe, expect, it, vi } from 'vitest'
import { canPreview, entry, kindOf } from './model'
import { holdToSelect } from './hold'
import { canOpen, focusOffset, imageBytes } from './original'

const photo = (mime: string, size: number) =>
	entry({
		file_id: 7,
		revision: 1,
		file: { id: 7, name: 'untrusted.svg', mime, size },
	})
describe('Original raster photos', () => {
	it.each([
		['image/webp', 'RIFF0000WEBPVP8 '],
		['image/jpeg', 'ÿØÿ'],
		['image/png', '\x89PNG\r\n\x1a\n'],
		['image/gif', 'GIF89a'],
		['image/bmp', 'BM'],
	])('retains the original bytes with a matching %s signature', async (mime, header) => {
		const bytes = Uint8Array.from(header, (v) => v.charCodeAt(0))
		const blob = new Blob([bytes], { type: 'application/octet-stream' })
		const image = await imageBytes(blob, photo(mime, bytes.length))
		expect(image.type).toBe(mime)
		expect(new Uint8Array(await image.arrayBuffer())).toEqual(bytes)
	})
	it('refuses non-raster, mismatched and partial responses and files being purged', async () => {
		const data = new Blob(['<svg/>'], { type: 'image/png' })
		expect(canOpen(photo('image/svg+xml', 6))).toBe(false)
		expect(canOpen({ ...photo('image/png', 6), purging: true })).toBe(false)
		await expect(imageBytes(data, photo('image/png', 6))).rejects.toThrow()
		await expect(imageBytes(new Blob(['GIF89a']), photo('image/jpeg', 6))).rejects.toThrow()
		await expect(imageBytes(new Blob(['GIF89a']), photo('image/gif', 7))).rejects.toThrow()
		await expect(imageBytes(new Blob(), photo('image/gif', 0))).rejects.toThrow()
	})
	it('offers camera previews while keeping originals out of raster elements', () => {
		for (const type of ['image/heic', 'image/heif']) {
			const image = photo(type, 12)
			expect(canPreview(image)).toBe(true)
			expect(canOpen(image)).toBe(false)
			expect(canPreview({ ...image, purging: true })).toBe(false)
		}
		const older = photo('application/octet-stream', 12)
		older.file.name = 'CAMERA.HEIC'
		expect(canPreview(older)).toBe(true)
		expect(kindOf(older)).toBe('IMG')
		expect(canOpen(older)).toBe(false)
	})
	it('anchors zoom on the tapped image pixel within the available pan range', () => {
		expect(focusOffset(160, 320, 320, 1440)).toBe(560)
		expect(focusOffset(240, 320, 320, 1440)).toBe(920)
		expect(focusOffset(0, 480, 250, 880)).toBe(0)
		expect(focusOffset(480, 480, 250, 880)).toBe(400)
		expect(focusOffset(100, 480, 480, 320)).toBe(0)
	})
})

const touch = (delta = 0, type = 'touch') =>
	({
		pointerId: 1,
		isPrimary: true,
		button: 0,
		pointerType: type,
		clientX: 40 + delta,
		clientY: 100,
	}) as PointerEvent
describe('Long touch selection', () => {
	afterEach(() => vi.useRealTimers())
	it('selects once and consumes only the click produced by that long touch', () => {
		vi.useFakeTimers()
		const hold = holdToSelect(),
			select = vi.fn(() => true)
		hold.start(touch(), 7, select)
		hold.move(touch(5))
		vi.advanceTimersByTime(450)
		expect(select).not.toHaveBeenCalled()
		vi.advanceTimersByTime(50)
		hold.cancel()
		expect(select).toHaveBeenCalledTimes(1)
		expect(hold.consume({ detail: 1 } as MouseEvent, 7)).toBe(true)
		expect(hold.consume({ detail: 1 } as MouseEvent, 7)).toBe(false)
	})
	it('allows keyboard activation, scroll, quick taps, mouse and second contacts', () => {
		vi.useFakeTimers()
		const hold = holdToSelect(),
			select = vi.fn(() => true)
		hold.start(touch(), 7, select)
		hold.move(touch(10))
		vi.advanceTimersByTime(500)
		hold.start(touch(), 7, select)
		hold.cancel()
		vi.advanceTimersByTime(500)
		hold.start(touch(0, 'mouse'), 7, select)
		vi.advanceTimersByTime(500)
		hold.start(touch(), 7, select)
		hold.start({ ...touch(), isPrimary: false } as PointerEvent, 8, select)
		vi.advanceTimersByTime(500)
		expect(select).not.toHaveBeenCalled()
		hold.start(touch(), 7, select)
		vi.advanceTimersByTime(500)
		expect(hold.consume({ detail: 0 } as MouseEvent, 7)).toBe(false)
	})
	it('blocks the click retargeted to a new toolbar, leaving subsequent taps intact', () => {
		vi.useFakeTimers()
		const area = new EventTarget() as HTMLElement
		const hold = holdToSelect()
		const detach = hold.capture(area)
		const select = () => {
			hold.start(touch(), 7, () => true)
			vi.advanceTimersByTime(500)
			hold.cancel()
		}
		const click = () =>
			area.dispatchEvent(Object.assign(new Event('click', { cancelable: true }), { detail: 1 }))
		select()
		expect(click()).toBe(false)
		expect(click()).toBe(true)
		select()
		area.dispatchEvent(new Event('pointerdown'))
		expect(click()).toBe(true)
		detach()
	})
})
