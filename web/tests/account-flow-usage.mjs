import assert from 'node:assert/strict'
import { join } from 'node:path'
import { chromium, expect } from '@playwright/test'

const {
	USAGE_ORIGIN: origin,
	USAGE_LIMITED: limited,
	USAGE_EVIDENCE: output,
	USAGE_VERSION: version,
	SYNTHETIC_LAB_LOGIN: password,
} = process.env
const legacy = version === 'legacy'
for (const target of [origin, limited]) assert.equal(new URL(target).hostname, '127.0.0.1')
assert.notEqual(origin, limited)
const base = '/api/v2'
const usage = '/user/settings/usage'
const users = base + '/system/usage/users'
const access = base + '/system/usage/access'
const browser = await chromium.launch()
const interruptions = new WeakMap()
let stage = 'setup'

async function actor(username, width, zh) {
	const context = await browser.newContext({
		locale: zh ? 'zh-CN' : 'en-US',
		viewport: { width, height: 900 },
		reducedMotion: 'reduce',
		serviceWorkers: 'block',
		hasTouch: width < 600,
		isMobile: width < 600,
	})
	const signed = await context.request.post(origin + base + '/login', { data: { username, password } })
	assert.equal(signed.status(), 200)
	const { token } = await signed.json()
	assert.ok(token)
	if (legacy)
		await context.addInitScript(
			({ origin, token }) => {
				localStorage.setItem('API_URL', origin)
				localStorage.setItem('token', token)
			},
			{ origin, token },
		)
	const request = (path, data, method, headers = {}, target = origin) =>
		context.request.fetch(target + base + path, {
			method: method ?? (data === undefined ? 'GET' : 'POST'),
			data,
			headers: { authorization: 'Bearer ' + token, ...headers },
			maxRedirects: 0,
		})
	const prefs = await request('/user/settings/general', { language: zh ? 'zh-CN' : 'en' }, 'PATCH', {
		'content-type': 'application/merge-patch+json',
	})
	assert.ok(prefs.ok())
	await context.route('**/*', (route) => {
		const url = new URL(route.request().url())
		return url.origin === origin || ['blob:', 'data:'].includes(url.protocol)
			? route.continue()
			: route.abort()
	})
	const page = await context.newPage()
	page.on('requestfailed', (request) => {
		if (request.failure()?.errorText.includes('ERR_NETWORK_CHANGED'))
			interruptions.set(page, (interruptions.get(page) ?? 0) + 1)
	})
	return { context, page, request }
}

async function go(page, path, ready) {
	for (let retry = 0; retry < 3; retry++) {
		const before = interruptions.get(page) ?? 0
		try {
			await page.goto(origin + path)
			await ready.waitFor({ timeout: 12_000 })
			return
		} catch (error) {
			if (!error.message.includes('ERR_NETWORK_CHANGED') && (interruptions.get(page) ?? 0) === before)
				throw error
			console.log(version, stage, 'ERR_NETWORK_CHANGED during read navigation')
			await page.waitForTimeout(500 * (retry + 1))
		}
	}
	throw new Error('Loopback navigation repeatedly interrupted')
}

async function shot(page, name) {
	await page.evaluate(() => document.fonts.ready)
	assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), name)
	await page.screenshot({ path: join(output, name + '.png'), animations: 'disabled' })
}

const rows = (page) => page.locator(legacy ? '.usage-account' : '.mg-items article:has(.entry)')
const overview = (page) => page.locator(legacy ? '.usage-overview' : '.mg-stack > .status-grid')
const control = (page, name) => page.getByRole('button', { name, exact: true })
const refresh = (page, zh) =>
	control(page, zh ? (legacy ? '刷新快照' : '刷新') : legacy ? 'Refresh snapshot' : 'Refresh')
const wasRead = (path) => (response) => new URL(response.url()).pathname === path && response.ok()

