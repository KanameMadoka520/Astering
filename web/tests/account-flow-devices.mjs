import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { chromium, expect as baseExpect, request } from '@playwright/test'

const { home, version, password, output, width, probe, race, channel } = JSON.parse(readFileSync(0, 'utf8'))
assert.match(home, /^https:\/\/127\.0\.0\.1:\d+$/)
const expect = baseExpect.configure({ timeout: 9500 })
const legacy = version === 'legacy'
const zh = width === 390
const lang = zh ? 'zh-CN' : 'en'
const title = ['Airfield dispatch', 'Harbor manifest']
const people = ['mapper', 'visitor']
const labels = {
	account: zh ? '账户与显示' : 'Account and display',
	switcher: zh ? '切换账号' : 'Switch account',
	remember: zh ? '记住当前账号' : 'Remember this account',
	add: zh ? '添加另一个账号' : 'Add another account',
	rememberAndSwitch: zh ? '记住此账号并切换' : 'Remember and switch',
	remove: zh ? '移除并退出' : 'Remove and sign out',
	forget: zh ? '从此设备移除 ' : 'Forget ',
	all: legacy
		? zh
			? '退出本设备的所有账号'
			: 'Sign out all device accounts'
		: zh
			? '退出此浏览器全部账号'
			: 'Sign out all accounts in this browser',
	confirm: zh ? '确认全部退出' : 'Confirm sign out all',
}
const browser = await chromium.launch()
const setup = await request.newContext({ ignoreHTTPSErrors: true })
const calls = []
const errors = []
const button = (root, name) => root.getByRole('button', { name, exact: true })
const username = (page) => page.locator('input[autocomplete=username], #username')
const avatar = (page) => page.locator(legacy ? '[data-tour="account-menu"]' : '.identity')
const remembered = (root) => root.locator(legacy ? '.account-switcher__accounts li' : '.remember')

function claims(token) {
	assert.ok(typeof token === 'string' && token.split('.').length === 3, 'response includes access proof')
	const { id, sid } = JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString('utf8'))
	assert.ok(
		Number.isSafeInteger(id) && typeof sid === 'string' && sid.length,
		'proof contains identity and session',
	)
	return { id, sid }
}

async function seed(index) {
	const login = await setup.post(home + '/api/v2/login', { data: { username: people[index], password } })
	assert.equal(login.status(), 200)
	const { token } = await login.json()
	const headers = { Authorization: 'Bearer ' + token }
	const langChange = await setup.patch(home + '/api/v2/user/settings/general', {
		headers: { ...headers, 'Content-Type': 'application/merge-patch+json' },
		data: { language: lang },
	})
	assert.ok([200, 204, 304].includes(langChange.status()), 'update synthetic language')
	const project = await setup.post(home + '/api/v2/projects', { headers, data: { title: title[index] } })
	assert.ok(project.ok(), 'create private synthetic project')
	return claims(token).id
}

async function page(context) {
	const tab = await context.newPage()
	tab.on('pageerror', (error) => errors.push(error.name))
	tab.on('response', (response) => {
		const url = new URL(response.url())
		if (url.origin === home && url.pathname.startsWith('/api/v2/user/account-sessions'))
			calls.push([url.pathname.split('/').pop(), response.status()])
		else if (url.origin === home && url.pathname === '/api/v2/login') calls.push(['login', response.status()])
	})
	return tab
}

async function signIn(tab, index) {
	await expect(username(tab)).toBeVisible()
	await username(tab).fill(people[index])
	await tab.locator('#password').fill(password)
	const waiting = tab.waitForResponse(
		(response) =>
			new URL(response.url()).pathname === '/api/v2/login' && response.request().method() === 'POST',
		{ timeout: 10000 },
	)
	void waiting.catch(() => {})
	await tab.locator(legacy ? '.login-submit' : 'button[type=submit]').click()
	const response = await waiting
	assert.equal(response.status(), 200, 'interactive browser login')
	const proof = claims((await response.json()).token)
	await expect(avatar(tab)).toBeVisible()
	return proof
}

async function projects(tab, index) {
	await tab.goto(home + '/projects')
	await expect(tab.getByText(title[index], { exact: true }).first()).toBeVisible()
	await expect(tab.getByText(title[1 - index], { exact: true })).toHaveCount(0)
}

async function chooser(tab) {
	await avatar(tab).click()
	await button(tab, labels.switcher).click()
	return tab.getByRole('dialog', { name: labels.switcher })
}

async function screenshot(tab, name) {
	await tab.evaluate(() => document.fonts.ready)
	assert.ok(await tab.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), 'viewport fits')
	await tab.screenshot({ path: join(output, name + '.png'), animations: 'disabled' })
}

