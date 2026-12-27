/** Upgrade the real .81 service worker. Never intercept browser requests. */
import { workerVersion } from './worker-version.mjs'
import { chromium, firefox, webkit } from '@playwright/test'
import { readFileSync, readdirSync } from 'node:fs'
import { createServer } from 'node:http'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { join } from 'node:path'

const { ASTERING_LAB_DIR: lab, A3_WEB: dir, A3_SW_OLD, BROWSER_PATH, ENGINE = 'chromium' } = process.env
assert.ok(lab && dir && A3_SW_OLD?.startsWith(lab + '/'))
const legacy = readFileSync(A3_SW_OLD)
const current = readFileSync(join(dir, 'sw.js'))
const version = JSON.parse(readFileSync(join(dir, 'web-version.json'))).version
const assets = readdirSync(join(dir, 'assets'))
	.filter((n) => n.endsWith('.js'))
	.sort()
	.map((n) => '/assets/' + n)
assert.ok(assets.length >= 25)
const style = '/assets/' + readdirSync(join(dir, 'assets')).find((n) => n.endsWith('.css'))
const requests = []
let upgraded = false
const server = createServer((req, res) => {
	const path = req.url
	requests.push(path)

	res.setHeader('cache-control', 'no-store')
	if (path === '/sw.js') {
		res.setHeader('content-type', 'text/javascript')
		return res.end(upgraded ? current : legacy)
	}
	if (path === '/other') {
		res.setHeader('content-type', 'text/html')
		return res.end('<!doctype html><textarea></textarea>')
	}
	if (path === '/assets/Board-OLD00001.js') {
		res.setHeader('content-type', 'application/javascript')
		return res.end('export const loaded="prior"')
	}
	if (path === '/') {
		res.setHeader('content-type', 'text/html')
		return res.end('<!doctype html><title>Installation test</title>')
	}
	if (path === '/api/v2/user') {
		const owner = req.headers.authorization === 'Bearer fixture-a'
		res.statusCode = owner ? 200 : 403
		res.setHeader('content-type', 'application/json')
		return res.end(JSON.stringify({ name: owner ? 'private-a' : null }))
	}
	if (path === style) {
		if (requests.filter((p) => p === style).length === 1) {
			res.statusCode = 504
			return res.end()
		}
		res.setHeader('content-type', 'text/css')
		return res.end(':root{--asset-probe:loaded}')
	}
	const i = assets.indexOf(path.split('?')[0])
	if (i < 0) {
		res.statusCode = 404
		return res.end()
	}
	if (i >= 17 && i <= 24) {
		const first = requests.filter((p) => p === path).length === 1
		if (first || i === 18) {
			res.statusCode = { 17: 503, 18: 502, 19: 429, 20: 403, 21: 404, 22: 503, 23: 504, 24: 502 }[i]
			if (i === 22) res.setHeader('Retry-After', '5')
			return res.end()
		}
		res.setHeader('content-type', 'application/javascript')
		return res.end('export const loaded="asset"')
	}
	res.setHeader('content-type', 'application/javascript; charset=utf-8')
	res.setHeader('cache-control', 'public, max-age=31536000, immutable')
	if (i === 1) res.setHeader('cache-control', 'private,immutable')
	if (i === 2) res.setHeader('content-type', 'text/html')
	if (i === 3) res.setHeader('vary', 'Cookie')
	if (i === 4) res.setHeader('cache-control', 'public, no-store, immutable')
	if (i === 5) {
		res.statusCode = 302
		res.setHeader('location', assets[6])
		res.setHeader('cache-control', 'no-store')
		return res.end()
	}
	if (i === 6) return res.end('export const redirected = true')
	if (i === 7) {
		res.statusCode = 206
		res.setHeader('content-range', 'bytes 0-2/9')
		return res.end('aaa')
	}
	if (i === 10) res.setHeader('cache-control', 'max-age=300')
	if (i === 11) res.setHeader('vary', 'Authorization')
	if (i === 12) res.setHeader('cache-control', 'public, immutable, max-age=0')
	if (i === 13) res.setHeader('age', '31536001')
	if (i === 14) res.setHeader('cache-control', 'public, immutable, max-age=0, max-age=200')
	if (i === 15) res.setHeader('date', new Date(Date.now() - 32000000000).toUTCString())
	if (i === 16)
		res.setHeader(
			'cache-control',
			requests.filter((r) => r === path).length === 1 ? 'public, immutable, max-age=2' : 'no-store',
		)
	return res.end(readFileSync(join(dir, assets[i])))
})
server.listen(0, '127.0.0.1')
await once(server, 'listening')
const host = 'http://127.0.0.1:' + server.address().port
const browser = await { chromium, firefox, webkit }[ENGINE].launch({ executablePath: BROWSER_PATH })
try {
	const context = await browser.newContext()
	const page = await context.newPage()

	await page.goto(host)
	const second = await context.newPage()
	await second.goto(host + '/other')
	await page.evaluate(async () => {
		const sw = navigator.serviceWorker
		const reg = await sw.register('/sw.js', { updateViaCache: 'none' })
		await sw.ready

		window.probe = { sw, reg }
	})
	await page.waitForFunction(() => window.probe.sw.controller !== null)
	const active = () => page.evaluate(workerVersion)
	await second.waitForFunction(() => navigator.serviceWorker.controller)
	await second.locator('textarea').fill('retain across handoff')
	const old = await active()
	assert.equal(old, 'v2.7.1-aster.81')
	const prefix = 'astering-static:' + encodeURIComponent(host + '/') + ':'
	const keep = ['private-fixture', 'astering-static:' + encodeURIComponent(host + '/elsewhere/') + ':k']
	const stale = [
		prefix + 'old',
		'vikunja-x-static:' + encodeURIComponent(host + '/') + ':old',
		'workbox-precache-v2-' + host + '/',
		'workbox-runtime-' + host + '/',
	]
	await page.evaluate(
		(names) =>
			Promise.all(
				names.map(async (n) => {
					await caches.open(n)
				}),
			),
		[...keep, ...stale],
	)
	async function upgrade(from, to) {
		await second.evaluate(() => {
			window.active = navigator.serviceWorker.controller
		})
		await page.evaluate(async () => {
			await window.probe.reg.update()
		})
		await page.waitForFunction(() => window.probe.reg.waiting?.state === 'installed')
		assert.equal(await active(), from)
		assert.equal(await page.evaluate(workerVersion, 'waiting'), to)
		await page.evaluate(() => {
			const { sw, reg } = window.probe
			window.previous = sw.controller
			reg.waiting.postMessage('skipWaiting')
		})
		await page.waitForFunction(
			() =>
				window.previous !== window.probe.sw.controller && window.probe.sw.controller?.state === 'activated',
		)
		assert.equal(await active(), to)
		// A second tab in Firefox can keep the worker wrapper at "activating"
		// after activation. Require the replacement to answer with the new build.
		await second.waitForFunction(
			() => navigator.serviceWorker.controller && window.active !== navigator.serviceWorker.controller,
			undefined,
			{ polling: 100 },
		)
		assert.equal(await second.evaluate(workerVersion), to)
		assert.equal(await second.locator('textarea').inputValue(), 'retain across handoff')
		assert.equal(requests.filter((path) => path === '/other').length, 1)
		assert.equal(requests.filter((p) => p === '/').length, 1)
	}
	upgraded = true
	await upgrade(old, version)
	assert.deepEqual(await page.evaluate(async () => (await caches.keys()).sort()), [...keep].sort())
	assert.equal(requests.filter((p) => p.startsWith('/assets/')).length, 0)
	console.log('PASS explicit update, controller compatibility, scoped eviction, no prefetch or reload')
	await second.evaluate(() => {
		navigator.serviceWorker.controller.postMessage('astering:board:OLD00001')
		navigator.serviceWorker.controller.postMessage({ url: '/api/v2/user' })
	})
	assert.equal(await second.evaluate(async () => (await import('/assets/Board-OLD00001.js')).loaded), 'prior')
	await second.waitForTimeout(100)
	assert.deepEqual(
		requests.filter((p) => p.startsWith('/assets/') || p.startsWith('/api/')),
		['/assets/Board-OLD00001.js'],
	)
	console.log('PASS second tab kept draft, prior lazy module and build-scoped preparation', ENGINE)
	const get = (url, headers = {}) =>
		page.evaluate(
			async ([url, headers]) => {
				try {
					const res = await fetch(url, { headers, signal: AbortSignal.timeout(6000) })
					const data = await res.text()
					return [res.status, data.length, url.startsWith('/api/') ? data : null]
				} catch (error) {
					if (error.name === 'TimeoutError') throw error
					return null
				}
			},
			[url, headers],
		)
	const url = '/api/v2/user'
	assert.deepEqual((await get(url, { Authorization: 'Bearer fixture-a' })).slice(2), ['{"name":"private-a"}'])
	// The hashed entry is never resolved to an alternative file.
	assert.equal(await get(assets[5]), null)
	assert.equal(requests.filter((path) => path === assets[6]).length, 0)
	const live = await get(assets[0])
	assert.equal(live[0], 200)
	assert.equal(live[1], readFileSync(join(dir, assets[0]), 'utf8').length)
	for (const id of [1, 2, 3, 4, 7, 10, 11, 12, 13, 14, 15]) assert.ok(await get(assets[id]), 'asset ' + id)
	assert.ok(await get(assets[8], { Authorization: 'Bearer fixture-a' }))
	assert.ok(await get(assets[9], { Range: 'bytes=0-5' }))
	assert.ok(await get(assets[9] + '?key=x'))
	await page.waitForFunction(async (path) => !!(await caches.match(path)), assets[0])
	const entries = () =>
		page.evaluate(async (prefix) => {
			const result = []
			for (const n of await caches.keys())
				if (n.startsWith(prefix)) for (const r of await (await caches.open(n)).keys()) result.push(r.url)
			return result
		}, prefix)
	assert.deepEqual(await entries(), [host + assets[0]])
	assert.equal((await get(url, { Authorization: 'Bearer fixture-b' }))[0], 403)
	assert.ok(await get(assets[16]))
	await page.waitForFunction(async (path) => !!(await caches.match(path)), assets[16])
	await page.waitForTimeout(2200)
	assert.ok(await get(assets[16]))
	assert.equal(requests.filter((path) => path === assets[16]).length, 2)
	assert.deepEqual(await entries(), [host + assets[0]])
	console.log('PASS stale entry eviction, age, lifetime, re-fetch and no-store', ENGINE)
	// Clear the browser HTTP cache only. A CacheStorage hit must work on its own.
	if (ENGINE === 'chromium') {
		const cdp = await context.newCDPSession(page)
		await cdp.send('Network.clearBrowserCache')
		await cdp.detach()
		await context.setOffline(true)
		assert.deepEqual(await get(assets[0]), live)
		assert.equal(await get(url, { Authorization: 'Bearer fixture-b' }), null)
		await context.setOffline(false)
	}
	assert.equal((await get(url, {}))[0], 403)
	assert.deepEqual(await entries(), [host + assets[0]])
	console.log(
		'PASS public allowlist, private responses, redirects, MIME, query, credentials, range, user change',
		ENGINE,
	)
	// Use a real same-origin stylesheet request, which can run in no-cors mode.
	const styled = await page.evaluate(
		(href) =>
			new Promise((resolve) => {
				const link = document.createElement('link')
				link.href = href
				link.rel = 'stylesheet'
				link.onload = () =>
					resolve(getComputedStyle(document.documentElement).getPropertyValue('--asset-probe'))
				link.onerror = () => resolve('error')
				document.head.append(link)
			}),
		style,
	)
	assert.equal(styled, 'loaded')
	assert.equal(requests.filter((path) => path === style).length, 2)
	for (const [index, count, ok] of [
		[17, 2, true],
		[18, 2, false],
		[19, 1, false],
		[20, 1, false],
		[21, 1, false],
		[22, 1, false],
		[23, 1, false],
		[24, 1, false],
	]) {
		const path = assets[index]
		const loaded = await page.evaluate(async (url) => {
			try {
				return (await import(url)).loaded === 'asset'
			} catch {
				return false
			}
		}, path)
		assert.equal(loaded, ok, 'loaded ' + index)
		assert.equal(requests.filter((p) => p === path).length, count, 'count ' + index)
	}
	assert.deepEqual(await entries(), [host + assets[0]])
	console.log('PASS bounded asset retry, no retry after refusal, throttling or Retry-After', ENGINE)
	upgraded = false
	await upgrade(version, old)
	assert.deepEqual(await entries(), [])
	console.log('PASS rollback to .81 without reload')
} finally {
	await browser.close()
	server.close()
	server.closeAllConnections()
}
