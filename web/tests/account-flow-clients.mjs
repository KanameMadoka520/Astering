import assert from 'node:assert/strict'
import { join } from 'node:path'
import { chromium, firefox, webkit, request as apiRequest, expect as baseExpect } from '@playwright/test'

const {
	LAB_ORIGIN: origin,
	LAB_DATABASE: database,
	ACCOUNT_CLIENTS_EVIDENCE: output,
	ACCOUNT_VERSION: version,
	ACCOUNT_CLIENTS_SUITE: suite,
	ACCOUNT_TEST_MAILBOX: inbox,
	SYNTHETIC_LAB_LOGIN: password,
	ENGINE: engine,
} = process.env
assert.match(origin, /^http:\/\/127\.0\.0\.1:\d+$/)
assert.match(database, /^rehearsal_[0-9a-f]{12}_b$/)
assert.ok(password && !process.env.DATABASE_URL)
const legacy = version === 'legacy'
const api = origin + '/api/v2'
const settings = '/user/settings/'
const expect = baseExpect.configure({ timeout: 12_000 })
const browser = await { chromium, firefox, webkit }[engine].launch({
	executablePath: process.env.BROWSER_PATH,
})
const protocol = await apiRequest.newContext({ maxRedirects: 0 })
const button = (root, name) => root.getByRole('button', { name, exact: true })
const dialog = (page) => page.locator('dialog[open]').last()
const interruptions = new WeakMap()
let stage = 'setup'

async function actor(username, width = 390, agent, interactive = true) {
	const context = await browser.newContext({
		locale: 'en-US',
		viewport: { width, height: 900 },
		userAgent: agent,
		reducedMotion: 'reduce',
		serviceWorkers: 'block',
		hasTouch: width < 600,
		isMobile: width < 600 && engine !== 'firefox',
	})
	await context.route('**/*', (route) => {
		const url = new URL(route.request().url())
		return url.origin === origin || ['blob:', 'data:'].includes(url.protocol)
			? route.continue()
			: route.abort()
	})
	const login = await context.request.post(api + '/login', {
		data: { username, password },
		headers: agent ? { 'User-Agent': agent } : {},
	})
	assert.equal(login.status(), 200)
	const { token } = await login.json()
	assert.ok(token)
	if (legacy)
		await context.addInitScript(
			({ origin, token }) => {
				localStorage.setItem('API_URL', origin)
				if (!sessionStorage.getItem('signed-in-for-fixture')) {
					localStorage.setItem('token', token)
					sessionStorage.setItem('signed-in-for-fixture', 'yes')
				}
			},
			{ origin, token },
		)
	const request = (path, data, method, headers = {}) =>
		context.request.fetch(api + path, {
			method: method ?? (data === undefined ? 'GET' : 'POST'),
			data,
			headers: { Authorization: 'Bearer ' + token, ...headers },
			maxRedirects: 0,
		})
	if (interactive) {
		const profile = await request('/user/settings/general', { language: 'en' }, 'PATCH', {
			'content-type': 'application/merge-patch+json',
		})
		assert.ok(profile.ok(), 'language fixture: HTTP ' + profile.status())
	}
	const page = await context.newPage()
	page.on('requestfailed', (request) => {
		if (request.failure()?.errorText.includes('ERR_NETWORK_CHANGED'))
			interruptions.set(page, (interruptions.get(page) ?? 0) + 1)
	})
	return { context, page, request }
}

