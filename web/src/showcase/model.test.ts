import { describe, it, expect } from 'vitest'
import {
	checkedState,
	display,
	fingerprint,
	normalize,
	page,
	preview,
	publicLinks,
	slugOK,
	sourcesWithRules,
	valid,
} from './model'
import { embeddedImage, remoteImage } from './images'

const slug = 'field-02'
const period = { start: '2026-03-01T16:00:00Z', end: '2026-03-02T16:00:00Z' }
const allDay = { kind: 'busy' as const, all_day: true, ...period }
const visible = {
	slug,
	timezone: 'Asia/Shanghai',
	generated_at: period.start,
	until: period.end,
	events: [allDay],
	free: [],
	projects: ['Studio'],
}
const validDraft = normalize({
	slug,
	projects: [{ id: 2, alias: 'Studio', mode: 'busy' }],
	tasks: [{ id: 8, hidden: true }],
})
describe('Public schedule', () => {
	it('starts private by default and keeps empty contact-day choices', () => {
		expect(normalize()).toMatchObject({
			projects: [],
			tasks: [],
			start_hour: 9,
			end_hour: 21,
			days: 7,
			weekdays: [1, 2, 3, 4, 5],
		})
		expect(normalize({ projects: [{ id: 1 }], weekdays: [] })).toMatchObject({
			projects: [{ id: 1, mode: 'hidden' }],
			weekdays: [],
		})
		expect(normalize({ weekdays: null }).weekdays).toEqual([])
		expect(fingerprint({ weekdays: [6, 5, 4] })).toBe(fingerprint({ weekdays: [4, 5, 6] }))
	})
	it('restricts published URLs to the slug grammar and local routes', () => {
		expect(publicLinks(slug, 'https://site.test/a')).toEqual({
			page: 'https://site.test/p/field-02',
			api: 'https://site.test/api/v2/public/field-02',
		})
		for (const s of [
			'aa',
			'May',
			'-alice',
			'role?user=b',
			'../user',
			'me/you',
			'x'.repeat(49),
			'localhost:80',
		])
			expect(slugOK(s)).toBe(false)
	})
	it('checks .81 byte and character boundaries, scopes and valid hours', () => {
		expect(valid({ ...validDraft, content: '🙂'.repeat(20000), title: '星'.repeat(100) }, true)).toBe('')
		for (const patch of [
			{ days: 0 },
			{ days: 32 },
			{ days: 1.2 },
			{ start_hour: 21 },
			{ end_hour: 25 },
			{ weekdays: [9] },
			{ title: '星'.repeat(101) },
			{ content: '🙂'.repeat(20001) },
			{ projects: Array(2).fill({ id: 1 }) },
		]) {
			expect(valid({ ...validDraft, ...patch }, true)).toBeTruthy()
		}
	})
	it('verifies save and publication responses without equating a draft with a public copy', () => {
		expect(checkedState({ draft: validDraft }, validDraft, 'save').published).toBeUndefined()
		expect(() => checkedState({ draft: validDraft }, validDraft, 'publish')).toThrow()
		expect(() =>
			checkedState({ draft: validDraft, published: { slug: 'old' } }, validDraft, 'publish'),
		).toThrow()
		expect(() => checkedState({ draft: validDraft, published: validDraft }, undefined, 'unpublish')).toThrow()
	})
	it('rejects mismatched page responses and preserves rules outside the current horizon', () => {
		expect(page(visible, slug).events.length).toBe(1)
		expect(() => page(visible, 'alice')).toThrow()
		expect(() => page({ ...visible, free: [{ start: period.end, end: period.start }] }, slug)).toThrow()
		const src = { id: 1, project_id: 2, title: 'Private' }
		const result = preview({ page: visible, sources: [src] }, validDraft)
		expect(sourcesWithRules(result.sources, validDraft)).toEqual([src, { id: 8, project_id: 0, title: '' }])
		expect(result.page).not.toHaveProperty('sources')
		expect(() => preview({ page: visible, sources: [{ ...src, project_id: 22 }] }, validDraft)).toThrow()
	})
	it('respects the exclusive end of civic all-day ranges, labels zero-duration deadlines separately', () => {
		const zh = display('zh-CN')
		expect(zh.text(allDay)).toContain('全天')
		expect(zh.text(allDay)).not.toContain('–')
		expect(zh.text({ ...period, kind: 'deadline', end: period.start })).toContain('00:00 截止')
		expect(display('en').text({ ...period, kind: 'busy' })).toContain('00:00')
	})
	it('allows only credential-free external HTTPS image hostnames, excluding local resources', () => {
		const host = 'site.example.test'
		expect(remoteImage('https://cdn.example.test/image.png#fragment', host)).toBe(
			'https://cdn.example.test/image.png',
		)
		for (const raw of [
			'http://cdn.example.test/image',
			'https://user:pass@cdn.example.test',
			'https://site.example.test/pic',
			'https://printer.local',
			'https://localhost',
			'https://127.0.0.1',
			'https://[::1]',
			'https://cdn.example.test:3000',
			'/user/settings',
			'data:image/png;base64,abc',
		])
			expect(remoteImage(raw, host)).toBeUndefined()
		expect(embeddedImage('data:image/png;base64,iVBORw0KGgoAAAAN')).toBe(true)
		expect(embeddedImage('data:image/svg+xml;base64,PHN2Zy8+')).toBe(false)
		expect(embeddedImage('data:image/png;base64,PHN2Zy8+')).toBe(false)
	})
})
