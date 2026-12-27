import { afterEach, describe, it, expect, vi } from 'vitest'
import { batch, convertible, progress } from './transfers'

afterEach(() => vi.unstubAllGlobals())

describe('Conversation attachment transfer', () => {
	it('keeps invalid records independent and measures progress before receipt', () => {
		const pdf = new File(['ok'], 'a.pdf', { type: 'application/pdf' })
		const items = batch([pdf, new File([], 'empty'), { size: 33554433 } as File])
		expect(items.map((i) => i.phase)).toEqual(['ready', 'invalid', 'invalid'])
		expect(convertible(pdf)).toBe(false)
		expect(convertible(new File(['ok'], 'A.PNG', { type: 'image/png' }))).toBe(true)
		const row = items[0]
		row.phase = 'sending'
		progress(row, 100, 128, 512)
		expect(row).toMatchObject({ phase: 'sending', rate: 1280, loaded: 128, total: 512 })
		progress(row, 101, 64)
		expect(row.loaded).toBe(128)
		progress(row, 300, 512, 512)
		expect(row.phase).toBe('confirming')
		row.phase = 'stopped'
		progress(row, 400, 1024, 1024)
		expect(row.phase).toBe('stopped')
		expect(row.loaded).toBe(512)
	})
	it('restricts session uploads to the exact authenticated draft endpoint', async () => {
		const host = 'https://lab.invalid'
		vi.stubGlobal('location', new URL(host))
		const { isUploadRequest } = await import('../core/session')
		const root = host + '/api/v2/ai/conversations/'
		const id = '12345678-2323-2323-2323-123456789012'
		const target = root + id + '/attachments'
		const form = new FormData()
		form.append('file', 'test')
		const valid = (url: string, method = 'POST', body: FormData | string = form) =>
			isUploadRequest(new Request(url, { method, body }))
		expect(valid(target)).toBe(true)
		expect(valid(target, 'PUT')).toBe(false)
		expect(valid(target, 'POST', 'file')).toBe(false)
		for (const url of [
			target + '/',
			target + '?redirect=1',
			target + '/drive',
			target.replace(host, 'https://other.invalid'),
			target.replace(id, '1'),
			target.replace(id, id + '%2fother'),
			target.replace(id, 'a'.repeat(36)),
		]) {
			expect(valid(url)).toBe(false)
		}
	})
})
