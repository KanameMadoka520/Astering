/** Invoked by tools/rewrite/oidc_browser.py. The browser never has the signing key. */
import { createInterface } from 'node:readline'
import assert from 'node:assert/strict'
import { chromium, firefox, webkit, expect } from '@playwright/test'

const { LAB_ORIGIN: site, ENGINE: engine, BROWSER_PATH: binary } = process.env
assert.ok(/^http:\/\/127\.0\.0\.1:[0-9]+$/.test(site))
const lines = createInterface({ input: process.stdin })
const messages = lines[Symbol.asyncIterator]()
const browser = await { chromium, firefox, webkit }[engine].launch({ executablePath: binary })
let step = 'startup'
// Failure reports intentionally omit browser URLs and form data.
process.on('unhandledRejection', () => {
	console.log('failed', step + '-promise')
	process.exitCode = 1
})
try {
	const mobile = engine === 'webkit'
	const page = await browser.newPage({
		locale: 'zh-CN',
		viewport: mobile ? { width: 320, height: 680 } : { width: 1366, height: 820 },
		serviceWorkers: 'block',
	})
	page.setDefaultTimeout(12000)
	const seen = new Set()
	const errors = []
	page.on('pageerror', () => errors.push('event'))
	const endpoint = site + '/api/v2/auth/openid/synthetic_directory/callback'
	const redirect = site + '/auth/openid/synthetic_directory'
	const deepLink = '/calendar?date=2026-02-11&view=day'
	const provider = page.locator('button.provider', { hasText: 'Synthetic provider' })
	await page.route('**/*', async (route) => {
		const url = new URL(route.request().url())
		if (url.origin === site) return route.continue()
		if (url.origin !== 'https://signin.example.invalid:8443' || url.pathname !== '/tenant/authorize')
			return route.abort()
		const query = url.searchParams
		assert.equal(query.get('client_id'), 'test-internal')
		assert.equal(query.get('redirect_uri'), redirect)
		const state = query.get('state')
		const nonce = query.get('nonce')
		for (const item of [state, nonce]) {
			assert.ok(/^[a-f0-9]{64}$/.test(item) && !seen.has(item))
			seen.add(item)
		}
		console.log(seen.size === 2 ? 'start' : 'retry', nonce)
		const { value: code } = await messages.next()
		assert.ok(/^[a-f0-9]{32}$/.test(code))
		step = 'authorize-return'
		// A provider confirmation page keeps the real origin transition.
		// Playwright's WebKit adapter does not support a synthetic 302.
		const target = new URL(redirect)
		target.search = new URLSearchParams({ state, code }).toString()
		await route.fulfill({
			status: 200,
			contentType: 'text/html',
			body:
				'<!doctype html><meta name="referrer" content="no-referrer"><script>location.replace(' +
				JSON.stringify(target.href) +
				')</script>',
		})
	})
	step = 'entry'
	await page.goto(site + deepLink)
	step = 'initial-authorization'
	const first = page.waitForResponse(endpoint).catch(() => undefined)
	await provider.click()
	step = 'first-response'
	const initial = await first
	if (!initial) {
		const path = new URL(page.url()).pathname
		step = path.startsWith('/tenant/') ? 'provider' : path.includes('openid') ? 'callback' : 'no-callback'
		throw Error()
	}
	assert.equal(initial.status(), 412)
	step = 'restart'
	await expect(page.getByRole('alert').filter({ hasText: /两步|two-factor/ })).toBeVisible()
	await provider.click()
	step = 'factor'
	const otp = page.locator('[autocomplete="one-time-code"]')
	await expect(otp).toBeVisible()
	assert.equal(await page.evaluate(() => sessionStorage.getItem('astering.openid.pending')), null)
	assert.ok(!/code=|state=/.test(page.url()))
	assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1))
	console.log('verify')
	const { value: proof } = await messages.next()
	assert.ok(/^[0-9]{6}$/.test(proof))
	const accepted = page.waitForResponse(endpoint).catch(() => undefined)
	const user = page
		.waitForResponse((response) => response.url() === site + '/api/v2/user' && response.status() === 200)
		.catch(() => undefined)
	await otp.fill(proof)
	step = 'submit'
	await page.getByRole('button', { name: /完成登录|Finish sign-in/ }).click()
	const response = await accepted
	step = 'submit-' + response.status()
	assert.equal(response.status(), 200)
	step = 'profile'
	const profile = await (await user).json()
	assert.equal(profile.username, 'fixture-' + engine)
	assert.equal(profile.is_admin, false)
	step = 'resume-original-url'
	await page.waitForURL(site + deepLink)
	assert.equal(seen.size, 4)
	assert.equal(errors.length, 0)
	console.log('ready')
} catch {
	console.log('failed', step)
	process.exitCode = 1
} finally {
	lines.close()
	await browser.close()
}