async function cookieCheck(context) {
	const cookies = await context.cookies()
	const device = cookies.find((cookie) => cookie.name === '__Host-aster_device_accounts')
	assert.ok(device?.httpOnly && device.secure && device.sameSite === 'Lax' && device.path === '/')
	const refresh = cookies.filter((cookie) => cookie.name === 'vikunja_refresh_token')
	assert.deepEqual(refresh.map((cookie) => cookie.path).sort(), [
		'/api/v1/user/token/refresh',
		'/api/v2/user/token/refresh',
	])
	assert.ok(refresh[0].value && refresh[0].value === refresh[1].value)
	assert.ok(refresh.every((cookie) => cookie.httpOnly && cookie.secure && cookie.sameSite === 'Lax'))
}

async function switchTo(tab, index) {
	await button(tab, labels.account).click()
	await button(tab, labels.rememberAndSwitch).click()
	await expect(remembered(tab)).toHaveCount(2)
	await remembered(tab).filter({ hasText: people[index] }).getByRole('button').first().click()
	await expect(avatar(tab)).toBeVisible()
}

async function raceSwitch(tab, peer, ids) {
	await peer.goto(home + '/user/settings/general')
	const draft = peer.getByRole('textbox', { name: zh ? '显示名称' : 'Display name' })
	await draft.fill('Unsaved account preference')
	const writes = []
	peer.on('request', (request) => {
		const path = new URL(request.url()).pathname
		if (!['GET', 'HEAD'].includes(request.method()) && path !== '/api/v2/user/token/refresh')
			writes.push(path)
	})
	const delayed = Promise.withResolvers()
	const unblocked = Promise.withResolvers()
	let waiting = true
	const hold = async (route) => {
		const candid = claims(route.request().headers().authorization.slice(7))
		if (!waiting || candid.id !== ids[1]) return route.continue()
		waiting = false
		const response = await route.fetch()
		delayed.resolve(response.status())
		await unblocked.promise
		await route.fulfill({ response }).catch(() => {})
	}
	await peer.route('**/api/v2/user', hold)
	try {
		await switchTo(tab, 1)
		await expect.poll(() => waiting).toBe(false)
		assert.equal(await delayed.promise, 200, 'old profile was available at the server')
		await expect(draft).toHaveCount(0)
		await expect(avatar(peer)).toHaveCount(0)
		await switchTo(tab, 0)
		await expect(avatar(peer)).toBeVisible()
		unblocked.resolve()
		await projects(peer, 0)
		await expect(draft).toHaveCount(0)
	} finally {
		unblocked.resolve()
		await peer.unroute('**/api/v2/user', hold)
	}
	let refreshAttempts = 0
	const refresh = async (route) => {
		refreshAttempts++
		if (refreshAttempts === 1) return route.fulfill({ status: 503, json: {} })
		return route.continue()
	}
	await peer.route('**/api/v2/user/token/refresh', refresh)
	await switchTo(tab, 1)
	await expect(
		peer.getByText(zh ? '无法恢复登录。' : 'Unable to restore your session.', { exact: false }),
	).toBeVisible()
	await expect(peer.getByText(title[0], { exact: true })).toHaveCount(0)
	await button(peer, zh ? '重试' : 'Retry').click()
	await expect(avatar(peer)).toBeVisible()
	assert.equal(refreshAttempts, 2, 'one failed refresh and one explicit retry')
	await peer.unroute('**/api/v2/user/token/refresh', refresh)
	await projects(peer, 1)
	await switchTo(tab, 0)
	await expect(avatar(peer)).toBeVisible()
	assert.deepEqual(writes, [], 'old preference drafts and submissions are never replayed')
	console.log(version, width, channel, 'PASS rapid switches, late profile, failed refresh and explicit retry')
}

