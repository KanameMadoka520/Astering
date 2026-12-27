import { afterEach, describe, expect, it, vi } from 'vitest'
import { detailAsset, chunkIssue, inspectChunk } from './chunkRecovery'

describe('detail chunk recovery', () => {
	afterEach(() => vi.unstubAllGlobals())
	it('matches only the exact current Vite preload on this origin', () => {
		const base = 'https://local.invalid'
		vi.stubGlobal('location', { origin: base, href: base + '/projects/1' })
		const path = '/assets/DetailFields-123_x-Xy.js'
		const hrefs = [
			path,
			'https://cdn.invalid' + path,
			path + '?q=x',
			path + '#h',
			'https://user@local.invalid' + path,
			'/api' + path,
			path.replace('123_x-Xy', 'xxx'),
			'/assets/DetailFields-file.js/data.js',
		]
		const links = hrefs.map((href) => ({ href, rel: 'modulepreload' }))
		const get = () => detailAsset(links as unknown as HTMLCollectionOf<HTMLLinkElement>, 1)
		expect(get()).toBeUndefined()
		links.push({ href: path, rel: 'stylesheet' })
		expect(get()).toBeUndefined()
		links.push({ href: path, rel: 'modulepreload' })
		expect(get()).toBe(base + path)
	})
	it('distinguishes login, missing or invalid content and offline responses', () => {
		const result = (status: number, mime = 'text/html') =>
			chunkIssue(new Response('', { status, headers: { 'Content-Type': mime } }))
		expect(result(401)).toBe('expired')
		expect(result(403)).toBe('expired')
		expect(result(404)).toBe('missing')
		expect(result(500)).toBe('offline')
		expect(result(200)).toBe('invalid')
		expect(result(200, 'text/javascript; charset=utf-8')).toBeUndefined()
		expect(result(200, 'application/javascript')).toBeUndefined()
	})

	it('checks the streamed byte budget even when Content-Length is absent', async () => {
		const headers = { 'Content-Type': 'text/javascript' }
		expect(await inspectChunk(new Response('', { headers }))).toBe('invalid')
		expect(await inspectChunk(new Response('export{}', { headers }))).toBeUndefined()
		expect(await inspectChunk(new Response(new Uint8Array(2 * 1024 * 1024 + 1), { headers }))).toBe('invalid')
	})
})
