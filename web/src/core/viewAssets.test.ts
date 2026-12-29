import { afterEach, describe, expect, it, vi } from 'vitest'
import { publicViewAssets, refillViewAssets, staticPath } from './viewAssets'

const origin = 'http://127.0.0.1:13458'
const entry = '/assets/View-Ab12_cdE.js'
const css = '/assets/View-Ab12_cdE.css'
const allowed = new Set([entry, css])
const headers = {
	'cache-control': 'public, max-age=31536000, immutable',
	'content-type': 'application/javascript',
}

function asset(url: string, extra?: Record<string, string>, props?: Record<string, unknown>) {
	const response = new Response('asset', { headers: { ...headers, ...extra } })
	for (const [name, value] of Object.entries({ url, type: 'basic', ...props }))
		Object.defineProperty(response, name, { value })
	return response
}

afterEach(() => vi.unstubAllGlobals())

describe('explicit asset recovery', () => {
	it('uses the exact generated names and rejects aliases across paths and origins', () => {
		vi.stubGlobal('location', { origin })
		expect(
			publicViewAssets('view/View=View-Ab12_cdE.js', 'View-Ab12_cdE.css other/View-Ab12_cdE.js'),
		).toEqual(allowed)
		expect(staticPath(origin + entry)).toBe(entry)
		for (const invalid of [
			'https://elsewhere.test' + entry,
			entry + '?a=1',
			entry + '#x',
			'/assets/path/View-Ab12_cdE.js',
			'/docs/View-Ab12_cdE.js',
			'/assets/View-Ab12_cdE.svg',
		])
			expect(staticPath(invalid)).toBeUndefined()
	})

	it('reads only eligible canonical URLs without credentials, redirects or a referrer', async () => {
		vi.stubGlobal('location', { origin })
		const fetch = vi.fn().mockImplementation((url: string) => asset(url))
		vi.stubGlobal('fetch', fetch)
		expect(
			await refillViewAssets([entry, '/assets/Other-Ab12_cdE.js'], new AbortController().signal, (path) =>
				allowed.has(path),
			),
		).toEqual([entry])
		expect(fetch).toHaveBeenCalledExactlyOnceWith(
			origin + entry,
			expect.objectContaining({
				method: 'GET',
				cache: 'reload',
				mode: 'same-origin',
				credentials: 'omit',
				redirect: 'error',
				referrerPolicy: 'no-referrer',
			}),
		)
	})

	it('rejects private, partial, HTML and redirected responses', async () => {
		vi.stubGlobal('location', { origin })
		for (const response of [
			asset(origin + entry, { 'cache-control': 'public, immutable, private=Cookie' }),
			asset(origin + entry, { vary: 'Cookie' }),
			asset(origin + entry, { 'content-range': 'bytes 1-3/8' }),
			asset(origin + entry, { 'content-type': 'text/html' }),
			asset(origin + entry, {}, { redirected: true }),
			asset(origin + css),
		]) {
			vi.stubGlobal('fetch', vi.fn().mockResolvedValue(response))
			expect(await refillViewAssets([entry], new AbortController().signal, () => true)).toEqual([])
			expect(response.bodyUsed).toBe(true)
		}
	})

	it('stops after the file limit and makes no requests for an already cancelled action', async () => {
		vi.stubGlobal('location', { origin })
		const fetch = vi.fn().mockImplementation((url: string) => asset(url))
		vi.stubGlobal('fetch', fetch)
		const files = Array.from({ length: 28 }, (_, index) => '/assets/View' + index + '-Ab12_cdE.js')
		const signal = new AbortController()
		expect(await refillViewAssets(files, signal.signal, () => true)).toHaveLength(24)
		expect(fetch).toHaveBeenCalledTimes(24)
		signal.abort()
		expect(await refillViewAssets(files, signal.signal, () => true)).toEqual([])
		expect(fetch).toHaveBeenCalledTimes(24)
	})
})
