import { describe, it, expect } from 'vitest'
import {
	imageId,
	author,
	unsplash,
	revision,
	sameImage,
	hasImage,
	writable,
	brightness,
	raster,
} from './model'
import { route } from '../core/navigation.svelte'
const p = {
	id: 1,
	title: 'New lab',
	updated: '2027-01-02T03:04:05Z',
	background_information: { Type: 'upload' },
	background_blur_hash: '123',
	max_permission: 1,
}
describe('Project artwork', () => {
	it('matches only project settings paths', () => {
		expect(route(new URL('https://x.test/projects/45/settings/background')).name).toBe('background')
		for (const path of [
			'/calendar?project=1',
			'/projects/history?project=1',
			'/compass?project=1',
			'/ai?project=1',
			'/projects/45/settings/background/more',
			'/projects/0/settings/background',
		])
			expect(route(new URL('https://x.test' + path)).project).toBeNull()
	})
	it('limits author links and photo IDs to known origins and path characters', () => {
		expect(unsplash(p)).toBeUndefined()
		expect(author({ author: '@snow', author_name: 'Station' })).toMatchObject({
			name: 'Station',
			url: 'https://unsplash.com/@snow?utm_source=astering&utm_medium=referral',
		})
		for (const s of [
			'../foo',
			'https://other.invalid',
			'example?track=abc',
			'some#name',
			'',
			'@test/',
			'✦',
		]) {
			expect(author({ author: s })).toBeUndefined()
			expect(imageId(s)).toBe(false)
		}
		expect(imageId('qQh3_m-e')).toBe(true)
	})
	it('validates conditional tags and allows legacy fallback only for missing headers', () => {
		const tag = '"' + 'b'.repeat(64) + '"'
		const read = (raw?: string) => revision(new Headers(raw ? { 'x-astering-background-etag': raw } : {}))
		expect(read(tag)).toBe(tag)
		expect(read()).toBe(null)
		for (const v of ['*', 'W/' + tag, tag + ',' + tag, 'broken']) expect(() => read(v)).toThrow()
	})
	it('rejects stale image and stale destination references on legacy APIs', () => {
		expect(hasImage(p)).toBe(true)
		expect(hasImage({ ...p, background_information: null })).toBe(false)
		expect(sameImage(p, p)).toBe(true)
		for (const fields of [
			{ id: 2 },
			{ background_blur_hash: '456' },
			{ updated: 'changed' },
			{ background_information: null },
		])
			expect(sameImage(p, { ...p, ...fields })).toBe(false)
		expect(writable(p)).toBe(true)
		expect(writable({ ...p, max_permission: 0 })).toBe(false)
		expect(writable({ ...p, is_archived: true })).toBe(false)
	})
	it('restricts previews to raster formats and keeps zero brightness', () => {
		expect(brightness({ frontend_settings: { background_brightness: 0 } })).toBe(0)
		expect(brightness({ frontend_settings: { background_brightness: 620 } })).toBe(100)
		expect(brightness({ frontend_settings: { background_brightness: 'x' } })).toBe(100)
		expect(raster(new Blob(['x'], { type: 'image/webp' }))).toBe(true)
		expect(raster(new Blob(['x'], { type: 'image/svg+xml' }))).toBe(false)
		expect(raster(new Blob([], { type: 'image/jpeg' }))).toBe(false)
	})
})
