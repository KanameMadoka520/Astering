// Real browser decoding, conditional multipart responses and byte identity.
// No routing hooks: Playwright request interception disables the HTTP cache.
import { readFileSync, writeFileSync } from 'node:fs'
import assert from 'node:assert/strict'
import { chromium, firefox, webkit } from '@playwright/test'

const { site, auth, output, proxy, active } = JSON.parse(readFileSync(0, 'utf8'))
assert.match(site, /^http:\/\/127\.0\.0\.1:\d+$/)
assert.ok(Number.isInteger(proxy) && active === 137 && auth)

async function exercise(name, engine, width) {
	const browser = await engine.launch({
		executablePath: name === 'webkit' ? process.env.WEBKIT_EXECUTABLE : undefined,
		proxy: { server: 'http://127.0.0.1:' + proxy, bypass: '127.0.0.1,localhost' },
		...(name === 'chromium'
			? { args: ['--disable-background-networking', '--disable-component-update'] }
			: {}),
	})
	const context = await browser.newContext({
		locale: 'zh-CN',
		timezoneId: 'Asia/Shanghai',
		serviceWorkers: 'block',
		viewport: { width, height: 844 },
		deviceScaleFactor: 2,
		...(name === 'firefox' ? {} : { isMobile: true }),
		hasTouch: true,
	})
	const page = await context.newPage()
	const issues = []
	const groups = []
	const ids = new Map()
	const wire = []
	try {
		page.setDefaultTimeout(13_000)
		const login = await context.request.post(site + '/api/v2/login', {
			data: { username: 'mapper', password: auth },
		})
		assert.equal(login.status(), 200)
		const { token } = await login.json()
		assert.ok(token)
		page.on('pageerror', (e) => issues.push(e.name))
		page.on('request', (r) => {
			const u = new URL(r.url())
			if (['http:', 'https:'].includes(u.protocol) && u.origin !== site) issues.push('off-origin')
		})
		page.on('response', (r) => {
			const u = new URL(r.url())
			if (u.pathname === '/api/v2/drive/previews' && u.searchParams.get('size') === 'sm' && r.ok())
				groups.push(u.searchParams.get('ids').split(',').map(Number))
		})
		const path = '/api/v2/drive/previews?size=md&ids=1%2C5%2C6%2C10'
		if (name === 'chromium') {
			const cdp = await context.newCDPSession(page)
			await cdp.send('Network.enable')
			cdp.on('Network.requestWillBeSent', ({ requestId, request }) => {
				if (request.url === site + path) ids.set(requestId, true)
			})
			cdp.on('Network.responseReceivedExtraInfo', ({ requestId, statusCode }) => {
				if (ids.has(requestId)) wire.push(statusCode)
			})
		}
		await page.addInitScript(() => localStorage.setItem('astering.ui.drive-layout', 'list'))
		await page.goto(site + '/drive', { waitUntil: 'domcontentloaded' })
		await page.waitForFunction((id) => {
			const records = document.querySelectorAll('button.record[data-file] img')
			return (
				[...records].some(
					(image) => image.closest('button').dataset.file === String(id) && image.naturalWidth > 0,
				) && [...records].filter((image) => image.naturalWidth > 0).length >= 3
			)
		}, active)
		const visible = await page.evaluate(() =>
			Array.from(document.querySelectorAll('button.record[data-file] img'))
				.filter((image) => image.complete && image.naturalWidth > 0)
				.map((image) => Number(image.closest('button').dataset.file)),
		)
		assert.ok(
			groups.some((batch) => batch.length >= 2 && batch.filter((id) => visible.includes(id)).length >= 2),
		)
		const check = await page.evaluate(
			async ({ path, token }) => {
				const headers = { Authorization: 'Bearer ' + token }
				const read = (url) => fetch(url, { headers, cache: 'no-cache' })
				const tag = (response) => response.headers.get('etag')
				const digest = async (blob) => {
					const bytes = await crypto.subtle.digest('SHA-256', await blob.arrayBuffer())
					return Array.from(new Uint8Array(bytes)).join('.')
				}
				const a = await read(path)
				const parts = await a.formData()
				const b = await read(path)
				const replayed = await b.formData()
				const same = []
				for (const i of [1, 5, 6, 10]) {
					const item = parts.get(String(i))
					const next = replayed.get(String(i))
					const single = await read('/api/v2/drive/files/' + i + '/preview?size=md')
					const expected = await digest(await single.blob())
					same.push(
						item instanceof Blob &&
							next instanceof Blob &&
							(await digest(item)) === expected &&
							(await digest(next)) === expected,
					)
				}
				const explicit = await fetch(path, {
					cache: 'no-store',
					headers: { ...headers, 'If-None-Match': tag(a) },
				})
				return {
					statuses: [a.status, b.status, explicit.status],
					keys: [...parts.keys()].sort(),
					same,
					private: a.headers.get('cache-control') === 'private, no-cache',
					reused: Boolean(tag(a)) && tag(a) === tag(b),
					conditionalBytes: (await explicit.arrayBuffer()).byteLength,
				}
			},
			{ path, token },
		)
		const report = { engine: name, version: browser.version(), width, visible, groups, check, wire, issues }
		writeFileSync(output + '/browser-' + name + '.json', JSON.stringify(report, null, 2) + '\n')
		assert.deepEqual(check.statuses, [200, 200, 304])
		assert.deepEqual(check.keys, ['1', '10', '5', '6'])
		assert.deepEqual(check.same, [true, true, true, true])
		assert.ok(check.reused && check.private && !check.conditionalBytes)
		if (name === 'chromium') assert.deepEqual(wire, [200, 304, 304])
		assert.deepEqual(issues, [])
		console.log('PASS', name, browser.version(), width, 'decoded', visible.length, 'HTTP', wire.join('/'))
	} catch (error) {
		await page.screenshot({ path: output + '/browser-' + name + '-failed.png' }).catch(() => {})
		throw error
	} finally {
		await context.close()
		await browser.close()
	}
}

const failures = []
for (const args of [
	['chromium', chromium, 390],
	['webkit', webkit, 320],
	['firefox', firefox, 390],
]) {
	try {
		await exercise(...args)
	} catch (error) {
		console.error(args[0], error.name, error.message.slice(0, 340))
		failures.push(args[0])
	}
}
assert.deepEqual(failures, [])
