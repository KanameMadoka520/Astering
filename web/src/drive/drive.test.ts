import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { driveUpload } from '@sdk/sdk.gen'
import {
	batchBody,
	pageNumber,
	suggestions,
	boundedText,
	batchEntries,
	criteria,
	entry,
	failure,
	explain,
	formatDate,
	locationFor,
	originLabel,
	originLink,
	sourceCaption,
	pathFor,
	receipt,
	safeName,
	size,
	toQuery,
	trashed,
} from './model'
import { inspect, perform, type Result } from './batch'

const example = entry({
	file_id: 21,
	revision: 7,
	file: { id: 21, name: '河口图片.webp' },
	category: '航拍',
	pinned: true,
})
describe('Drive references and snapshots', () => {
	it('keeps staging reversible without rewriting upload provenance', () => {
		const staged = entry({ ...example, origin_kind: 'task', temporary: true, origin_title: '现场', origin_url: '/tasks/73' })
		expect(batchBody(staged, 'unstage', '')).toEqual({ ...batchBody(example, 'pin', ''), temporary: false })
		expect(batchBody(staged, 'unpin', '')).not.toHaveProperty('temporary')
		expect(sourceCaption(staged, true)).toBe('来自任务附件 · 现场')
		expect(originLink(staged)).toBe('/tasks/73')
		expect(originLink({ ...staged, origin_url: '//example.test/tasks/73' })).toBeUndefined()
	})
	it('does not present a current link as the first upload for historical files', () => {
		const before = entry({ ...example, origin_kind: 'unknown', current_areas: ['task', 'chat'] })
		expect(sourceCaption(before, true)).toBe('现用 · 任务附件、阿罗娜对话')
		expect(originLabel(before, true)).toBe('历史来源未记录')
		expect(sourceCaption({ ...before, current_areas: [] }, false)).toContain('unknown')
	})
	it('shows meal photo provenance and links only to a valid journal destination', () => {
		const origin_url = '/wellness?day=2024-02-29&entry=21'
		const photo = entry({ ...example, origin_kind: 'wellness', origin_url })
		expect(sourceCaption(photo, true)).toBe('来自休养生息')
		expect(sourceCaption({ ...photo, origin_kind: 'unknown', current_areas: ['wellness'] }, false))
			.toBe('Used in · Wellness')
		expect(originLink(photo)).toBe(origin_url)
		expect(locationFor({ kind: 'wellness', url: origin_url })).toBe(origin_url)
		expect(locationFor({ kind: 'wellness', url: origin_url, restricted: true })).toBeUndefined()
		for (const url of [
			'//other.test' + origin_url,
			origin_url + '#redirect',
			origin_url + '&entry=22',
			origin_url + '\n',
			'/wellness?day=2023-02-29&entry=21',
			'/wellness?day=2024-02-29&entry=9007199254740992',
			'/tasks/42',
		]) {
			expect(locationFor({ kind: 'wellness', url })).toBeUndefined()
		}
	})
	it('scopes unused and temporary queries and restores project drill-downs', () => {
		const parse = (s: string) => criteria(new URLSearchParams(s))
		expect(toQuery(parse('view=orphan&type=archive&page=2'))).toMatchObject({ orphan: true, file_type: 'archive', page: 2 })
		expect(toQuery(parse('view=temporary&type=audio'))).toMatchObject({ temporary: true, file_type: 'audio' })
		expect(pathFor(parse('view=team&project=3&file=10&page=5'))).toBe('/drive?view=team&project=3&file=10&page=5')
		expect(pathFor(parse('view=temporary&project=3&type=__proto__'))).toBe('/drive?view=temporary')
		expect(toQuery(parse('view=orphan&type=image&origin=wellness&page=2'))).toMatchObject({
			orphan: true, file_type: 'image', origin: 'wellness', page: 2,
		})
		expect(pathFor(parse('type=image&origin=wellness'))).toBe('/drive?type=image&origin=wellness')
		expect(pathFor(parse('origin=__proto__'))).toBe('/drive')
		expect(toQuery(parse('origin=wellness&file=3'))).toEqual({ file_id: 3, trash: false })
	})
	it('separates remote storage outages from missing files and ambiguous writes', () => {
		const key = failure({ status: 503, detail: 'drive_storage_unavailable' })
		expect(key).toBe('drive_storage_unavailable')
		expect(explain(key, 'zh-CN')).toContain('刷新')
		expect(explain(key, 'en')).toContain('temporarily')
		expect(failure({ status: 404 })).toBe('drive_missing')
		expect(failure({ status: 503 })).toBe('unknown')
	})
	it('excludes unsigned identities and malformed or duplicated selection data', () => {
		expect(() => entry({ ...example, file_id: Number.MAX_SAFE_INTEGER + 1 })).toThrow()
		expect(() => entry({ ...example, revision: 0 })).toThrow()
		expect(() => entry({ ...example, file_id: 1 })).toThrow()
		expect(() => batchEntries([example, example])).toThrow()
		expect(() =>
			batchEntries(
				Array.from({ length: 61 }, (_, i) => entry({ file_id: i + 1, revision: 1, file: { name: 'ok' } })),
			),
		).toThrow()
		const snapshots = batchEntries([example])
		snapshots[0].file.name = 'renamed'
		expect(example.file.name).toBe('河口图片.webp')
	})
	it('keeps edits scoped, unpin safe and deletion unconfirmed', () => {
		expect(batchBody(example, 'unpin', '')).toMatchObject({
			name: example.file.name,
			pinned: false,
			category: example.category,
			revision: 7,
			action: 'edit',
		})
		expect(batchBody(example, 'category', ' x ')).toMatchObject({ pinned: true, category: 'x' })
		expect(batchBody(example, 'trash', '')).toMatchObject({ action: 'trash', confirm: false, revision: 7 })
		expect(() => batchBody({ ...example, purging: true }, 'restore', '')).toThrow()
		expect(() => batchBody({ ...example, trashed_at: '2025-01-01' }, 'pin', '')).toThrow()
		expect(trashed({ ...example, trashed_at: '0001-01-01T00:00:00Z' })).toBe(false)
	})
	it('restricts usage destinations and neutralizes paths, controls and bidi overrides', () => {
		expect(locationFor({ url: '/tasks/53' })).toBe('/tasks/53')
		expect(locationFor({ url: '/tasks/53', restricted: true })).toBeUndefined()
		for (const url of [
			'//example.org',
			'/tasks/4#hidden',
			'javascript:alert(0)',
			'/tasks/%2f%2fother',
			'/projects/33?admin',
		])
			expect(locationFor({ url })).toBeUndefined()
		expect(safeName('a\u202Eb\\c/d.txt')).toBe('a_b_c_d.txt')
		expect(safeName('..')).toBe('file')
	})
	it('round trips a filtered route and serializes direct lookups separately', () => {
		const parsed = criteria(new URLSearchParams('search=海%26岸&show=trash&page=3&category=归档'))
		expect(toQuery(parsed)).toEqual({
			page: 3,
			search: '海&岸',
			category: '归档',
			trash: true,
			pinned: false,
			images: false,
		})
		expect(criteria(new URL(pathFor(parsed), 'https://local.test').searchParams)).toEqual(parsed)
		expect(toQuery({ ...parsed, file: 21 })).toEqual({ file_id: 21, trash: true })
		expect(criteria(new URLSearchParams('page=-8&file=0')).page).toBe(1)
	})
	it('formats sizes and account timezone without exposing zero dates', () => {
		expect(size(1300)).toEqual('1.3 KiB')
		expect(size(undefined)).toBe('—')
		expect(formatDate('0001-01-01', 'en', 'GMT')).toBe('—')
		expect(formatDate('2026-03-04T20:00:00Z', 'zh-CN', 'Asia/Shanghai')).toBe('2026/03/05')
	})
	it('interprets a per-file HTTP 201 failure without reporting a successful attachment', () => {
		const file = { id: 9, task_id: 17, file: example.file }
		expect(receipt({ success: [file] }, 17)).toEqual({ attachment: file })
		expect(receipt({ success: [file] }, 19)).toEqual({ error: 'unknown' })
		expect(receipt({ success: [file, file] }, 17)).toEqual({ error: 'unknown' })
		expect(receipt({ success: [], errors: [{ code: 4012 }] }, 17)).toEqual({ error: 'tooLarge' })
		expect(receipt({ success: [file], errors: [{ code: 4012 }] }, 17)).toEqual({ error: 'unknown' })
		expect(failure({ status: 409, detail: 'drive_changed' })).toBe('drive_changed')
		expect(failure({ status: 502 })).toBe('unknown')
	})
})

