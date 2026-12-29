import assert from 'node:assert/strict'
import { createHash, X509Certificate } from 'node:crypto'
import { existsSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { chromium, firefox, webkit, expect as baseExpect } from '@playwright/test'

const { home, markers, delay, password, switchUser, noLocks, avatarRace } = JSON.parse(
	readFileSync(0, 'utf8'),
)
assert.match(home, /^https:\/\/127\.0\.0\.1:[0-9]+$/)
const { ENGINE, BROWSER_PATH } = process.env
// Only the short-lived loopback certificate is acceptable to Chromium's
// service worker process, which does not inherit page-level exceptions.
const cert = new X509Certificate(readFileSync(join(markers, '..', 'test.pem')))
const pin = createHash('sha256')
	.update(cert.publicKey.export({ type: 'spki', format: 'der' }))
	.digest('base64')
const browser = await { chromium, firefox, webkit }[ENGINE].launch({
	executablePath: BROWSER_PATH,
	args: ENGINE === 'chromium' ? ['--ignore-certificate-errors-spki-list=' + pin] : [],
})
const expect = baseExpect.configure({ timeout: 9500 })
const context = await browser.newContext({
	ignoreHTTPSErrors: ENGINE !== 'chromium',
	locale: 'en-US',
	hasTouch: true,
	viewport: { width: 320, height: 740 },
	serviceWorkers: 'allow',
})
if (noLocks) {
	await context.addInitScript(() => Object.defineProperty(navigator, 'locks', { value: undefined }))
}
const page = await context.newPage()
page.setDefaultTimeout(7500)
const faults = [],
	codes = []
let logins = 0
page.on('pageerror', () => faults.push('document'))
page.on('request', (req) => {
	if (new URL(req.url()).origin !== home) faults.push('external')
	if (req.method() === 'POST' && req.url().endsWith('/api/v2/login')) logins++
})
page.on('response', (resp) => {
	if (resp.url().endsWith('/user/token/refresh')) codes.push(resp.status())
})
const marker = (key) => join(markers, key)
const target = home + '/user/settings/ai'
const authenticated = page.locator('[data-default-role=assistant]')
const login = page.locator('input[autocomplete=username]')
const current = async () =>
	(await context.cookies()).find((c) => c.name === 'vikunja_refresh_token' && c.path.startsWith('/api/v2/'))
		?.value
const visible = async () => {
	await expect(authenticated.or(login)).toBeVisible()
	assert.equal(await login.count(), 0, 'Unexpected sign-in prompt after going back')
	await expect(page.locator('.identity')).toContainText('mapper')
}
try {
	await page.goto(target, { waitUntil: 'domcontentloaded' })
	await login.fill('mapper')
	await page.locator('#password').fill(password)
	await page.locator('button[type=submit]').click()
	await expect(authenticated).toBeVisible()
	await visible()
	await page.waitForFunction(() => !!navigator.serviceWorker?.controller, null, { timeout: 11000 })
	if (noLocks) assert.ok(await page.evaluate(() => !navigator.locks))
	console.log('Worker controls the signed-in document')
	const previous = await current()
	assert.ok(previous)
	writeFileSync(marker('armed'), '')
	await page.goto(home + '/about', { waitUntil: 'domcontentloaded' })
	await expect.poll(() => existsSync(marker('committed')), { intervals: [15, 30] }).toBe(true)
	assert.equal(await page.locator('.identity').count(), 0)
	const returned = page.goBack({ waitUntil: 'domcontentloaded' })
	// A real proxy holds only the first committed reply, with no request
	// interception in Playwright. Later requests reach the real server.
	if (delay) await new Promise((resolve) => setTimeout(resolve, delay))
	writeFileSync(marker('release'), '')
	await returned
	await expect(page).toHaveURL(target)
	await expect
		.poll(async () => !!(await current()) && (await current()) !== previous, {
			timeout: 3500,
			intervals: [30, 90],
		})
		.toBe(true)
	console.log('Renewed browser cookie received')
	await visible()
	await page.reload({ waitUntil: 'domcontentloaded' })
	await visible()
	assert.equal(logins, 1)
	assert.deepEqual(faults, [])
	const tokens = (await context.cookies()).filter((c) => c.name === 'vikunja_refresh_token')
	assert.equal(tokens.length, 2)
	assert.ok(tokens.every((c) => c.value && c.value === tokens[0].value && c.secure && c.httpOnly))
	assert.deepEqual(
		await page.evaluate(async () => {
			const endpoints = []
			for (const key of await caches.keys()) {
				const cache = await caches.open(key)
				for (const entry of await cache.keys()) {
					const path = new URL(entry.url).pathname
					if (path.startsWith('/api/')) endpoints.push(path)
				}
			}
			return endpoints
		}),
		[],
	)
	console.log('PASS immediate Back, hard reload, no re-entry of password')
	if (switchUser) {
		const tab = await context.newPage()
		unlinkSync(marker('committed'))
		unlinkSync(marker('release'))
		writeFileSync(marker('armed'), '')
		await tab.goto(home + '/about', { waitUntil: 'domcontentloaded' })
		await expect.poll(() => existsSync(marker('committed')), { intervals: [15, 30] }).toBe(true)
		await tab.close()
		const writes = []
		page.on('request', (req) => {
			if (req.url().endsWith('/account-sessions/remember') || req.url().endsWith('/login')) {
				writes.push(existsSync(marker('release')))
			}
		})
		await page.locator('.identity').click()
		await page.getByText(/^(?:Remember and switch|记住此账号并切换)$/).click()
		const change = (async () => {
			await login.fill('visitor')
			await page.locator('#password').fill(password)
			await page.locator('button[type=submit]').click()
			await expect(page.locator('.identity')).toContainText('visitor')
		})()
		await new Promise((resolve) => setTimeout(resolve, 1500))
		writeFileSync(marker('release'), '')
		await change
		if (avatarRace) {
			// Deliver the real provider result during teardown. A second request
			// in that gap fails WebKit's document access check before reaching TLS.
			await page.addInitScript((home) => {
				if (location.origin !== home || location.pathname.startsWith('/projects/')) return
				const fetch = window.fetch
				let leaving = false
				const exit = new Promise((resolve) =>
					window.addEventListener(
						'beforeunload',
						() => {
							leaving = true
							sessionStorage.setItem('test-avatar-on-exit', '0')
							resolve()
						},
						{ once: true },
					),
				)
				window.fetch = async function (r, ...args) {
					const path = r.url ? new URL(r.url).pathname : ''
					if (leaving && path.startsWith('/api/v2/avatar/'))
						sessionStorage.setItem('test-avatar-on-exit', '1')
					const response = await fetch.call(this, r, ...args)
					if (path === '/api/v2/user/settings/avatar/provider' && response.ok) {
						await response.clone().arrayBuffer()
						window.avatarReady = true
						await exit
					}
					return response
				}
			}, home)
		}
		await page.reload({ waitUntil: 'domcontentloaded' })
		await expect(page.locator('.identity')).toContainText('visitor')
		if (avatarRace) await page.waitForFunction(() => window.avatarReady)
		await page.goto(home + '/projects/9/64')
		if (avatarRace)
			assert.equal(
				await page.evaluate(() => sessionStorage.getItem('test-avatar-on-exit')),
				'0',
				'old document began another avatar request',
			)
		await expect(page.getByText(/页面不存在或|[Nn]ot found or|does not exist or/).first()).toBeVisible()
		assert.equal(await page.locator('[data-card]').count(), 0)
		assert.equal(logins, 2)
		assert.deepEqual(writes, [true, true])
		assert.deepEqual(faults, [])
		console.log('PASS orphaned response completed before remember and switch, visitor retained')
	}
} finally {
	console.log(
		ENGINE,
		'delay',
		delay,
		'refresh responses in browser',
		codes,
		'logins',
		logins,
		'faults',
		faults,
	)
	await browser.close()
}
