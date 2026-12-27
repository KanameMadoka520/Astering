/** Run via tools/rewrite/qr_browser.py. Never capture screenshots or report form contents. */
import { chromium, webkit, firefox, expect } from '@playwright/test'
import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'

const { LAB_ORIGIN: home, ENGINE: engine, BROWSER_PATH } = process.env
assert.ok(/^http:\/\/127\.0\.0\.1:[0-9]+$/.test(home))
const browser = await { chromium, webkit, firefox }[engine].launch({ executablePath: BROWSER_PATH })
let step = 'startup'
try {
	const page = await browser.newPage({
		locale: 'zh-CN',
		viewport: { width: 320, height: 700 },
		serviceWorkers: 'block',
	})
	page.setDefaultTimeout(9000)
	const username = 'factor' + randomBytes(5).toString('hex')
	const password = randomBytes(20).toString('hex')
	const errors = []
	let mode = 'normal'
	let pending
	let reads = 0
	page.on('pageerror', () => errors.push('event'))
	const root = '/api/v2/user/settings/totp'
	const image = root + '/qrcode'
	await page.route('**/*', async (route) => {
		const u = new URL(route.request().url())
		if (u.origin !== home) {
			errors.push('external')
			return route.abort()
		}
		if (u.pathname === root) reads++
		if (u.pathname === image && mode === 'fail') {
			return route.fulfill({ status: 503, json: { message: 'Unavailable' } })
		}
		if (pending?.path === u.pathname) {
			const seen = pending
			const response = await route.fetch({ maxRedirects: 0 })
			seen.ready.resolve()
			await seen.resume.promise
			return route.fulfill({ response })
		}
		return route.continue()
	})
	step = 'create'
	const response = await page.request.post(home + '/api/v2/register', {
		data: { username, password, language: 'zh-CN', email: username + '@example.test' },
		maxRedirects: 0,
	})
	assert.equal(response.status(), 201)
	step = 'login'
	const path = '/user/settings/totp'
	await page.goto(home + path)
	await page.locator('input[autocomplete=username]:visible').fill(username)
	await page.locator('#password').fill(password)
	await page.locator('button[type=submit]').click()
	await page.locator('input[autocomplete=username]:visible').waitFor({ state: 'hidden' })
	if (new URL(page.url()).pathname !== path) await page.goto(home + path)
	const body = page.locator('.profile-content')
	const button = (name) => body.getByRole('button', { name, exact: true })
	const photo = body.locator('.qr img')
	const secret = body.locator('.qr code')
	const hidden = async () => {
		assert.equal(await body.locator('.qr').count(), 0)
		assert.equal(await secret.count(), 0)
	}
	const leave = () =>
		page.evaluate(() => {
			Object.defineProperty(document, 'hidden', { value: true, configurable: true })
			document.dispatchEvent(new Event('visibilitychange'))
			delete document.hidden
			document.dispatchEvent(new Event('visibilitychange'))
		})
	step = 'enroll'
	await body.getByLabel('当前密码', { exact: true }).fill(password)
	const before = reads
	await button('生成绑定二维码').click()
	await expect.poll(() => photo.evaluate((n) => n.naturalWidth)).toBe(300)
	assert.equal(reads, before)
	assert.equal(await secret.count(), 0)
	await button('收起二维码').click()
	await hidden()
	step = 'qr-unavailable'
	mode = 'fail'
	await button('显示二维码').click()
	await body.locator('.issue').waitFor()
	await hidden()
	step = 'manual'
	await button('查看密钥').click()
	await secret.waitFor()
	assert.ok(await secret.evaluate((n) => /^[A-Z2-7]{32}$/.test(n.textContent)))
	assert.equal(await photo.count(), 0)
	for (const width of [320, 390, 1366]) {
		await page.setViewportSize({ width, height: 800 })
		await page.evaluate(() => document.fonts.ready)
		for (const part of [body, secret])
			assert.ok(await part.evaluate((n) => n.scrollWidth <= n.clientWidth + 1))
		assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
	}
	await leave()
	await hidden()
	step = 'late'
	mode = 'normal'
	for (const [label, url] of [
		['显示二维码', image],
		['查看密钥', root],
	]) {
		pending = { path: url, ready: Promise.withResolvers(), resume: Promise.withResolvers() }
		await button(label).click()
		await pending.ready.promise
		await leave()
		pending.resume.resolve()
		pending = undefined
		await expect(button(label)).toBeEnabled()
		await hidden()
	}
	step = 'return'
	await button('显示二维码').click()
	await expect.poll(() => photo.evaluate((n) => n.naturalWidth)).toBe(300)
	await leave()
	await hidden()
	assert.deepEqual(errors, [])
	console.log('PASS', engine, '320/390/1366 manual key without QR, single read, delayed replies hidden')
} catch {
	console.error('FAIL', engine, step)
	process.exitCode = 1
} finally {
	await browser.close()
}