describe('Completed SDK request boundary', () => {
	const origin = 'https://lab.invalid'
	let platform: typeof import('../core/session')
	beforeAll(async () => {
		vi.stubGlobal('location', new URL(origin))
		platform = await import('../core/session')
	})
	afterEach(() => {
		vi.unstubAllGlobals()
	})
	const open = () =>
		new platform.Session('lab.' + btoa(JSON.stringify({ id: 42, sid: 'one' })) + '.test', () => {})
	it('allows only exact same-origin SDK multipart mutations', () => {
		const form = new FormData()
		form.append('file', 'test')
		const valid = (path: string, method = 'POST', data: FormData | string = form) =>
			platform.isUploadRequest(new Request(path, { method, body: data }))
		const root = origin + '/api/v2/'
		expect(valid(root + 'drive/files')).toBe(true)
		expect(valid(root + 'tasks/12/attachments')).toBe(true)
		expect(valid(root + 'wellness/photo-uploads')).toBe(true)
		expect(valid(root + 'wellness/photo-uploads?other=1')).toBe(false)
		expect(valid(root + 'wellness/photo-uploads/', 'POST')).toBe(false)
		expect(valid(root + 'wellness/photo-uploads', 'PUT')).toBe(false)
		expect(valid(root + 'wellness/photo-uploads', 'POST', 'plain')).toBe(false)
		expect(valid('https://lab.invalid.other/api/v2/wellness/photo-uploads')).toBe(false)
		expect(valid(root + 'projects/22/backgrounds/upload', 'PUT')).toBe(true)
		const conditional = (tag: string, path = 'projects/22/backgrounds/upload') =>
			platform.isUploadRequest(
				new Request(root + path, { method: 'PUT', body: form, headers: { 'If-Match': tag } }),
			)
		const revision = '"' + 'a'.repeat(64) + '"'
		expect(conditional(revision)).toBe(true)
		expect(conditional(revision, 'user/settings/avatar')).toBe(false)
		expect(conditional('*')).toBe(false)
		expect(conditional('invalid')).toBe(false)
		for (const path of [
			'projects/0/backgrounds/upload',
			'projects/22/backgrounds/upload?x',
			'projects/22/backgrounds/upload/',
			'projects/22%2Fbackgrounds/upload',
			'projects/22/backgrounds/upload/x',
			'projects/22/background',
		])
			expect(valid(root + path, 'PUT')).toBe(false)
		expect(valid('https://lab.invalid.other/api/v2/projects/2/backgrounds/upload', 'PUT')).toBe(false)
		expect(valid(root + 'projects/2/backgrounds/upload', 'POST')).toBe(false)
		expect(valid(root + 'projects/2/backgrounds/upload', 'PUT', 'plain')).toBe(false)
		expect(valid(root + 'user/settings/avatar', 'PUT')).toBe(true)
		expect(valid(root + 'user/settings/avatar', 'POST')).toBe(false)
		expect(valid(root + 'user/settings/avatar?x', 'PUT')).toBe(false)
		for (const path of [
			'drive/files?x',
			'drive/files/',
			'tasks/0/attachments',
			'tasks//attachments',
			'tasks/4%2Fattachments',
			'tasks/1/attachments/2',
		])
			expect(valid(root + path)).toBe(false)
		expect(valid(root + 'drive/files', 'PUT')).toBe(false)
		expect(valid(root + 'drive/files', 'POST', 'plain')).toBe(false)
		expect(valid('https://lab.invalid.other/api/v2/drive/files')).toBe(false)
	})
	it('can update the active profile but never change its identity', () => {
		const s = open()
		s.user = { id: 42, name: 'Atlas' }
		expect(s.isCurrentSession('one')).toBe(true)
		expect(s.isCurrentSession('two')).toBe(false)
		s.user = { id: 42, name: 'Line' }
		expect(s.user.name).toBe('Line')
		expect(() => (s.user = { id: 5 })).toThrow()
		s.close()
		expect(s.isCurrentSession('one')).toBe(false)
		expect(() => (s.user = { id: 42 })).toThrow()
	})
	it('never sends same-origin account cookies on guest uploads', async () => {
		const g = new platform.Session('guest-key', () => {}, 8)
		const form = new FormData()
		form.append('files', 'test')
		const network = vi.fn().mockResolvedValue(new Response('{}', { status: 201 }))
		vi.stubGlobal('fetch', network)
		const upload = (path: string) =>
			g.upload(() => {})(new Request(origin + '/api/v2/' + path, { method: 'POST', body: form }))
		await expect(upload('drive/files')).rejects.toThrow()
		await upload('tasks/2/attachments')
		expect(network).toHaveBeenCalledTimes(1)
		expect(network.mock.calls[0][1]).toMatchObject({ credentials: 'omit', redirect: 'error' })
		g.close()
	})
	for (const mutation of ['upload', 'edit'])
		it('does not send ' + mutation + ' when leaving during an SDK interceptor', async () => {
			const session = open()
			const network = vi.fn()
			vi.stubGlobal('fetch', network)
			vi.stubGlobal('XMLHttpRequest', network)
			const controller = new AbortController()
			let release!: () => void, waiting!: () => void
			const stop = new Promise<void>((resolve) => (release = resolve))
			const blocked = new Promise<void>((resolve) => (waiting = resolve))
			session.client.interceptors.request.use(async (request) => {
				waiting()
				await stop
				return request
			})
			const signal = controller.signal
			const op =
				mutation === 'upload'
					? driveUpload({
							body: { file: new File(['ok'], 'x.txt') },
							client: session.client,
							fetch: session.upload(() => {}),
							signal,
						})
					: perform(session, signal, [example], [0], 'pin', '', () => {})
			await blocked
			controller.abort()
			release()
			await expect(op).rejects.toMatchObject({ name: 'AbortError' })
			expect(network).not.toHaveBeenCalled()
			session.close()
		})
	it('protects used or unverified files while preserving the original item order', async () => {
		const session = open()
		const rows = [example, { ...example, file_id: 22 }, { ...example, file_id: 23 }]
		vi.stubGlobal(
			'fetch',
			vi
				.fn()
				.mockResolvedValueOnce(Response.json([{ restricted: true }]))
				.mockResolvedValueOnce(Response.json([]))
				.mockRejectedValueOnce(new Error('offline')),
		)
		const results: Result[] = []
		const ready = await inspect(session, session.signal, rows, (i, v) => (results[i] = v))
		expect(ready).toEqual([1])
		expect(results.map((r) => r.step)).toEqual(['protected', 'ready', 'protected'])
		session.close()
	})
	it('stops a serial batch as soon as the authenticated identity is closed', async () => {
		const session = open()
		const replies: Result[] = []
		const network = vi.fn().mockImplementation(async () => {
			session.close()
			return Response.json(example)
		})
		vi.stubGlobal('fetch', network)
		await expect(
			perform(
				session,
				session.signal,
				[example, { ...example, file_id: 22, file: { ...example.file, id: 22 } }],
				[0, 1],
				'trash',
				'',
				(_, v) => replies.push(v),
			),
		).rejects.toMatchObject({ name: 'AbortError' })
		expect(network).toHaveBeenCalledTimes(1)
		expect(replies).toEqual([{ step: 'sending' }])
	})
})

describe('large libraries', () => {
	it('accepts only whole decimal pages in the result range', () => {
		for (const raw of ['', '0', '-1', '1.2', '2e1', '0xff', '102', '9007199254740993'])
			expect(pageNumber(raw, 101)).toBeUndefined()
		expect(pageNumber('0101', 101)).toBe(101)
	})
	it('counts Unicode code points in search and category URLs', () => {
		const text = '🌐'.repeat(280)
		const filter = criteria(new URLSearchParams({ search: text, category: text }))
		expect(filter.search).toBe('🌐'.repeat(255))
		expect(filter.category).toBe('🌐'.repeat(120))
		expect(boundedText('a🌐x', 2)).toBe('a🌐')
		expect(criteria(new URL(pathFor(filter), 'https://example.test').searchParams)).toEqual(filter)
	})
	it('caps native options and matches distant names before taking the limit', () => {
		const values = Array.from({ length: 6000 }, (_, i) => 'North-' + i)
		expect(suggestions(values, '').length).toBeLessThan(100)
		expect(suggestions(values, 'north-5999')).toEqual(['North-5999'])
	})
})
