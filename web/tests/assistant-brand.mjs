import { chromium, firefox, webkit } from '@playwright/test'
import { readFileSync } from 'node:fs'
import assert from 'node:assert/strict'

const { origin, password, case: mode } = JSON.parse(readFileSync(0, 'utf8'))
assert.match(origin, /^http:\/\/127\.0\.0\.1:\d+$/)
assert.ok(password && ['default', 'custom', 'missing'].includes(mode))
const engine = process.env.ENGINE ?? 'chromium'
const browser = await { chromium, firefox, webkit }[engine].launch({
	executablePath: process.env.BROWSER_PATH,
})
try {
	const context = await browser.newContext({
		locale: 'zh-CN',
		viewport: { width: 390, height: 844 },
		serviceWorkers: 'block',
	})
	const errors = []
	const portraits = []
	await context.route('**/*', (route) => {
		const request = route.request()
		const url = new URL(request.url())
		if (url.origin !== origin) {
			errors.push('off-origin')
			return route.abort()
		}
		if (
			request.resourceType() === 'image' &&
			/(?:assistant-orbit-|icon-maskable\.png|assistant-missing\.png)/.test(url.pathname)
		)
			portraits.push([url.pathname, Boolean(request.headers().referer)])
		return route.continue()
	})
	const login = await context.request.post(origin + '/api/v2/login', {
		data: { username: 'mapper', password },
	})
	assert.equal(login.status(), 200)
	const page = await context.newPage()
	page.on('pageerror', (e) => errors.push(e.name))
	for (const [path, selector] of [
		['/drive', 'button.ar-open img'],
		['/ai', '.ar-identity img'],
	]) {
		await page.goto(origin + path, { waitUntil: 'domcontentloaded' })
		await page.waitForFunction(
			(selector) => {
				const photo = document.querySelector(selector)
				return (
					photo instanceof HTMLImageElement && photo.naturalWidth && photo.getBoundingClientRect().width >= 24
				)
			},
			selector,
			{ timeout: 12_000 },
		)
		const image = new URL(
			await page
				.locator(selector)
				.first()
				.evaluate((i) => i.currentSrc),
		)
		assert.equal(image.origin, origin)
		if (mode === 'custom') assert.equal(image.pathname, '/images/icons/icon-maskable.png')
		else assert.match(image.pathname, /^\/assets\/assistant-orbit-[a-zA-Z0-9_-]+\.svg$/)
	}
	assert.deepEqual(errors, [])
	assert.ok(portraits.length > 0 && portraits.every(([, referrer]) => !referrer))
	assert.equal(
		portraits.filter(([name]) => name.endsWith('assistant-missing.png')).length,
		mode === 'missing' ? 2 : 0,
	)
	console.log('PASS', engine, mode, 'local portrait in launcher and assistant, no image referrer')
} finally {
	await browser.close()
}