async function visit(page, path, ready) {
	for (let retry = 0; retry < 3; retry++) {
		const before = interruptions.get(page) ?? 0
		try {
			await page.goto(origin + path)
			await ready?.waitFor({ timeout: 12_000 })
			return
		} catch (error) {
			if ((interruptions.get(page) ?? 0) === before && !error.message.includes('ERR_NETWORK_CHANGED'))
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

const basic = (username, secret) => 'Basic ' + Buffer.from(`${username}:${secret}`).toString('base64')
function read(url, username, secret, method = 'GET', headers = {}, data) {
	assert.equal(new URL(url).origin, origin)
	return protocol.fetch(url, {
		method,
		data,
		headers: { ...(secret && { Authorization: basic(username, secret) }), ...headers },
		maxRedirects: 0,
	})
}
const observe = (page, path, method = 'POST') =>
	page.waitForResponse((response) => response.url() === api + path && response.request().method() === method)
const issued = async (response) => {
	assert.ok(response.ok(), 'credential issuance')
	const { id, token } = await response.json()
	assert.ok(id && token?.length >= 24)
	return { id, token }
}

async function ensureSecretCleared(page, credential) {
	const kept = await page.evaluate(() =>
		JSON.stringify([localStorage, sessionStorage, history.state, document.body.innerText]),
	)
	assert.equal(kept.includes(credential.token), false)
}

async function createScoped(page, group) {
	const name = legacy ? page.locator('#apiTokenTitle') : page.getByLabel('Token name', { exact: true })
	const scope = legacy
		? page
				.locator('.mbe-2')
				.filter({ has: page.getByRole('checkbox', { name: group, exact: true }) })
				.getByRole('checkbox', { name: 'access', exact: true })
		: page.getByRole('checkbox', { name: group + ':access', exact: true })
	await expect(scope).toBeChecked()
	if (!legacy) await button(page, 'Review permissions').click()
	const request = observe(page, '/tokens')
	if (legacy) await page.locator('form').filter({ has: name }).locator('[type=submit]').click()
	else await button(dialog(page), 'Create token').click()
	const response = await request
	assert.deepEqual(response.request().postDataJSON().permissions, { [group]: ['access'] })
	const credential = await issued(response)
	if (!legacy) await button(dialog(page), 'Close').click()
	return credential
}

async function revoke(page, path, row, id) {
	if (legacy) await row.getByRole('button', { name: 'Delete', exact: true }).click()
	else await button(row, 'Revoke #' + id).click()
	const request = observe(page, path + '/' + id, 'DELETE')
	if (legacy) await button(dialog(page), path === '/tokens' ? 'Delete token' : 'Delete CalDAV token').click()
	else await button(dialog(page), 'Confirm revocation').click()
	assert.ok((await request).ok(), 'credential revocation')
	await expect(row).toHaveCount(0)
}

async function caldav(owner) {
	const { page, request } = owner
	const path = settings + 'caldav'
	const endpoint = '/user/settings/token/caldav'
	const label = page.getByLabel('CalDAV URL', { exact: true })
	const principal = origin + '/dav/principals/mapper/'
	const propfind = (url, username, secret) => read(url, username, secret, 'PROPFIND', { Depth: '0' })
	stage = 'caldav-dedicated-credential'
	assert.equal((await (await request('/info')).json()).caldav_enabled, true)
	await visit(page, path, label)
	await expect(label).toHaveValue(principal)
	await shot(page, 'caldav-settings-390')
	const write = observe(page, endpoint)
	await button(page, legacy ? 'Create a CalDAV token' : 'Create CalDAV token').click()
	if (!legacy) await button(dialog(page), 'Create token').click()
	const credential = await issued(await write)
	if (legacy) {
		const banner = page.locator('.message').filter({ hasText: 'Here is your new token' })
		await banner.waitFor()
		assert.ok((await banner.textContent()).includes(credential.token))
	} else {
		await button(dialog(page), 'Reveal').click()
		assert.ok((await dialog(page).locator('code.secret').innerText()) === credential.token)
		await button(dialog(page), 'Close').click()
	}
	assert.equal((await propfind(principal, 'mapper', credential.token)).status(), 207)
	assert.equal((await propfind(principal, 'reader', credential.token)).status(), 401)
	assert.equal((await propfind(principal)).status(), 401)
	const other = await actor('reader', 390, undefined, false)
	const foreignRemoval = await other.request(endpoint + '/' + credential.id, undefined, 'DELETE')
	assert.equal(foreignRemoval.status(), 204)
	assert.equal((await propfind(principal, 'mapper', credential.token)).status(), 207)
	await checkSharedCalendar(request, other, credential, endpoint)
	await other.context.close()
	await visit(page, settings + 'general')
	if (legacy) await visit(page, path, label)
	else {
		await page.getByRole('link', { name: 'CalDAV', exact: true }).click()
		await expect(label).toBeVisible()
	}
	await ensureSecretCleared(page, credential)
	const davRow = legacy
		? page.locator('tbody tr').filter({ has: page.getByText(String(credential.id), { exact: true }) })
		: page.locator('.keys article').filter({ has: button(page, 'Revoke #' + credential.id) })
	await revoke(page, endpoint, davRow, credential.id)
	assert.equal((await propfind(principal, 'mapper', credential.token)).status(), 401)
	console.log(
		version,
		'dedicated token authorizes actual DAV principal, wrong account rejected, browser revocation makes it unusable',
	)

	stage = 'caldav-scoped-api-protocol'
	const scope = { caldav: ['access'] }
	const direct = await issued(
		await request('/tokens', {
			title: 'Protocol witness token',
			permissions: scope,
			expires_at: '2099-01-01T00:00:00Z',
		}),
	)
	assert.equal((await propfind(principal, 'mapper', direct.token)).status(), 207)
	assert.equal((await propfind(principal, 'reader', direct.token)).status(), 401)
	assert.ok((await request('/tokens/' + direct.id, undefined, 'DELETE')).ok())
	assert.equal((await propfind(principal, 'mapper', direct.token)).status(), 401)
	console.log(
		version,
		'caldav:access API token follows the same actual DAV Basic authentication and revocation boundary',
	)
	stage = 'caldav-scoped-api-entry'
	await page
		.getByRole('link', { name: legacy ? 'API Tokens' : 'Set up a CalDAV API token', exact: true })
		.click()
	await expect(page).toHaveURL(/\/user\/settings\/api-tokens(?:\?.*)?$/)
	if (legacy) return
	const scoped = await createScoped(page, 'caldav')
	assert.equal((await propfind(principal, 'mapper', scoped.token)).status(), 207)
	await visit(page, settings + 'api-tokens')
	await ensureSecretCleared(page, scoped)
	const row = page.locator('.keys article').filter({ has: button(page, 'Revoke #' + scoped.id) })
	await revoke(page, '/tokens', row, scoped.id)
	assert.equal((await propfind(principal, 'mapper', scoped.token)).status(), 401)
}

async function caldavPage(owner) {
	const { page, request } = owner
	const user = 'caldav-page-witness'
	const endpoint = '/user/settings/token/caldav'
	const address = settings + 'caldav'
	const principal = origin + '/dav/principals/' + user + '/'
	const rows = page.locator(legacy ? 'tbody tr' : '.keys article')
	const next = legacy ? page.getByRole('link', { name: 'Goto page 2' }) : button(page, 'Next page')
	const credentials = []
	stage = 'caldav-last-page-fixture'
	for (let i = 0; i < 6; i++) credentials.push(await issued(await request(endpoint, undefined, 'POST')))
	const [first, , , , , last] = credentials
	const propfind = (credential) => read(principal, user, credential.token, 'PROPFIND', { Depth: '0' })
	assert.equal((await propfind(first)).status(), 207)
	assert.equal((await propfind(last)).status(), 207)

	stage = 'caldav-last-page-navigation'
	await visit(page, address, page.getByLabel('CalDAV URL', { exact: true }))
	await expect(rows).toHaveCount(5)
	await next.focus()
	await page.keyboard.press('Enter')
	await expect(page).toHaveURL(/[?&]page=2$/)
	const lastRow = legacy
		? rows.filter({ has: page.getByText(String(last.id), { exact: true }) })
		: rows.filter({ has: button(page, 'Revoke #' + last.id) })
	await expect(rows).toHaveCount(1)
	await expect(lastRow).toBeVisible()
	await page.goBack()
	await expect(rows).toHaveCount(5)
	await next.click()
	await expect(lastRow).toBeVisible()
	await page.reload()
	await expect(lastRow).toBeVisible()
	await expect(rows).toHaveCount(1)
	await ensureSecretCleared(page, last)
	await shot(page, 'caldav-page-two-390')

	stage = 'caldav-last-token-revoke'
	const mutations = []
	let navigations = 0
	page.on('request', (req) => {
		if (req.isNavigationRequest() && req.frame() === page.mainFrame()) navigations++
		if (req.method() === 'DELETE' && new URL(req.url()).pathname === '/api/v2' + endpoint + '/' + last.id)
			mutations.push(req.method())
	})
	await revoke(page, endpoint, lastRow, last.id)
	await expect(page).not.toHaveURL(/[?&]page=2$/)
	await expect(rows).toHaveCount(5)
	await expect(next).toHaveCount(0)
	assert.deepEqual(mutations, ['DELETE'])
	assert.equal(navigations, 0)
	assert.equal((await propfind(last)).status(), 401)
	assert.equal((await propfind(first)).status(), 207)
	await ensureSecretCleared(page, last)
	await shot(page, 'caldav-return-page-one-390')
	const heading = page.getByRole('heading', { name: /^My tokens/ })
	const listFocused = !legacy && (await heading.evaluate((element) => document.activeElement === element))

	stage = 'caldav-old-last-page-address'
	await visit(page, address + '?page=2', page.getByLabel('CalDAV URL', { exact: true }))
	await expect(page).not.toHaveURL(/[?&]page=2$/)
	await expect(rows).toHaveCount(5)
	await expect(next).toHaveCount(0)
	if (!legacy)
		assert.equal(listFocused, true, 'focus returns to the token list after the removed row disappears')
	console.log(
		version,
		'PASS CalDAV uses the real five-row limit, Back/reload, one revoke, stale deep-link correction, and 401/207 DAV readback',
	)
}

async function checkSharedCalendar(owner, reader, credential, tokenEndpoint) {
	stage = 'caldav-project-sharing-and-cached-read'
	const created = await owner('/projects', { title: 'Private calendar sharing witness' })
	assert.equal(created.status(), 201)
	const { id } = await created.json()
	const project = '/projects/' + id
	const resource = origin + '/dav' + project + '/private-proof.ics'
	const item = [
		'BEGIN:VCALENDAR',
		'VERSION:2.0',
		'PRODID:-//Astering//Isolated settings witness//EN',
		'BEGIN:VTODO',
		'UID:private-proof',
		'DTSTAMP:20260301T090000Z',
		'SUMMARY:Private synthetic calendar item',
		'END:VTODO',
		'END:VCALENDAR',
		'',
	].join('\r\n')
	const put = await read(
		resource,
		'mapper',
		credential.token,
		'PUT',
		{ 'Content-Type': 'text/calendar' },
		item,
	)
	assert.equal(put.status(), 201)
	const key = await issued(await reader.request(tokenEndpoint, {}))
	const open = (headers) => read(resource, 'reader', key.token, 'GET', headers)
	assert.equal((await open()).status(), 404)
	assert.equal((await owner(project + '/users', { username: 'reader', permission: 0 })).status(), 201)
	const allowed = await open()
	assert.equal(allowed.status(), 200)
	assert.match(await allowed.text(), /^SUMMARY:Private synthetic calendar item\r?$/m)
	assert.match(allowed.headers()['content-type'], /^text\/calendar/)
	assert.ok(allowed.headers().etag)
	const probe = { 'If-None-Match': allowed.headers().etag }
	assert.equal((await open(probe)).status(), legacy ? 200 : 304)
	assert.equal((await owner(project + '/users/reader', undefined, 'DELETE')).status(), 204)
	assert.equal((await open(probe)).status(), 404)
	assert.equal((await open()).status(), 404)
	assert.equal((await read(resource, 'mapper', credential.token)).status(), 200)
	assert.equal((await reader.request(tokenEndpoint + '/' + key.id, undefined, 'DELETE')).status(), 204)
	console.log(
		version,
		'private calendar resource grants authenticated reader access, then revokes conditional and ordinary reads without affecting its owner',
	)
}

async function feeds(owner) {
	const { page, request } = owner
	const path = settings + 'feeds'
	const label = page.getByLabel(legacy ? 'Atom Feed' : 'Feed URL', { exact: true })
	stage = 'feed-settings-and-prefill'
	await visit(page, path, label)
	const target = await label.inputValue()
	assert.ok([origin + '/feeds/notifications.atom', api + '/notifications.atom'].includes(target))
	assert.equal((await read(target)).status(), 401)
	await shot(page, 'atom-feed-390')
	if (legacy) await page.getByRole('link', { name: 'API Tokens', exact: true }).click()
	else await button(page, 'Set up a feed token').click()
	await expect(page).toHaveURL(
		(url) => url.pathname === settings + 'api-tokens' && url.searchParams.get('scopes') === 'feeds:access',
	)
	const scope = await createScoped(page, 'feeds')
	const received = await read(target, 'mapper', scope.token)
	assert.equal(received.status(), 200)
	assert.match(received.headers()['content-type'], /^application\/atom\+xml/)
	assert.match(await received.text(), /Private synthetic feed witness/)
	assert.equal((await read(target, 'reader', scope.token)).status(), 401)
	assert.equal((await read(target, 'mapper', password)).status(), 401)
	const reader = await actor('reader', 390, undefined, false)
	const readerKey = await issued(
		await reader.request('/tokens', {
			title: 'Reader witness',
			permissions: { feeds: ['access'] },
			expires_at: '2099-01-01T00:00:00Z',
		}),
	)
	const foreign = await read(target, 'reader', readerKey.token)
	assert.equal(foreign.status(), 200)
	assert.doesNotMatch(await foreign.text(), /Private synthetic feed witness/)
	assert.equal((await reader.request('/tokens/' + readerKey.id, undefined, 'DELETE')).status(), 204)
	await reader.context.close()
	assert.ok(
		[401, 403].includes(
			(
				await protocol.get(api + '/notifications', { headers: { Authorization: 'Bearer ' + scope.token } })
			).status(),
		),
	)
	const notices = await request('/notifications')
	assert.ok(notices.ok())
	const data = await notices.json()
	const notice = data.items.find(
		(item) => item.notification?.task?.title === 'Private synthetic feed witness',
	)
	assert.ok(notice && (notice.read_at ?? '0001').startsWith('0001'))
	await visit(page, path, label)
	await ensureSecretCleared(page, scope)
	await expect(label).toHaveValue(target)
	await visit(page, settings + 'api-tokens')
	const row = legacy
		? page.locator('tbody tr').filter({ hasText: 'Atom feed' })
		: page.locator('.keys article').filter({ has: button(page, 'Revoke #' + scope.id) })
	await revoke(page, '/tokens', row, scope.id)
	assert.equal((await read(target, 'mapper', scope.token)).status(), 401)
	console.log(
		version,
		'actual Atom read, unread state, wrong identity/password rejection, one-time scoped creation and actual revocation',
	)
}

async function sessions(owner) {
	const { page, request } = owner
	const path = settings + 'sessions'
	const device = await actor('sessions-witness', 320, 'AsteringOtherWitnessDevice', false)
	const stranger = await actor('reader', 320, 'AsteringUnrelatedWitnessDevice', false)
	const rows = page.locator(legacy ? 'table.table tbody tr' : '.profile-content section li')
	const current = rows.filter({
		has: page.getByText(legacy ? 'Current session' : 'Current', { exact: true }),
	})
	const other = rows.filter({ hasText: 'AsteringOtherWitnessDevice' })
	const data = await (await request('/user/sessions')).json()
	const target = data.items.find((row) => row.device_info === 'AsteringOtherWitnessDevice')
	assert.equal(data.total, 7)
	assert.equal(data.items.length, 5)
	assert.ok(target?.id)
	const endpoint = '/user/sessions/' + target.id
	const refresh = () => device.context.request.post(api + '/user/token/refresh', { maxRedirects: 0 })
	stage = 'sessions-current-and-foreign-revocation'
	await visit(page, path, other)
	await expect(rows).toHaveCount(5)
	await expect(current).toHaveCount(1)
	await expect(button(current, 'Revoke')).toHaveCount(0)
	await expect(rows.filter({ hasText: 'AsteringUnrelatedWitnessDevice' })).toHaveCount(0)
	await shot(page, 'sessions-390')
	const foreign = await stranger.request(endpoint, undefined, 'DELETE')
	assert.ok([204, 403, 404].includes(foreign.status()))
	assert.equal((await refresh()).status(), 200)

	stage = 'sessions-failure-then-real-revocation'
	let writes = 0
	let reject = true
	await page.route(api + '/user/sessions/*', async (route) => {
		if (route.request().method() !== 'DELETE') return route.continue()
		if (route.request().url() === api + endpoint) {
			writes++
			if (reject)
				return route.fulfill({
					status: 500,
					json: { message: 'Synthetic device service failure' },
				})
		}
		return route.continue()
	})
	await button(other, 'Revoke').click()
	await expect(dialog(page)).toContainText('AsteringOtherWitnessDevice')
	const confirm = button(dialog(page), 'Revoke session')
	const error = observe(page, endpoint, 'DELETE')
	await confirm.click()
	assert.equal((await error).status(), 500)
	await expect(dialog(page)).toBeVisible()
	await expect(
		legacy
			? page.locator('.global-notification').filter({ hasText: 'Synthetic device service failure' })
			: dialog(page).getByRole('alert'),
	).toBeVisible()
	assert.equal(writes, 1)
	assert.equal((await device.request('/user')).status(), 200)
	reject = false
	const removed = observe(page, endpoint, 'DELETE')
	await confirm.click()
	assert.ok((await removed).ok())
	await expect(dialog(page)).toHaveCount(0)
	await expect(other).toHaveCount(0)
	assert.equal(writes, 2)
	assert.equal((await refresh()).status(), 401)
	assert.equal((await device.request('/user')).status(), 401)
	assert.equal((await request('/user')).status(), 200)
	await device.context.close()
	await stranger.context.close()
	console.log(
		version,
		'current device protected, foreign revoke ineffective, one injected failure followed by one real revoke; other cookie and access denied',
	)

	stage = 'sessions-page-deep-link'
	const next = legacy ? page.getByRole('link', { name: 'Goto page 2' }) : button(page, 'Next page')
	const oldest = rows.filter({ hasText: 'Dormant synthetic device 5' })
	await next.click()
	await expect(page).toHaveURL((url) => url.searchParams.get('page') === '2')
	await expect(oldest).toBeVisible()
	await page.goBack()
	await expect(page).toHaveURL((url) => !url.searchParams.has('page'))
	await expect(current).toBeVisible()
	await next.click()
	await visit(page, path + '?page=2', oldest)
	await expect(rows).toHaveCount(1)
	await shot(page, 'sessions-page-two-390')
	await button(oldest, 'Revoke').click()
	await button(dialog(page), 'Revoke session').click()
	await expect(page).toHaveURL((url) => url.searchParams.get('page') === (legacy ? '1' : null))
	await expect(rows).toHaveCount(5)
	await page.reload()
	await expect(rows).toHaveCount(5)
	await expect(oldest).toHaveCount(0)
	console.log(
		version,
		'session pagination, history, reload, automatic page contraction and persisted revocation',
	)
}

async function deletion(owner) {
	const { page, request } = owner
	const path = settings + 'deletion'
	const endpoint = '/user/deletion/'
	const confirmText = 'I checked this account and understand removal is permanent.'
	const approval = page.getByRole('checkbox', { name: confirmText })
	const secret = page.getByLabel(legacy ? /password/i : 'Current password')
	const submit = button(page, legacy ? 'Delete my account' : 'Email confirmation link')
	const cancellation = button(page, legacy ? 'Cancel the deletion of my account' : 'Cancel request')
	const scheduled = legacy
		? /we will delete your Astering account on [^()]*\b\d{4}\b[^()]* \(in [^)]+\)/i
		: /Scheduled for .*\b\d{4}\b/
	const status = async () => (await (await request('/user')).json()).deletion_scheduled_at
	const active = async () => Date.parse(await status()) > 0
	const counts = { request: 0, confirm: 0, cancel: 0 }
	const lose = !legacy && process.env.ACCOUNT_LOSE_RECEIPTS === '1'
	async function hideAck(action) {
		if (!lose) return
		await page.route(
			api + endpoint + action,
			async (route) => {
				const result = await route.fetch({ maxRedirects: 0, maxRetries: 0 })
				assert.ok(result.ok(), 'real isolated write was accepted')
				await result.dispose()
				await route.fulfill({ status: 503, body: 'Receipt unavailable', contentType: 'text/plain' })
			},
			{ times: 1 },
		)
	}
	page.on('request', (r) => {
		if (r.method() !== 'POST' || !r.url().startsWith(api + endpoint)) return
		const action = r.url().slice((api + endpoint).length)
		if (Object.hasOwn(counts, action)) counts[action]++
	})
	stage = 'deletion-invalid-form'
	assert.match(inbox, /^http:\/\/127\.0\.0\.1:\d+$/)
	assert.equal((await (await request('/info')).json()).user_deletion_enabled, true)
	await visit(page, path, submit)
	await shot(page, 'deletion-before-390')
	assert.equal(await active(), false)
	if (legacy) {
		await submit.click()
		await expect(page.getByText('Please enter your password.', { exact: true })).toBeVisible()
	} else {
		await expect(submit).toBeDisabled()
		await approval.check()
		await submit.click()
		assert.ok(await secret.evaluate((input) => input.validity.valueMissing))
	}
	assert.equal(counts.request, 0)
	await secret.fill('incorrect-synthetic-password')
	const rejected = observe(page, endpoint + 'request')
	await submit.click()
	assert.ok([400, 401, 403, 412].includes((await rejected).status()))
	assert.equal(await active(), false)
	await expect(
		legacy
			? page.locator('.global-notification').filter({ hasText: /password|credentials/i })
			: page.getByRole('alert'),
	).toBeVisible()

	if (!legacy) {
		stage = 'deletion-unavailable-mail-vs-upstream'
		for (const delivery of [true, false]) {
			await page.route(
				api + endpoint + 'request',
				(route) =>
					route.fulfill(
						delivery
							? {
									status: 503,
									json: { status: 503, detail: 'Email delivery is unavailable. Please try again later.' },
								}
							: { status: 503, contentType: 'text/html', body: '<html>Gateway offline</html>' },
					),
				{ times: 1 },
			)
			await secret.fill(password)
			const missing = observe(page, endpoint + 'request')
			await submit.click()
			assert.equal((await missing).status(), 503)
			await expect(page.getByRole('alert')).toContainText(
				delivery ? 'Email is unavailable' : 'Could not verify the result',
			)
			await expect(secret).toHaveValue('')
			assert.equal(await active(), false)
		}
	}
	stage = 'deletion-actual-mail-request'
	await secret.fill(password)
	const sent = observe(page, endpoint + 'request')
	await submit.click()
	assert.ok((await sent).ok())
	await expect(
		page.getByText(legacy ? /receive an email with further instructions/i : /check your email/i).last(),
	).toBeVisible()
	assert.equal(counts.request, legacy ? 2 : 4)
	assert.equal(await active(), false)
	const mail = new URL(inbox)
	mail.searchParams.set('to', 'retirement-witness@example.test')
	mail.searchParams.set('purpose', 'accountDeletionConfirm')
	let link
	for (let elapsed = 0; elapsed < 12 && !link; elapsed++) {
		const item = await protocol.get(mail.href)
		if (item.ok()) link = (await item.json()).token
		else await page.waitForTimeout(1000)
	}
	assert.ok(
		typeof link === 'string' && /^[a-zA-Z0-9_-]{20,128}$/.test(link),
		'one local deletion mail received',
	)
	const other = await actor('reader', 390, undefined, false)
	assert.ok([400, 403].includes((await other.request(endpoint + 'confirm', { token: link })).status()))
	await other.context.close()
	assert.equal(await active(), false)

	stage = 'deletion-open-one-time-mail'
	await hideAck('confirm')
	const fragment = '#accountDeletionConfirm=' + link
	let completed
	if (legacy) completed = observe(page, endpoint + 'confirm')
	await page.evaluate((hash) => {
		location.hash = hash
	}, fragment)
	await page.waitForFunction(() => !location.hash.includes('accountDeletionConfirm'))
	if (!legacy) {
		const schedule = button(page, 'Schedule deletion')
		await schedule.waitFor()
		await expect(schedule).toBeDisabled()
		assert.equal(counts.confirm, 0)
		await approval.check()
		completed = observe(page, endpoint + 'confirm')
		await schedule.click()
	}
	if (lose) {
		assert.equal((await completed).status(), 503)
		await expect(page.getByText('Status checked. Account deletion is scheduled.')).toBeVisible()
	} else assert.ok((await completed).ok(), 'browser spent the mail token')
	assert.equal(counts.confirm, 1)
	const deadline = Date.parse(await status())
	assert.ok(Math.abs(deadline - Date.now() - 72 * 3_600_000) < 120_000)
	await ensureSecretCleared(page, { token: link })
	await expect(page.getByText(scheduled).first()).toBeVisible()
	await shot(page, 'deletion-scheduled-390')
	assert.ok([400, 412].includes((await request(endpoint + 'confirm', { token: link })).status()))

	stage = 'deletion-home-notice-and-cancel'
	await visit(page, '/')
	if (legacy) await expect(page.locator('.workspace-notice')).toContainText(scheduled)
	else {
		const notice = page.getByRole('button', { name: /account deletion pending/i })
		const formatted = await page.evaluate(
			(date) =>
				new Intl.DateTimeFormat('en', {
					timeZone: 'Asia/Shanghai',
					year: 'numeric',
					month: '2-digit',
					day: '2-digit',
					hour: '2-digit',
					minute: '2-digit',
					hourCycle: 'h23',
				}).format(date),
			deadline,
		)
		assert.ok((await notice.getAttribute('title')).includes(formatted))
		await notice.click()
		await expect(page.getByRole('link', { name: /account deletion pending/i })).toContainText(formatted)
	}
	await visit(page, path, cancellation)
	await expect(page.getByText(scheduled).first()).toBeVisible()
	if (!legacy) {
		stage = 'deletion-cancel-upstream'
		await page.route(
			api + endpoint + 'cancel',
			(route) =>
				route.fulfill({ status: 503, contentType: 'text/html', body: '<html>Gateway offline</html>' }),
			{ times: 1 },
		)
		await secret.fill(password)
		const unavailable = observe(page, endpoint + 'cancel')
		await cancellation.click()
		assert.equal((await unavailable).status(), 503)
		await expect(page.getByRole('alert')).toContainText('Could not verify the result')
		await expect(secret).toHaveValue('')
		await expect(page.getByText(scheduled).first()).toBeVisible()
		assert.equal(counts.cancel, 1)
		assert.equal(await active(), true)
		console.log('PASS distinguish unavailable mail, gateway errors and a still active deletion deadline')
	}
	let stateReads = 0
	if (!legacy)
		await page.route(api + '/user', async (route) => {
			if (route.request().method() !== 'GET') return route.continue()
			stateReads++
			if (stateReads === 1) return route.fulfill({ status: 500, json: { message: 'Synthetic read failure' } })
			return route.continue()
		})
	await secret.fill(password)
	await hideAck('cancel')
	const cancelled = observe(page, endpoint + 'cancel')
	await cancellation.click()
	if (lose) assert.equal((await cancelled).status(), 503)
	else assert.ok((await cancelled).ok())
	if (!legacy) {
		await expect(page.getByText('The deletion status could not be refreshed.')).toBeVisible()
		await expect(cancellation).toHaveCount(0)
		assert.equal(stateReads, 1)
		assert.equal(counts.cancel, 2)
		await button(page, 'Refresh deletion status').click()
		await expect(submit).toBeVisible()
		if (lose) {
			await expect(page.getByText('Status checked. No account deletion is scheduled.')).toBeVisible()
			await expect(page.getByRole('alert')).toHaveCount(0)
			console.log('PASS lost confirmation and cancellation acknowledgements reconciled without replay')
		}
		assert.equal(stateReads, 2)
	}
	await expect(submit).toBeVisible()
	assert.equal(counts.cancel, legacy ? 1 : 2)
	assert.equal(await active(), false)
	await page.reload()
	await expect(submit).toBeVisible()
	await ensureSecretCleared(page, { token: link })
	await shot(page, 'deletion-after-cancel-390')
	console.log(
		version,
		'empty and wrong passwords, one delivered link, foreign rejection, scheduled date/home warning, cancellation and reload',
	)
}

try {
	const user =
		{ deletion: 'retirement-witness', sessions: 'sessions-witness', 'caldav-page': 'caldav-page-witness' }[
			suite
		] ?? 'mapper'
	const owner = await actor(user, 390, 'AsteringSettingsOwner')
	await { caldav, 'caldav-page': caldavPage, feeds, sessions, deletion }[suite](owner)
	await owner.context.close()
} catch (error) {
	console.log(version, stage)
	throw error
} finally {
	await protocol.dispose()
	await browser.close()
}