try {
	const ids = [await seed(0), await seed(1)]
	const context = await browser.newContext({
		ignoreHTTPSErrors: true,
		serviceWorkers: 'block',
		locale: lang,
		viewport: { width, height: zh ? 844 : 1000 },
		hasTouch: zh,
		isMobile: zh,
		reducedMotion: 'reduce',
	})
	await context.route('**/*', (route) => {
		const url = new URL(route.request().url())
		return url.origin === home || ['data:', 'blob:'].includes(url.protocol) ? route.continue() : route.abort()
	})
	if (legacy)
		await context.addInitScript((origin) => {
			if (location.origin !== origin) return
			window.TESTING = true
			window.API_URL = origin
			localStorage.setItem('API_URL', origin)
		}, home)
	const tab = await page(context)
	await tab.goto(home + '/login')
	const first = await signIn(tab, 0)
	assert.ok(first.id === ids[0])
	await projects(tab, 0)
	if (legacy) {
		const dialog = await chooser(tab)
		await button(dialog, labels.remember).click()
		await expect(remembered(dialog)).toHaveCount(1)
		await button(dialog, labels.add).click()
		await expect(tab).toHaveURL(/\/login\?addAccount=1/)
	} else {
		await button(tab, labels.account).click()
		await button(tab, labels.rememberAndSwitch).click()
		await expect(remembered(tab)).toHaveCount(1)
	}
	const second = await signIn(tab, 1)
	assert.ok(second.id === ids[1] && second.sid !== first.sid)
	await projects(tab, 1)
	const peer = await page(context)
	if (race)
		await peer.addInitScript(
			({ channel }) => {
				// A browser without Web Locks can still receive an invalidation
				// while an earlier profile response is in flight.
				Object.defineProperty(navigator, 'locks', { value: undefined })
				if (channel === 'storage') Object.defineProperty(window, 'BroadcastChannel', { value: undefined })
			},
			{ channel },
		)
	await projects(peer, 1)
	await peer.evaluate(() => (window.__deviceJourney = true))
	const switching = tab.waitForResponse(
		(response) =>
			new URL(response.url()).pathname === '/api/v2/user/account-sessions/switch' && response.ok(),
	)
	if (legacy) {
		const dialog = await chooser(tab)
		await expect(remembered(dialog)).toHaveCount(2)
		await screenshot(tab, '01-device-switcher')
		await dialog.locator('.account-switcher__select').filter({ hasText: people[0] }).click()
	} else {
		await button(tab, labels.account).click()
		await button(tab, labels.rememberAndSwitch).click()
		await expect(remembered(tab)).toHaveCount(2)
		await screenshot(tab, '01-device-switcher')
		await remembered(tab).filter({ hasText: people[0] }).getByRole('button').first().click()
	}
	const selected = claims((await (await switching).json()).token)
	assert.ok(selected.id === first.id && selected.sid === first.sid, 'reuse the remembered session')
	await expect(peer.getByText(title[1], { exact: true })).toHaveCount(0)
	assert.ok(await peer.evaluate(() => window.__deviceJourney), 'switch keeps peer document')
	if (legacy || !probe) await expect(avatar(peer)).toBeVisible()
	else await expect(username(peer)).toBeVisible()
	await projects(tab, 0)
	await projects(peer, 0)
	await cookieCheck(context)
	const refreshed = await tab.evaluate(
		async ({ id, sid, legacyClient }) => {
			const response = await fetch('/api/v2/user/token/refresh', { method: 'POST', credentials: 'include' })
			const { token } = await response.json()
			if (!response.ok || !token) return false
			const segment = token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/')
			const claims = JSON.parse(atob(segment))
			if (legacyClient) localStorage.setItem('token', token)
			return (
				claims.id === id &&
				claims.sid === sid &&
				!document.cookie.includes('vikunja_refresh_token') &&
				!document.cookie.includes('aster_device_accounts')
			)
		},
		{ ...first, legacyClient: legacy },
	)
	assert.ok(refreshed, 'both tabs select the same SID and JavaScript cannot see the cookies')
	if (race) await raceSwitch(tab, peer, ids)
	console.log(
		version,
		width,
		'PASS switch and refresh reuse selected SID, private data is removed in peer tab',
	)

	if (legacy) {
		const dialog = await chooser(tab)
		const row = remembered(dialog).filter({ hasText: people[1] })
		await row.locator('.account-switcher__remove').click()
		await button(row, labels.remove).click()
		await expect(remembered(dialog)).toHaveCount(1)
		await button(dialog, labels.all).click()
		await button(dialog.locator('.account-switcher__confirmation'), labels.all).click()
	} else {
		await button(tab, labels.account).click()
		await button(tab, labels.rememberAndSwitch).click()
		await button(tab, labels.forget + people[1]).click()
		await expect(remembered(tab)).toHaveCount(1)
		await remembered(tab).filter({ hasText: people[0] }).getByRole('button').first().click()
		await button(tab, labels.account).click()
		await button(tab, labels.all).click()
		await button(tab.getByRole('dialog', { name: labels.all, exact: true }), labels.confirm).click()
	}
	await expect(username(tab)).toBeVisible()
	await expect(username(peer)).toBeVisible()
	await expect(remembered(tab)).toHaveCount(0)
	const credentialCookies = async () =>
		(await context.cookies())
			.filter((cookie) => ['__Host-aster_device_accounts', 'vikunja_refresh_token'].includes(cookie.name))
			.map(({ name, path }) => [name, path])
	await expect.poll(credentialCookies).toEqual([])
	for (const name of ['remember', 'switch', 'forget', 'clear'])
		assert.ok(
			calls.some(([type, status]) => type === name && status >= 200 && status < 300),
			name,
		)
	assert.deepEqual(errors, [])
	console.log(version, width, 'PASS forget and sign out all remove device and legacy refresh cookies')
} catch (error) {
	console.log(version, width, 'receipt statuses', calls)
	throw error
} finally {
	await setup.dispose()
	await browser.close()
}
