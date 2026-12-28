// Real Dex with a new in-memory credential for every run. Do not retain
// screenshots of a form with a password, or log callback query strings.
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { chromium, expect as check } from '@playwright/test'

const chunks = []
for await (const chunk of process.stdin) chunks.push(chunk)
const { site, issuer, host, callback, pins, supplied, width, version, output } = JSON.parse(
	Buffer.concat(chunks).toString(),
)
assert.match(site, /^https:\/\/127\.0\.0\.1:\d+$/u)
assert.equal(issuer, 'https://signin.example.invalid:8443/tenant')
assert.match(host, /^(?:172\.(?:1[6-9]|2[0-9]|3[01])|192\.168|10\.\d+)\.\d+\.\d+$/)
assert.equal(callback, 'synthetic_directory')
assert.ok(pins.length === 2 && pins.every((pin) => /^[a-zA-Z0-9+/]{43}=$/.test(pin)))
const browser = await chromium.launch({
	args: [
		'--no-proxy-server',
		'--host-resolver-rules=MAP signin.example.invalid ' + host,
		'--ignore-certificate-errors-spki-list=' + pins.join(','),
	],
})
const expect = check.configure({ timeout: 15000 })
const legacy = version === 'legacy'
function mark(step) {
	console.log(step)
}
try {
	const page = await browser.newPage({
		locale: 'en',
		viewport: { width, height: width > 400 ? 900 : 770 },
		isMobile: width < 400,
		hasTouch: width < 400,
		serviceWorkers: 'block',
		reducedMotion: 'reduce',
	})
	page.setDefaultTimeout(15500)
	const errors = []
	const other = []
	let exchanges = 0
	page.on('pageerror', (err) => errors.push(err.name))
	page.on('requestfailed', (request) => {
		if (request.failure()?.errorText === 'net::ERR_NETWORK_CHANGED') mark('network-changed')
	})
	page.on('response', (response) => {
		const url = new URL(response.url())
		if (url.origin === site && url.pathname === '/api/v2/auth/openid/' + callback + '/callback') exchanges++
	})
	await page.route('**/*', (route) => {
		const url = new URL(route.request().url())
		if (url.origin === site || url.href.startsWith(issuer + '/') || ['data:', 'blob:'].includes(url.protocol))
			return route.continue()
		other.push(url.protocol)
		return route.abort()
	})
	if (legacy)
		await page.addInitScript((base) => {
			if (location.origin !== base) return
			window.TESTING = true
			window.API_URL = base
			localStorage.setItem('API_URL', base)
		}, site)
	mark('provider-list')
	const info = page.waitForResponse((r) => new URL(r.url()).pathname.endsWith('/info') && r.ok())
	await page.goto(site + '/login')
	mark('site-info')
	const providers = (await (await info).json()).auth.openid_connect.providers
	assert.deepEqual(
		providers.map((p) => p.name),
		['Dex'],
	)
	const provider = page.getByRole('button', { name: /\bDex\b/i })
	mark('provider-button')
	if (legacy) {
		const reload = page.getByRole('button', { name: 'Reload page', exact: true })
		await expect(provider.or(reload)).toBeVisible()
		if (await reload.isVisible()) await reload.click()
	}
	await expect(provider).toBeVisible()
	mark('issuer')
	await provider.click()
	await page.waitForURL((u) => u.href.startsWith(issuer + '/auth/'))
	await expect(page.locator('h2')).toContainText('Log in to Your Account')
	assert.equal(exchanges, 0)
	await page.screenshot({ path: join(output, version + '-login.png'), animations: 'disabled' })
	mark('issuer-form')
	await page.locator('#login').fill('test@example.com')
	await page.locator('#password').fill(supplied)
	const seen = page.waitForResponse(
		(r) => new URL(r.url()).pathname === '/api/v2/auth/openid/' + callback + '/callback',
	)
	const user = page.waitForResponse((r) => new URL(r.url()).pathname === '/api/v2/user' && r.ok())
	await page.locator('#submit-login').click()
	mark('callback')
	const status = (await seen).status()
	if (status !== 200) mark('exchange-rejected')
	assert.equal(status, 200)
	const person = await (await user).json()
	assert.equal(person.email, 'test@example.com')
	assert.ok(person.id > 0)
	mark('workspace')
	await page.waitForURL(site + '/')
	const anchor = page.locator(legacy ? '[data-tour="account-menu"]' : '.identity')
	await expect(anchor).toBeVisible()
	if (legacy) {
		await expect(page.locator('main.app-content .content h1')).toContainText('test')
		await expect(page.locator('.show-tasks h2')).toContainText('Current Tasks')
	} else {
		await expect(page.locator('#main-content')).toBeVisible()
		await expect(page.locator('#main-content h1').first()).toBeVisible()
	}
	await page.evaluate(() => document.fonts.ready)
	await page.screenshot({ path: join(output, version + '-workspace.png'), animations: 'disabled' })
	mark('new-document')
	const read = page.waitForResponse((r) => new URL(r.url()).pathname === '/api/v2/user' && r.ok())
	await page.reload()
	assert.equal((await (await read).json()).id, person.id)
	await expect(anchor).toBeVisible()
	assert.equal(new URL(page.url()).search, '')
	assert.equal(exchanges, 1)
	assert.deepEqual(errors, [])
	assert.deepEqual(other, [])
	mark('authenticated')
} finally {
	await browser.close()
}
