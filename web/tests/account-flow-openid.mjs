import assert from 'node:assert/strict'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { chromium, expect as baseExpect } from '@playwright/test'

const channel = createInterface({ input: process.stdin })
const lines = channel[Symbol.asyncIterator]()
const {
	site,
	issuer,
	host,
	pins,
	supplied,
	width,
	version,
	output,
	avatar,
	denied,
	localPassword,
	bookmark,
	expectHome,
} = JSON.parse((await lines.next()).value)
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
const deepLink = bookmark ?? (!legacy && width === 320 ? '/calendar?date=2026-02-11&view=day' : '/')
async function checkReturn(page) {
	stage = 'bookmark-address'
	await page.waitForURL(site + (expectHome ? '/' : deepLink))
	if (!bookmark) return
	stage = 'bookmark-view'
	if (expectHome) {
		await expect(page.locator('.desk')).toBeVisible()
		return
	}
	if (bookmark === '/teams') await expect(page.getByRole('region', { name: /^(Teams|团队)$/ })).toBeVisible()
	else await expect(page.getByRole('heading', { name: /^(Automations|自动化)$/, level: 1 })).toBeVisible()
}
let stage = 'starting'
let portraitRequests = 0

async function localAfterDecline(page, errors) {
	stage = 'local-login-after-decline'
	await page.locator('input[autocomplete="username"]').fill('mapper')
	await page.locator('input[autocomplete="current-password"]').fill(localPassword)
	const [exchange, profile] = await Promise.all([
		page.waitForResponse((response) => new URL(response.url()).pathname === '/api/v2/login'),
		page.waitForResponse((response) => new URL(response.url()).pathname === '/api/v2/user' && response.ok()),
		page.getByRole('button', { name: 'Sign in', exact: true }).tap(),
	])
	assert.equal(exchange.status(), 200)
	assert.equal((await profile.json()).username, 'mapper')
	await checkReturn(page)
	stage = 'local-workspace'
	await expect(page.locator('button.action.identity')).toBeVisible()
	await page.screenshot({
		path: join(output, bookmark ? '02-local-bookmark.png' : '02-authenticated-local-calendar.png'),
		animations: 'disabled',
	})
	assert.deepEqual(errors, [])
}

async function exercise() {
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
		if (url.origin + url.pathname === issuer + '/avatars/profile.png') portraitRequests++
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
	let exchanges = 0
	page.on('request', (request) => {
		if (new URL(request.url()).pathname === '/api/v2/auth/openid/synthetic_directory/callback') exchanges++
	})
	stage = 'site-document'
	await page.goto(site + (deepLink === '/' ? '/login' : deepLink))
	stage = 'site-login'
	const provider = page.getByRole('button', { name: /Synthetic provider/i })
	try {
		if (legacy) {
			const reload = page.getByRole('button', { name: 'Reload page', exact: true })
			await expect(provider.or(reload)).toBeVisible()
			if (await reload.isVisible()) await reload.click()
		}
		await expect(provider).toBeVisible()
	} catch {
		await page.screenshot({ path: join(output, 'unready-site.png'), animations: 'disabled' })
		throw new Error()
	}
	stage = 'issuer-navigation'
	await provider.click()
	stage = 'issuer-form'
	await expect(page.getByRole('heading', { name: 'Log in to your directory' })).toBeVisible()
	if (denied) {
		stage = 'issuer-denied-return'
		const denial = await Promise.all([
			page.waitForResponse(
				(response) => new URL(response.url()).origin === new URL(issuer).origin && response.status() === 303,
			),
			page.getByRole('button', { name: 'Decline access', exact: true }).click(),
		])
		assert.equal(denial[0].status(), 303)
		await page.waitForURL((url) => url.origin === site)
		if (legacy) await expect(page.getByText('access_denied', { exact: true })).toBeVisible()
		else {
			const notice = page.getByRole('alert')
			try {
				await expect(notice).toContainText('You declined access at the sign-in provider.')
			} catch (error) {
				await page.screenshot({
					path: join(output, 'unrecognized-declined-return.png'),
					animations: 'disabled',
				})
				throw error
			}
			await expect(notice).toBeFocused()
			await expect(provider).toBeInViewport()
			assert.equal(new URL(page.url()).search, '')
			assert.equal(await page.evaluate(() => sessionStorage.getItem('astering.openid.pending')), null)
		}
		await expect(page.getByText('Untrusted synthetic provider text', { exact: false })).toHaveCount(0)
		assert.equal(exchanges, 0)
		await page.screenshot({ path: join(output, '00-access-declined.png'), animations: 'disabled' })
		if (localPassword) {
			await localAfterDecline(page, errors)
			assert.equal(exchanges, 0)
			return
		}
		if (legacy) await page.goto(site + '/login')
		await expect(provider).toBeVisible()
		await provider.click()
		stage = 'issuer-reopened'
		await expect(page.getByRole('heading', { name: 'Log in to your directory' })).toBeVisible()
	}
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
	const receipt = await exchange
	assert.equal(receipt.status(), 200)
	const user = await profile
	assert.equal((await user.json()).username, 'fixture-agent')
	assert.equal(exchanges, 1)
	await checkReturn(page)
	assert.ok(!/\b(?:code|state|nonce)=/.test(page.url()))
	stage = 'workspace'
	const ui = legacy ? page.locator('[data-tour="account-menu"]') : page.locator('button.action.identity')
	await expect(ui).toBeVisible()
	await page.evaluate(() => document.fonts.ready)
	await page.screenshot({ path: join(output, '02-authenticated-workspace.png'), animations: 'disabled' })
	if (avatar) {
		stage = 'avatar-settings'
		await page.goto(site + '/user/settings/avatar')
		const managed = page.getByText('Your identity provider manages this avatar.', { exact: true })
		const refresh = page.getByRole('button', { name: 'Refresh avatar', exact: true })
		await expect(refresh).toBeVisible()
		await expect
			.poll(async () => {
				if (await managed.isVisible()) return true
				if (await refresh.isEnabled()) await refresh.click()
				return false
			})
			.toBe(true)
		stage = 'anonymous-avatar'
		const anonymous = await page.evaluate(async () => {
			const result = await fetch('/api/v2/avatar/fixture-agent?size=64', { credentials: 'omit' })
			return result.status
		})
		assert.equal(anonymous, 401)
		stage = 'avatar-rendering'
		const photo = page.getByRole('img', { name: 'Current avatar', exact: true })
		await expect(photo).toBeVisible()
		assert.deepEqual(
			await photo.evaluate(async (img) => {
				await img.decode()
				const canvas = document.createElement('canvas')
				const context = canvas.getContext('2d')
				context.drawImage(img, 0, 0, 1, 1)
				return {
					sameOrigin: img.src.startsWith(`blob:${location.origin}/`),
					pixel: [...context.getImageData(0, 0, 1, 1).data],
				}
			}),
			{ sameOrigin: true, pixel: [19, 82, 170, 255] },
		)
		assert.equal(portraitRequests, 0)
		assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
		await page.screenshot({ path: join(output, '03-issuer-avatar.png'), animations: 'disabled' })
	}
	assert.deepEqual(errors, [])
}
try {
	await exercise()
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
