import assert from 'node:assert/strict'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { chromium, expect as baseExpect } from '@playwright/test'

const channel = createInterface({ input: process.stdin })
const lines = channel[Symbol.asyncIterator]()
const { site, issuer, host, pins, supplied, width, version, output } = JSON.parse((await lines.next()).value)
assert.match(site, /^https:\/\/127\.0\.0\.1:\d+$/)
assert.equal(issuer, 'https://signin.example.invalid:8443/tenant')
assert.match(host, /^(?:172\.(?:1[6-9]|2[0-9]|3[01])|192\.168|10\.\d+)\.\d+\.\d+$/)
assert.ok(pins.every((pin) => /^[a-zA-Z0-9+/]{43}=$/.test(pin)))
const engine = await chromium.launch({
	args: [
		'--no-proxy-server',
		'--host-resolver-rules=MAP signin.example.invalid ' + host,
		'--ignore-certificate-errors-spki-list=' + pins.join(','),
	],
})
const expect = baseExpect.configure({ timeout: 10000 })
const legacy = version === 'legacy'
const deepLink = !legacy && width === 320 ? '/calendar?date=2026-02-11&view=day' : '/'
let stage = 'starting'

try {
	const page = await engine.newPage({
		locale: 'en',
		viewport: { width, height: width === 320 ? 720 : 1000 },
		isMobile: width === 320,
		hasTouch: width === 320,
		serviceWorkers: 'block',
		reducedMotion: 'reduce',
	})
	await page.route('**/*', (route) => {
		const url = new URL(route.request().url())
		return url.origin === site ||
			url.origin + url.pathname === issuer + '/authorize' ||
			['data:', 'blob:'].includes(url.protocol)
			? route.continue()
			: route.abort()
	})
	if (legacy)
		await page.addInitScript((base) => {
			if (location.origin !== base) return
			window.TESTING = true
			window.API_URL = base
			localStorage.setItem('API_URL', base)
		}, site)
	const errors = []
	page.on('pageerror', (error) => errors.push(error.name))
	stage = 'site-document'
	await page.goto(site + (deepLink === '/' ? '/login' : deepLink))
	stage = 'site-login'
	const provider = page.getByRole('button', { name: /Synthetic provider/i })
	try {
		await expect(provider).toBeVisible()
	} catch {
		await page.screenshot({ path: join(output, 'unready-site.png'), animations: 'disabled' })
		throw new Error()
	}
	stage = 'issuer-navigation'
	await provider.click()
	stage = 'issuer-form'
	await expect(page.getByRole('heading', { name: 'Log in to your directory' })).toBeVisible()
	const location = new URL(page.url())
	assert.equal(location.origin + location.pathname, issuer + '/authorize')
	assert.equal(location.searchParams.get('redirect_uri'), site + '/auth/openid/synthetic_directory')
	assert.ok(location.searchParams.get('state'))
	const nonce = location.searchParams.get('nonce')
	assert.ok(legacy ? nonce === null : nonce && /^[a-f0-9]{64}$/.test(nonce))
	assert.ok(await page.evaluate(() => isSecureContext && document.documentElement.scrollWidth <= innerWidth))
	await page.screenshot({ path: join(output, '01-issuer-form.png'), animations: 'disabled' })

	stage = 'reject-incorrect-credentials'
	const account = page.getByRole('textbox', { name: 'Directory account' })
	const password = page.getByLabel('Password', { exact: true })
	const submit = page.getByRole('button', { name: 'Sign in and continue' })
	await account.fill('lab-directory')
	await password.fill('deliberately-incorrect')
	await submit.click()
	await expect(page.getByRole('alert')).toContainText('Account or password did not match.')

	stage = 'provider-receipt'
	console.log('prepare', nonce ?? '-')
	assert.equal((await lines.next()).value, 'ready')
	const exchange = page.waitForResponse(
		(response) => new URL(response.url()).pathname === '/api/v2/auth/openid/synthetic_directory/callback',
	)
	const profile = page.waitForResponse(
		(response) => new URL(response.url()).pathname === '/api/v2/user' && response.status() === 200,
	)
	await account.fill('lab-directory')
	await password.fill(supplied)
	await submit.click()

	stage = 'callback'
	assert.equal((await exchange).status(), 200)
	assert.equal((await (await profile).json()).username, 'fixture-agent')
	await page.waitForURL(site + deepLink)
	assert.ok(!/\b(?:code|state|nonce)=/.test(page.url()))
	stage = 'workspace'
	const ui = legacy ? page.locator('[data-tour="account-menu"]') : page.locator('.identity')
	await expect(ui).toBeVisible()
	await page.evaluate(() => document.fonts.ready)
	await page.screenshot({ path: join(output, '02-authenticated-workspace.png'), animations: 'disabled' })
	assert.deepEqual(errors, [])
	console.log('complete')
} catch (error) {
	if (typeof error?.message === 'string') {
		const network = error.message
			.match(/net::(ERR_[A-Z_]+)/)?.[1]
			?.toLowerCase()
			.replaceAll('_', '-')
		if (network) stage += '-' + network
	}
	console.log('failed', stage)
	process.exitCode = 1
} finally {
	channel.close()
	await engine.close()
}
