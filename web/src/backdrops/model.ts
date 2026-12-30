import type { Project, UserGeneralSettings } from '@sdk/types.gen'
import { frontend } from '../settings/preferred'

export function brightness(s?: UserGeneralSettings) {
	const value = frontend(s).background_brightness
	return typeof value === 'number' && Number.isFinite(value) ? Math.max(0, Math.min(100, value)) : 100
}
export function hasImage(p: Project) {
	const info = p.background_information
	return !!p.id && p.id > 0 && !!info && typeof info === 'object' && !Array.isArray(info)
}
export function unsplash(p: Project) {
	if (hasImage(p)) return author(p.background_information)
}
export function author(data: unknown) {
	if (!data || typeof data !== 'object') return
	const info = data as Record<string, unknown>
	if (typeof info.author !== 'string') return
	const author = info.author.replace(/^@/, '')
	if (!/^[A-Za-z0-9_-]{1,120}$/.test(author)) return
	const name = (typeof info.author_name === 'string' && info.author_name.trim()) || author
	return { name, url: 'https://unsplash.com/@' + author + '?utm_source=astering&utm_medium=referral' }
}
export function writable(p: Project) {
	return !!p.id && p.id > 0 && !p.is_archived && (p.max_permission === 1 || p.max_permission === 2)
}
export function sameImage(a: Project, b: Project) {
	if (!a.id || a.id !== b.id || hasImage(a) !== hasImage(b)) return false
	return !hasImage(a) || (a.updated === b.updated && a.background_blur_hash === b.background_blur_hash)
}
export function raster(data: unknown): data is Blob {
	return data instanceof Blob && data.size > 0 && /^image\/(?:a?png|jpe?g|bmp|gif|webp)$/i.test(data.type)
}
export const imageId = (id: unknown): id is string =>
	typeof id === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(id)
export function revision(headers: Headers) {
	const tag = headers.get('X-Astering-Background-ETag')
	if (tag === null) return null
	if (!/^"[0-9a-f]{64}"$/i.test(tag)) throw new TypeError('Invalid background version')
	return tag
}