async function observeForeground(page) {
	const scheduled = page.waitForResponse(wasRead(users), { timeout: 8000 })
	await page.clock.fastForward(61_000)
	await scheduled
	await expect(rows(page).first()).toBeVisible()
	let attempts = 0
	const count = (request) => {
		if (new URL(request.url()).pathname === users) attempts++
	}
	page.on('request', count)
	await page.evaluate(() => {
		Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' })
		document.dispatchEvent(new Event('visibilitychange', { bubbles: true }))
	})
	await page.clock.fastForward(61_000)
	assert.equal(attempts, 0)
	const visible = page.waitForResponse(wasRead(users), { timeout: 8000 })
	await page.evaluate(() => {
		delete document.visibilityState
		document.dispatchEvent(new Event('visibilitychange', { bubbles: true }))
	})
	await visible
	await expect(rows(page).first()).toBeVisible()
	assert.equal(attempts, 1)
	page.off('request', count)
	console.log(
		version,
		'60-second visible refresh, hidden activity suppressed and one read on synthetic visibility recovery',
	)
}

async function readonlySnapshot() {
	stage = 'build-private-snapshot'
	const desktop = await actor('reader', 1440, false)
	for (let index = 0; index < 3; index++) {
		const created = await desktop.request('/projects', { title: `Fixture usage project ${index + 1}` })
		assert.ok(created.ok())
		const project = await created.json()
		if (index === 0) {
			for (let task = 1; task <= 2; task++) {
				assert.ok(
					(await desktop.request('/projects/' + project.id + '/tasks', { title: `Usage task ${task}` })).ok(),
				)
			}
		}
	}
	const scope = await desktop.request('/system/usage/access')
	assert.equal((await scope.json()).can_view_usage, true)
	assert.equal((await (await desktop.request('/user')).json()).is_admin === true, false)
	assert.equal((await desktop.request('/system/accounts')).status(), 403)
	const snapshot = await desktop.request('/system/usage/users?q=reader')
	assert.equal(snapshot.status(), 200)
	assert.match(snapshot.headers()['cache-control'], /no-store/i)
	const readonly = (await snapshot.json()).items.find((row) => row.username === 'reader')
	assert.ok(readonly.projects_owned >= 3 && readonly.tasks_owned >= 2)
	for (const privateField of ['email', 'password', 'mcp_servers', 'connections'])
		assert.ok(!(privateField in readonly))

	for (const [width, zh] of [
		[1440, false],
		[390, true],
	]) {
		stage = `snapshot-${width}`
		const client = zh ? await actor('reader', width, zh) : desktop
		const { page } = client
		if (!zh) await page.clock.install()
		await go(page, usage, overview(page))
		await expect(overview(page)).toBeVisible()
		const row = rows(page).filter({
			has: legacy
				? page.locator('.usage-identity span').filter({ hasText: /^reader\s+·\s+#/ })
				: page.locator('.entry p').filter({ hasText: /^@reader\s+·/ }),
		})
		const primary = row.locator(legacy ? '.usage-primary dd' : '.metrics .mg-count')
		await expect(primary.first()).toHaveText(String(readonly.projects_owned))
		await expect(primary.nth(1)).toHaveText(String(readonly.tasks_owned))
		await row.locator('summary').click()
		await expect(row.locator(legacy ? '.usage-details dl' : '.record dl')).toBeVisible()
		await expect(row.getByRole('button', { name: /disable|history|停用|查看记录/i })).toHaveCount(0)
		await expect(page.locator('a[href="/user/settings/accounts"]')).toHaveCount(0)
		await shot(page, `site-usage-${width}`)
		const search = page.getByRole('searchbox', {
			name: zh ? (legacy ? '查找账户' : '查找账号') : legacy ? 'Find an account' : 'Find account',
		})
		await search.fill('no-matching-fixture-account')
		if (!legacy) await search.press('Enter')
		await expect(rows(page)).toHaveCount(0)
		const empty = zh
			? legacy
				? '没有符合当前条件的账户。'
				: '没有找到符合条件的账号。'
			: legacy
				? 'No accounts match these filters.'
				: 'No accounts match your filters.'
		await expect(page.getByText(empty, { exact: true })).toBeVisible()
		await expect(search).toBeFocused()
		await search.fill('')
		if (!legacy) await search.press('Enter')
		await expect(row).toBeVisible()
		if (zh) await client.context.close()
		else await observeForeground(page)
	}
	console.log(
		version,
		'read-only snapshot agrees with backend, mobile and desktop filters keep focus and account-management writes stay unavailable',
	)
	return desktop
}

async function failedAndRevoked(client) {
	const { page, request, context } = client
	const surface = page.locator(legacy ? '.usage-page' : '.mg-console')
	let view = 'failed'
	let denied = 0
	let rerouted = 0
	let releaseAccess
	const holdAccess = new Promise((resolve) => {
		releaseAccess = resolve
	})
	await page.route(
		(url) => [users, access].includes(url.pathname),
		async (route) => {
			const url = new URL(route.request().url())
			if (view === 'failed' && url.pathname === users)
				return route.fulfill({ status: 500, json: { message: 'Fixture response withheld' } })
			if (view !== 'revoked') return route.continue()
			if (url.pathname === access) await holdAccess
			const response = await route.fetch({
				url: limited + url.pathname + url.search,
				maxRetries: 0,
				maxRedirects: 0,
			})
			denied += Number(response.status() === 403)
			rerouted++
			return route.fulfill({ response })
		},
	)
	stage = 'failed-refresh'
	await refresh(page, false).click()
	await expect(surface.getByRole('alert')).toBeVisible()
	await expect(rows(page)).toHaveCount(0)
	await expect(overview(page)).toHaveCount(0)
	await shot(page, 'site-usage-failed-refresh')
	view = 'restored'
	await refresh(page, false).click()
	await expect(rows(page).first()).toBeVisible()
	if (!legacy) {
		stage = 'offline-and-reconnected'
		await context.setOffline(true)
		await expect(surface.getByRole('status')).toContainText('Offline')
		await expect(rows(page)).toHaveCount(0)
		await expect(overview(page)).toHaveCount(0)
		const reconnected = page.waitForResponse(wasRead(users), { timeout: 8000 })
		await context.setOffline(false)
		await reconnected
		await expect(rows(page).first()).toBeVisible()
	}

	stage = 'actual-permission-revocation'
	const reduced = await request('/system/usage/access', undefined, 'GET', {}, limited)
	assert.equal((await reduced.json()).can_view_usage, false)
	assert.equal((await request('/system/usage/users', undefined, 'GET', {}, limited)).status(), 403)
	view = 'revoked'
	try {
		const check = page.waitForRequest((request) => new URL(request.url()).pathname === access, {
			timeout: 8000,
		})
		await refresh(page, false).click()
		await check
		await expect(refresh(page, false)).toBeDisabled()
		await expect(rows(page)).toHaveCount(0)
		await expect(overview(page)).toHaveCount(0)
	} finally {
		releaseAccess()
	}
	await expect(surface.getByRole('alert')).toBeVisible()
	await expect(rows(page)).toHaveCount(0)
	await expect(overview(page)).toHaveCount(0)
	assert.equal(rerouted, 1)
	assert.equal(denied, 0)
	await expect(page.locator('a[href="/user/settings/usage"]')).toHaveCount(0)
	console.log(
		version,
		'one failed refresh hides the whole snapshot and recovers; a real read-only grant removal then clears private rows',
		{ checks: rerouted, rejectedSnapshots: denied },
	)
	await shot(page, 'site-usage-revoked')
}

try {
	const reader = await readonlySnapshot()
	await failedAndRevoked(reader)
	await reader.context.close()
	stage = 'ungranted-account'
	const visitor = await actor('visitor', 390, false)
	assert.equal((await (await visitor.request('/system/usage/access')).json()).can_view_usage, false)
	let snapshots = 0
	visitor.page.on('request', (request) => {
		if (new URL(request.url()).pathname === users) snapshots++
	})
	await go(visitor.page, usage, visitor.page.getByRole('alert'))
	await expect(visitor.page.getByRole('alert')).toBeVisible()
	await expect(rows(visitor.page)).toHaveCount(0)
	assert.equal(snapshots, 0)
	await visitor.context.close()
	console.log(version, 'an ungranted second account cannot read a snapshot or trigger its private data query')
} catch (error) {
	console.log(version, stage)
	throw error
} finally {
	await browser.close()
}
