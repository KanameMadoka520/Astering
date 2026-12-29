import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { chromium, firefox, webkit, expect as baseExpect } from '@playwright/test'

const {
	LAB_ORIGIN: origin,
	LAB_DATABASE: database,
	ACCOUNT_EVIDENCE: output,
	ACCOUNT_VERSION: version,
	ACCOUNT_SUITE: suite,
	ACCOUNT_TEST_MAILBOX: inbox,
	SYNTHETIC_LAB_LOGIN: password,
	ENGINE: engine,
} = process.env
assert.match(origin, /^http:\/\/127\.0\.0\.1:\d+$/)
assert.match(database, /^rehearsal_[0-9a-f]{12}_b$/)
assert.ok(output && password && !process.env.DATABASE_URL)
if (inbox) assert.match(inbox, /^http:\/\/127\.0\.0\.1:\d+$/)
const legacy = version === 'legacy'
const expect = baseExpect.configure({ timeout: 12_000 })
const browser = await { chromium, firefox, webkit }[engine].launch({
	executablePath: process.env.BROWSER_PATH,
	...(engine === 'chromium' && {
		args: ['--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1'],
	}),
})
const interrupted = new WeakMap()
const privateValues = new Set([password])
const settings = (part) => '/user/settings/' + part
const button = (root, name) => root.getByRole('button', { name, exact: true })
const field = (root, name) => root.getByLabel(name, { exact: true })
const plan = (size = 390) => ({ width: size, height: size < 600 ? 844 : 1000 })
const replacement = () => {
	const value = 'Settings-' + randomBytes(16).toString('hex')
	privateValues.add(value)
	return value
}

async function actor(username, { width = 390, authenticated = true } = {}) {
	const context = await browser.newContext({
		locale: 'en-US',
		viewport: plan(width),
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
	const errors = []
	context.on('page', (page) => {
		page.on('pageerror', (error) => errors.push(error.name))
		page.on('requestfailed', (request) => {
			if (request.failure()?.errorText.includes('ERR_NETWORK_CHANGED'))
				interrupted.set(page, (interrupted.get(page) ?? 0) + 1)
		})
	})
	const request = async (path, { method = 'GET', token, data, headers = {}, status = 200 } = {}) => {
		const result = await context.request.fetch(origin + '/api/v2' + path, {
			method,
			headers: { ...(token ? { Authorization: 'Bearer ' + token } : {}), ...headers },
			data,
			maxRedirects: 0,
		})
		assert.ok([status].flat().includes(result.status()), `${path} status ${result.status()}`)
		return result
	}
	let token
	if (authenticated) {
		const login = await request('/login', { method: 'POST', data: { username, password } })
		token = (await login.json()).token
		assert.ok(token)
		privateValues.add(token)
		await request('/user/settings/general', {
			method: 'PATCH',
			token,
			data: { language: 'en' },
			status: [200, 204, 304],
			headers: { 'Content-Type': 'application/merge-patch+json' },
		})
	}
	if (legacy) {
		// Initialize the previous client's origin without replacing the credentials it writes later.
		await context.addInitScript(
			({ origin, token }) => {
				if (location.origin !== origin) return
				window.TESTING = true
				localStorage.setItem('API_URL', origin)
				if (token && !localStorage.getItem('account-test-initialized')) {
					localStorage.setItem('token', token)
					localStorage.setItem('account-test-initialized', '1')
				}
			},
			{ origin, token },
		)
	}
	const page = await context.newPage()
	page.setDefaultTimeout(13_000)
	return { context, page, errors, request, token, username }
}

async function visit(page, route, fragment = '') {
	for (let attempt = 1; attempt <= 3; attempt++) {
		const before = interrupted.get(page) ?? 0
		let retry = false
		try {
			await page.goto(origin + route + fragment)
		} catch (error) {
			if (!error.message.includes('ERR_NETWORK_CHANGED')) throw new Error('Navigation failed at ' + route)
			retry = true
		}
		if (!retry && (interrupted.get(page) ?? 0) === before) return
		if (fragment) throw new Error('Network change during an account link visit')
		console.log(version, 'ERR_NETWORK_CHANGED during read navigation', attempt)
		await page.waitForTimeout(500 * attempt)
	}
	throw new Error('Loopback navigation repeatedly interrupted by host network changes')
}

async function shot(page, name, layout = true) {
	await page.evaluate(() => document.fonts.ready)
	if (layout) {
		const overflow = await page.evaluate(() => {
			const containers = [document.documentElement, ...document.querySelectorAll('.profile-page')]
			return Math.max(...containers.map((item) => item.scrollWidth - item.clientWidth))
		})
		assert.ok(overflow <= 1, `${name} overflows by ${overflow}px`)
	}
	await page.screenshot({ path: join(output, name + '.png'), animations: 'disabled' })
}

function mutation(page, path, method) {
	const response = page.waitForResponse(
		(response) => {
			const request = response.request()
			return new URL(response.url()).pathname === '/api/v2' + path && request.method() === method
		},
		{ timeout: 14_000 },
	)
	// A failed control assertion may end the test before it awaits the response.
	void response.catch(() => {})
	return response
}

const profile = async ({ request, token }) => (await request('/user', { token })).json()
const authError = (page) =>
	page
		.locator(legacy ? '.global-notification .vue-notification.error' : '.profile-content [role=alert]')
		.last()

async function loginRequest(actor, secret, status) {
	return actor.request('/login', {
		method: 'POST',
		status,
		data: { username: actor.username, password: secret },
	})
}

async function revoked({ request, token }) {
	await request('/user', { token, status: 401 })
	await request('/user/token/refresh', { method: 'POST', data: {}, status: 401 })
}

async function mailbox(address, purpose) {
	assert.ok(inbox && address.endsWith('@example.test'))
	let token
	await expect
		.poll(
			async () => {
				const response = await fetch(inbox + '/?' + new URLSearchParams({ to: address, purpose }))
				if (response.status === 404) return false
				assert.equal(response.status, 200, 'local mailbox read')
				token = (await response.json()).token
				return true
			},
			{ timeout: 20_000, message: 'isolated SMTP receives ' + purpose },
		)
		.toBe(true)
	if (purpose !== 'notice') {
		assert.ok(typeof token === 'string' && /^[a-zA-Z0-9_-]+$/.test(token), 'SMTP link credential shape')
		privateValues.add(token)
	}
	return token
}

async function email(owner) {
	const part = settings('email-update')
	async function controls({ page }) {
		await visit(page, part)
		await page.setViewportSize(plan(320))
		return {
			address: legacy ? page.locator('#newEmail') : field(page, 'New email'),
			current: legacy ? page.locator('#currentPasswordEmail') : field(page, 'Current password'),
			save: button(page, legacy ? 'Save' : 'Change email'),
			cancel: button(page, 'Cancel change'),
			resend: button(page, legacy ? 'Resend confirmation email' : 'Resend confirmation'),
			existing: legacy
				? page.locator('[data-cy=current-email]')
				: page.locator('.profile-content section > p').first(),
		}
	}
	const first = await actor('reader')
	const firstAddress = (await profile(first)).email
	const form = await controls(first)
	await expect(form.existing).toContainText(firstAddress)
	await shot(first.page, 'email-before-320', !legacy)
	await form.address.fill('first-confirm@example.test')
	await form.current.fill('wrong synthetic password')
	const rejection = mutation(first.page, '/user/settings/email', 'PUT')
	await form.save.click()
	assert.equal((await rejection).status(), 403, 'wrong password was rejected')
	await expect(authError(first.page)).toBeVisible()
	assert.ok(!(await profile(first)).pending_email)
	await form.current.fill(password)
	await form.save.click()
	await expect(form.cancel).toBeVisible()
	const discarded = await mailbox('first-confirm@example.test', 'userEmailConfirm')
	assert.equal((await profile(first)).pending_email, 'first-confirm@example.test')
	await expect(form.existing).toContainText(firstAddress)
	await shot(first.page, 'email-pending-320', !legacy)
	const cooldown = mutation(first.page, '/user/settings/email/resend', 'POST')
	await form.resend.click()
	assert.equal((await cooldown).status(), 429, 'resend observes the mail cooldown')
	await expect(authError(first.page)).toBeVisible()
	await form.cancel.click()
	await expect(form.cancel).toHaveCount(0)
	assert.ok(!(await profile(first)).pending_email)
	await first.request('/user/confirm', { method: 'POST', data: { token: discarded }, status: 412 })
	assert.equal((await profile(first)).email, firstAddress)
	assert.deepEqual(first.errors, [])
	await first.context.close()
	const { page, context } = owner
	const original = (await profile(owner)).email
	const { address, current, save, cancel, existing } = await controls(owner)
	await address.fill('confirmed-settings@example.test')
	await current.fill(password)
	await save.click()
	await expect(cancel).toBeVisible()
	const proof = await mailbox('confirmed-settings@example.test', 'userEmailConfirm')
	await page.evaluate(() => {
		window.accountSettingsVisit = true
	})
	const otherTab = await context.newPage()
	const decision = mutation(otherTab, '/user/confirm', 'POST')
	await visit(otherTab, '/', '#userEmailConfirm=' + proof)
	if (!legacy) await button(otherTab, 'Confirm email').click()
	assert.ok((await decision).ok(), 'browser confirmed the new mailbox')
	await mailbox(original, 'notice')
	assert.equal((await profile(owner)).email, 'confirmed-settings@example.test')
	assert.ok(!(await profile(owner)).pending_email)
	await otherTab.close()
	await page.bringToFront()
	if (legacy) await visit(page, part)
	else {
		await address.fill('unsaved-email-draft@example.test')
		// Chromium reports both tabs as visible in this lab. Dispatch the normal
		// foreground event and require a reread in the original document.
		await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange', { bubbles: true })))
	}
	await expect(existing).toContainText('confirmed-settings@example.test')
	await expect(cancel).toHaveCount(0)
	if (!legacy) {
		assert.ok(await page.evaluate(() => window.accountSettingsVisit))
		await expect(address).toHaveValue('unsaved-email-draft@example.test')
		await expect(page.getByText('Open the confirmation link in your new inbox.')).toHaveCount(0)
	}
	await shot(page, 'email-confirmed-320', !legacy)
	console.log(
		version,
		'email rejects a wrong password, preserves the current address pending confirmation, rejects a cancelled proof and reads the confirmed address',
	)
}

async function changePassword(owner) {
	const { page } = owner
	const other = await actor(owner.username)
	const reader = await actor('reader')
	const part = settings('password-update')
	await visit(page, part)
	const current = legacy ? page.locator('#currentPassword') : field(page, 'Current password')
	const newPassword = legacy ? page.locator('#password') : field(page, 'New password')
	const repeat = field(page, 'Confirm password')
	const save = button(page, legacy ? 'Save' : 'Update and sign out')
	const value = replacement()
	await shot(page, 'password-before-390', !legacy)
	await newPassword.fill(value)
	if (!legacy) {
		await repeat.fill('a different synthetic value')
		await expect(page.getByText('Passwords differ.')).toBeVisible()
		await expect(save).toBeDisabled()
		await repeat.fill(value)
	}
	await current.fill('wrong synthetic password')
	await save.click()
	await expect(authError(page)).toBeVisible()
	await profile(other)
	await newPassword.fill(value)
	if (!legacy) await repeat.fill(value)
	await current.fill(password)
	const done = mutation(page, '/user/password', 'POST')
	await save.click()
	assert.ok((await done).ok(), 'browser changed the password')
	if (!legacy) await expect(button(page, 'Sign in')).toBeVisible()
	await revoked(other)
	await revoked(owner)
	await profile(reader)
	await loginRequest(owner, password, [400, 401, 403, 412])
	await loginRequest(owner, value, 200)
	console.log(version, 'password update revokes two sessions and leaves a separate account signed in')
}

async function recovery(owner) {
	const anonymous = await actor('mapper', { authenticated: false, width: 320 })
	const { page } = anonymous
	const address = (await profile(owner)).email
	await visit(page, '/password-reset')
	await expect(button(page, legacy ? 'Login' : 'Sign in')).toBeVisible()
	assert.equal(new URL(page.url()).pathname, '/login')
	if (!legacy) {
		await visit(page, '/password-reset', '#userPasswordReset=malformed!')
		await expect(page.getByRole('heading', { name: 'Invalid link' })).toBeVisible()
		assert.equal(new URL(page.url()).hash, '')
	}
	const start = button(page, legacy ? 'Send me a password reset link' : 'Send reset link')
	const emailField = legacy ? page.locator('#email') : field(page, 'Email address')
	await visit(page, '/get-password-reset')
	await expect(start).toBeVisible()
	await shot(page, 'recovery-request-320', !legacy)
	await emailField.fill(address)
	const sent = mutation(page, '/user/password/token', 'POST')
	await start.click()
	assert.ok((await sent).ok(), 'browser requested a recovery link')
	await expect(page.getByText(/check your inbox/i)).toBeVisible()
	const token = await mailbox(address, 'userPasswordReset')
	const resetLink = '#userPasswordReset=' + token
	const value = replacement()
	const input = legacy ? page.locator('#password') : field(page, 'New password')
	const reset = button(page, legacy ? 'Reset your password' : 'Set a new password')
	async function submit() {
		await input.fill(value)
		if (!legacy) await field(page, 'Confirm password').fill(value)
		const changing = mutation(page, '/user/password/reset', 'POST')
		await reset.click()
		return changing
	}
	await visit(page, '/', resetLink)
	await expect(input).toBeVisible()
	if (!legacy) assert.equal(new URL(page.url()).hash, '', 'the app hides the link credential')
	assert.ok((await submit()).ok(), 'browser reset the password')
	await expect(page.getByText(/password (was updated successfully|updated)/i)).toBeVisible()
	await mailbox(address, 'notice')
	await revoked(owner)
	await visit(page, '/', resetLink)
	assert.equal((await submit()).status(), 412, 'used recovery link was rejected')
	await expect(page.getByText(legacy ? /invalid password reset token/i : /link is invalid/i)).toBeVisible()
	await loginRequest(owner, password, [400, 401, 403, 412])
	await loginRequest(owner, value, 200)
	assert.deepEqual(anonymous.errors, [])
	console.log(version, 'password recovery consumes the real mail link once and revokes the existing session')
}

async function general(owner) {
	const { page, request, token } = owner
	const part = settings('general')
	const name = field(page, legacy ? 'My Name' : 'Display name')
	const week = page.getByRole('combobox', { name: 'Week starts on' })
	const theme = page.getByRole('combobox', { name: legacy ? 'Color Scheme' : 'Theme', exact: true })
	const save = legacy ? page.locator('[data-cy=saveGeneralSettings]') : button(page, 'Save')
	await visit(page, part)
	await expect(name).toBeVisible()
	await page.setViewportSize(plan(320))
	await shot(page, 'general-before-320', !legacy)
	await page.evaluate(() => {
		window.accountSettingsVisit = true
	})
	await request('/user/settings/general', {
		method: 'PATCH',
		token,
		data: { frontend_settings: { sidebar_width: 422 } },
		headers: { 'Content-Type': 'application/merge-patch+json' },
		status: [200, 204],
	})
	await name.fill('Field settings operator')
	await week.selectOption('3')
	await theme.selectOption('starlight')
	const done = mutation(page, '/user/settings/general', 'PATCH')
	await save.click()
	assert.ok((await done).ok(), 'browser saved the preference patch')
	await expect(save).toHaveAttribute(legacy ? 'aria-disabled' : 'disabled', legacy ? 'true' : '')
	assert.ok(await page.evaluate(() => window.accountSettingsVisit), 'preference save kept the same document')
	const stored = (await profile(owner)).settings
	assert.equal(stored.name, 'Field settings operator')
	assert.equal(stored.week_start, 3)
	assert.equal(stored.frontend_settings.color_schema, 'starlight')
	assert.equal(stored.frontend_settings.sidebar_width, 422)
	await page.setViewportSize(plan(1200))
	const accountName = legacy
		? page.locator('.username-dropdown-trigger .username')
		: button(page, 'Account and display')
	await expect(accountName).toContainText('Field settings operator')
	await shot(page, 'general-display-name-same-page-1200', !legacy)
	await name.fill('Unsaved account settings witness')
	const sessions = page.getByRole('link', { name: 'Sessions', exact: true })
	const warnings = []
	async function tryLeaving(leave) {
		if (!legacy)
			page.once('dialog', async (dialog) => {
				warnings.push([dialog.type(), dialog.message()])
				if (leave) await dialog.accept()
				else await dialog.dismiss()
			})
		await sessions.click()
		if (legacy) {
			const confirmation = page.getByRole('dialog', { name: 'Leave without saving?' })
			const edit = button(confirmation, 'Keep editing')
			await expect(edit).toBeFocused()
			await (leave ? button(confirmation, 'Discard and leave') : edit).click()
		}
	}
	await tryLeaving(false)
	await expect(page).toHaveURL(/\/user\/settings\/general$/)
	await expect(name).toHaveValue('Unsaved account settings witness')
	await tryLeaving(true)
	await expect(page).toHaveURL(/\/user\/settings\/sessions$/)
	if (!legacy)
		assert.deepEqual(
			warnings,
			Array.from({ length: 2 }, () => ['confirm', 'Discard unsaved personal settings?']),
		)
	await page.goBack()
	await expect(page).toHaveURL(/\/user\/settings\/general$/)
	await expect(name).toHaveValue('Field settings operator')
	assert.ok(
		await page.evaluate(() => window.accountSettingsVisit),
		'settings tab switch retained its document',
	)
	await page.setViewportSize(plan(320))
	await page.reload()
	try {
		await expect(name).toHaveValue('Field settings operator')
	} catch (error) {
		console.log(
			version,
			'settings reload returned',
			new URL(page.url()).pathname,
			await page.locator('html').getAttribute('lang'),
		)
		await shot(page, 'general-reload-state-320', false)
		throw error
	}
	await expect(week).toHaveValue('3')
	await expect(theme).toHaveValue('starlight')
	if (legacy) await expect(page.locator('html')).toHaveClass(/theme-starlight/)
	else await expect(page.locator('html')).toHaveAttribute('data-tone', 'stars')
	await page.setViewportSize(plan(1440))
	await expect(accountName).toContainText('Field settings operator')
	await shot(page, 'general-starlight-1440', !legacy)
	const language = page.getByRole('combobox', { name: 'Language', exact: true })
	await language.selectOption('zh-CN')
	const local = mutation(page, '/user/settings/general', 'PATCH')
	await save.click()
	assert.ok((await local).ok(), 'browser saved its language choice')
	await expect(page.locator('html')).toHaveAttribute('lang', /zh/i)
	await page.setViewportSize(plan(320))
	await shot(page, 'general-zh-starlight-320', !legacy)
	console.log(
		version,
		'general settings preserve a concurrent preference, guard unsaved changes, retain the saved value after a tab switch, and apply week start, language and Starlight',
	)
}

async function generalRetry(owner) {
	const second = await actor('mapper', { width: 1440 })
	const { page } = owner
	const path = '/user/settings/general'
	const name = field(page, legacy ? 'My Name' : 'Display name')
	const save = legacy ? page.locator('[data-cy=saveGeneralSettings]') : button(page, 'Save')
	const firstValue = 'Settings after interrupted confirmation'
	const secondValue = 'Settings written from the other device'
	const receipt = []
	let outage = 'write'
	let readFailures = 0
	let writes = 0
	await page.setViewportSize(plan(320))
	await visit(page, path)
	await expect(name).toBeVisible()
	const before = await name.inputValue()
	await page.route(/\/api\/v2\/user(?:\/settings\/general)?(?:\?.*)?$/, async (route) => {
		const url = new URL(route.request().url()).pathname
		const method = route.request().method()
		if (method === 'PATCH' && url === '/api/v2' + path) {
			writes++
			if (outage === 'write') {
				return route.fulfill({ status: 503, json: { message: 'Synthetic temporary outage' } })
			}
			const response = await route.fetch()
			receipt.push(response.status())
			return route.fulfill({ response })
		}
		if (outage === 'read' && method === 'GET' && url === '/api/v2/user') {
			readFailures++
			return route.fulfill({ status: 503, json: { message: 'Synthetic temporary outage' } })
		}
		return route.continue()
	})
	await name.fill(firstValue)
	const withheld = mutation(page, path, 'PATCH')
	await save.click()
	assert.equal((await withheld).status(), 503)
	await expect(name).toHaveValue(firstValue)
	assert.equal((await profile(owner)).settings.name ?? '', before)
	if (legacy) await page.locator('.global-notification .error').getByRole('button', { name: 'Close' }).click()
	else {
		await expect(name).toBeDisabled()
		await button(page, 'Reload settings').click()
		await expect(
			page.getByText('Settings reloaded. Review your remaining edits before saving.'),
		).toBeVisible()
		await expect(name).toHaveValue(firstValue)
		assert.equal(writes, 1)
	}
	await expect(save).toBeEnabled()

	outage = 'read'
	const applied = mutation(page, path, 'PATCH')
	await save.click()
	assert.ok((await applied).ok(), 'server committed the retry')
	await expect.poll(() => readFailures).toBeGreaterThan(0)
	assert.equal((await profile(owner)).settings.name, firstValue)
	await second.request(path, {
		method: 'PATCH',
		token: second.token,
		data: { name: secondValue, week_start: 4 },
		headers: { 'Content-Type': 'application/merge-patch+json' },
		status: [200, 204],
	})
	assert.equal((await profile(second)).settings.name, secondValue)
	outage = undefined
	if (legacy) {
		await expect(save).toHaveAttribute('aria-disabled', 'true')
		await shot(page, '320-settings-legacy-after-failed-confirmation', false)
		await page.reload()
	} else {
		await shot(page, '320-settings-after-failed-confirmation')
		await expect(
			page.getByText('Changes were saved. Reload settings to see the current values.'),
		).toBeVisible()
		await button(page, 'Reload settings').click()
	}
	await expect(name).toHaveValue(secondValue)
	await expect(page.getByRole('combobox', { name: 'Week starts on' })).toHaveValue('4')
	await shot(page, '320-settings-readback', !legacy)
	assert.equal(writes, 2, 'one rejected write and one accepted write, no new write during reconciliation')
	assert.equal(receipt.length, 1)
	assert.equal((await profile(second)).settings.name, secondValue)
	assert.deepEqual(second.errors, [])
	console.log(
		version,
		'settings preserves a rejected draft and never resends an accepted write after the read fails',
	)
}

async function barkFormAt(owner, width, port) {
	const { page, request, token } = owner
	const endpoint = '/user/push/bark'
	const changedNotice = legacy ? 'Save your changes before testing.' : 'Save these changes before testing.'
	const key = field(page, 'Device key')
	const value = replacement()
	const server = field(page, legacy ? 'Bark server URL' : 'Server URL')
	const save = button(page, legacy ? 'Save push settings' : 'Save settings')
	const test = button(page, legacy ? 'Send test push' : 'Send test')
	let writes = 0
	let dispatches = 0
	page.on('request', (req) => {
		const url = new URL(req.url()).pathname
		if (req.method() === 'POST' && url === '/api/v2' + endpoint) writes++
		if (url === '/api/v2' + endpoint + '/test') dispatches++
	})
	await page.route('**/api/v2' + endpoint + '/test', (route) => route.abort())
	await page.setViewportSize({ width, height: 950 })
	await visit(page, settings('push'))
	await expect(
		page.getByRole('heading', { name: legacy ? 'Mobile push · Bark' : 'Mobile push' }),
	).toBeVisible()
	await expect(test).toBeDisabled()
	assert.equal((await (await request(endpoint, { token })).json()).settings.has_key, false)
	const target = 'https://127.0.0.1:' + port
	await server.fill(target)
	await key.fill(value)
	await page.getByLabel(legacy ? 'Enable background push' : 'Enable push delivery', { exact: true }).check()
	const saved = mutation(page, endpoint, 'POST')
	await save.click()
	const result = await saved
	assert.ok(result.ok())
	assert.ok(!(await result.text()).includes(value))
	const push = await request(endpoint, { token })
	const stored = await push.text()
	assert.ok(!stored.includes(value))
	const settingsAfterSave = JSON.parse(stored).settings
	assert.equal(settingsAfterSave.has_key, true)
	assert.equal(settingsAfterSave.server_url, target)
	await expect(key).toHaveValue('')
	await expect(test).toBeEnabled()
	await shot(page, `${width}-bark-key-saved`, !legacy)
	await page.reload()
	await expect(test).toBeEnabled()
	await expect(key).toHaveValue('')
	await expect(server).toHaveValue(target)
	await shot(page, `${width}-bark-key-reloaded`, !legacy)
	await server.fill('https://127.0.0.1:9')
	await expect(test).toBeDisabled()
	await expect(page.getByText(changedNotice, { exact: true })).toBeVisible()
	const overflow = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)
	assert.ok(overflow <= 1, `${width}px document overflow: ${overflow}px`)
	await shot(page, `${width}-bark-pending-server`, !legacy)
	assert.equal(writes, 1)
	assert.equal(dispatches, 0)
	console.log(
		version,
		width,
		'Bark saves one private device key, hides it after reload, and leaves pending targets unsent',
	)
}

async function barkForm(owner) {
	await barkFormAt(owner, 1440, 1)
	for (const [user, width, port] of [
		['editor', 390, 2],
		['reader', 320, 3],
	]) {
		const narrow = await actor(user, { width })
		try {
			await barkFormAt(narrow, width, port)
			assert.deepEqual(narrow.errors, [])
		} finally {
			await narrow.context.close()
		}
	}
}

async function factor(owner) {
	const { generate } = createRequire(new URL('../../frontend/package.json', import.meta.url))('otplib')
	const { page } = owner
	const part = settings('totp')
	const pass = legacy ? page.locator('#totpEnrollPassword') : field(page, 'Current password')
	const enroll = button(page, legacy ? 'Enroll' : 'Create setup QR')
	const confirm = button(page, legacy ? 'Confirm' : 'Enable and sign out')
	const confirmCode = legacy ? page.locator('#totpConfirmPasscode') : field(page, 'Six-digit code')
	const confirmPassword = legacy ? page.locator('#totpConfirmPassword') : pass
	const key = legacy ? page.locator('.card strong').first() : page.locator('.profile-content .qr code')
	const qr = page.getByRole('img', { name: 'Authenticator QR code' })
	await visit(page, part)
	await expect(enroll).toBeVisible()
	await page.setViewportSize(plan(320))
	await shot(page, 'factor-before-320', !legacy)
	await pass.fill('wrong synthetic password')
	await enroll.click()
	await expect(authError(page)).toBeVisible()
	await owner.request('/user/settings/totp', { token: owner.token, status: 412 })
	await pass.fill(password)
	await enroll.click()
	if (!legacy) {
		await expect(qr).toBeVisible()
		await button(page, 'Show key').click()
	}
	await expect(key).toBeVisible()
	const secret = (await key.innerText()).trim()
	assert.ok(/^[A-Z2-7]+$/.test(secret), 'TOTP enrollment displays a generated key')
	privateValues.add(secret)
	if (!legacy) {
		const links = page.getByRole('navigation', { name: 'Account settings' })
		await links.getByRole('link', { name: 'General', exact: true }).click()
		await expect(key).toHaveCount(0)
		await expect(qr).toHaveCount(0)
		await links.getByRole('link', { name: 'Two-factor', exact: true }).click()
		await expect(confirmCode).toBeVisible()
		await expect(key).toHaveCount(0)
		await expect(qr).toHaveCount(0)
		await expect(pass).toHaveValue('')
	}
	let lastWindow = 0
	async function nextCode() {
		const now = Date.now()
		const window = Math.floor(now / 30_000)
		if (window === lastWindow || now % 30_000 > 26_000) await delay(31_000 - (now % 30_000))
		lastWindow = Math.floor(Date.now() / 30_000)
		const value = await generate({ secret })
		privateValues.add(value)
		return value
	}
	const setupCode = await nextCode()
	await confirmPassword.fill(password)
	if (!legacy) {
		await expect(confirmCode).toHaveAttribute('pattern', '[0-9]{6}')
		await confirmCode.fill('12345')
		await expect(confirm).toBeDisabled()
	}
	await confirmCode.fill(setupCode === '000000' ? '000001' : '000000')
	const badSetup = mutation(page, '/user/settings/totp/enable', 'POST')
	await confirm.click()
	assert.equal((await badSetup).status(), 412, 'invalid setup code was refused')
	await expect(authError(page)).toBeVisible()
	await confirmPassword.fill(password)
	const enabled = mutation(page, '/user/settings/totp/enable', 'POST')
	await confirmCode.fill(setupCode)
	await confirm.click()
	const enableResponse = await enabled
	assert.equal(enableResponse.status(), 200, 'browser enabled the factor')
	const loginButton = button(page, legacy ? 'Login' : 'Sign in')
	await expect(loginButton).toBeVisible()
	await revoked(owner)
	await page.locator('input[autocomplete=username]:visible').fill(owner.username)
	await page.locator('#password').fill(password)
	await loginButton.click()
	const code = page.locator('input[autocomplete=one-time-code]:visible')
	await expect(code).toBeVisible()
	await code.fill(await nextCode())
	const signedIn = mutation(page, '/login', 'POST')
	await loginButton.click()
	assert.ok((await signedIn).ok(), 'browser signed in with a fresh code')
	if (legacy) await expect(page.locator('.username-dropdown-trigger')).toBeVisible()
	else await expect(page.getByRole('button', { name: 'Account and display' })).toBeVisible()
	await visit(page, part)
	if (legacy) await button(page, 'Disable').click()
	const disable = button(page, legacy ? 'Disable two factor authentication' : 'Disable two-factor')
	const revoke = legacy ? page.locator('#totpDisablePasscode') : confirmCode
	const auth = legacy ? page.locator('#currentPassword') : pass
	await auth.fill(password)
	const disableCode = await nextCode()
	await revoke.fill(disableCode === '000000' ? '000001' : '000000')
	const badDisable = mutation(page, '/user/settings/totp/disable', 'POST')
	await disable.click()
	assert.equal((await badDisable).status(), 412, 'invalid disable code was refused')
	await expect(authError(page)).toBeVisible()
	await auth.fill(password)
	await revoke.fill(disableCode)
	const disabled = mutation(page, '/user/settings/totp/disable', 'POST')
	await disable.click()
	assert.ok((await disabled).ok(), 'browser disabled the factor')
	await expect(enroll).toBeVisible()
	await loginRequest(owner, password, 200)
	console.log(
		version,
		'TOTP enrollment, invalid codes, session revocation, fresh-code sign-in and disable passed',
	)
}

async function privacy(owner) {
	const { page, request, token } = owner
	const reader = await actor('editor', { width: 320 })
	const displayName = 'Midnight Heliograph'
	const identity = await profile(owner)
	assert.match(identity.email, /@[^@]+$/)
	privateValues.add(identity.email)
	await request('/user/settings/general', {
		method: 'PATCH',
		token,
		data: { name: displayName, discoverable_by_name: true, discoverable_by_email: true },
		headers: { 'Content-Type': 'application/merge-patch+json' },
		status: [200, 204],
	})
	const directory = async (term) => {
		const result = await reader.request('/users?' + new URLSearchParams({ q: term }), { token: reader.token })
		const items = (await result.json()).items
		const row = items.find((user) => user.id === identity.id)
		if (row) assert.ok(!row.email && !row.pending_email, 'lookup never sends either email address')
		return Boolean(row)
	}
	await visit(page, settings('general'))
	await page.setViewportSize(plan(320))
	const name = page.getByRole('checkbox', { name: legacy ? /search for my name/ : /find me by name/ })
	const email = page.getByRole('checkbox', {
		name: legacy ? /search for my full email/ : /find me by.*email/,
	})
	const save = legacy ? page.locator('[data-cy=saveGeneralSettings]') : button(page, 'Save')
	const persist = async (byName, byEmail) => {
		const done = mutation(page, '/user/settings/general', 'PATCH')
		await save.tap()
		assert.ok((await done).ok())
		await expect(save).toHaveAttribute(legacy ? 'aria-disabled' : 'disabled', legacy ? 'true' : '')
		const stored = (await profile(owner)).settings
		assert.equal(stored.discoverable_by_name, byName)
		assert.equal(stored.discoverable_by_email, byEmail)
	}
	await expect(name).toBeChecked()
	await expect(email).toBeChecked()
	assert.equal(await directory('Heliograph'), true)
	assert.equal(await directory(identity.email), true)
	assert.equal(await directory(identity.email.slice(0, -1)), false)
	await name.uncheck()
	await persist(false, true)
	assert.equal(await directory('Heliograph'), false)
	assert.equal(await directory(identity.email), true)
	await email.uncheck()
	await persist(false, false)
	assert.equal(await directory(identity.email), false)
	assert.equal(await directory(identity.username), true)
	await visit(page, settings('general'))
	await expect(name).not.toBeChecked()
	await expect(email).not.toBeChecked()
	await email.scrollIntoViewIfNeeded()
	await shot(page, '320-directory-visibility', !legacy)
	assert.deepEqual(reader.errors, [])
	await reader.context.close()
	console.log(
		version,
		'independent directory honors both switches, full email match and existing username lookup',
	)
}

async function picture(page, width, height, name) {
	const data = await page.evaluate(
		({ width, height }) => {
			const canvas = document.createElement('canvas')
			canvas.width = width
			canvas.height = height
			const ctx = canvas.getContext('2d')
			ctx.fillStyle = '#d8a657'
			ctx.fillRect(0, 0, width, height)
			ctx.fillStyle = '#254047'
			ctx.fillRect(16, 16, width - 32, height - 32)
			ctx.fillStyle = '#efdfaf'
			ctx.font = '32px sans-serif'
			ctx.textAlign = 'center'
			ctx.fillText('LAB', width / 2, height / 2 + 11)
			return canvas.toDataURL('image/png').split(',')[1]
		},
		{ width, height },
	)
	return { name, mimeType: 'image/png', buffer: Buffer.from(data, 'base64') }
}

async function avatarPrivacy(owner, header, photo) {
	const { page, request, token } = owner
	await page.setViewportSize(plan(390))
	const made = await request('/projects', {
		method: 'POST',
		token,
		data: { title: 'Field equipment' },
		status: [200, 201],
	})
	const { id } = await made.json()
	const project = await (await request('/projects/' + id, { token })).json()
	const board = project.views.find((item) => item.view_kind === 'kanban')
	assert.ok(board?.id)
	const path = `/projects/${id}/${board.id}`
	const share = await (
		await request(`/projects/${id}/shares`, {
			method: 'POST',
			token,
			data: { name: 'Equipment guest', permission: 0 },
			status: [200, 201],
		})
	).json()
	assert.ok(share.hash)
	privateValues.add(share.hash)
	const guest = await actor('guest', { authenticated: false })
	const guestAvatarRequests = []
	guest.page.on('request', (req) => {
		if (/\/api\/v2\/(avatar\/|user\/settings\/avatar)/.test(new URL(req.url()).pathname))
			guestAvatarRequests.push('avatar')
	})
	await visit(guest.page, '/share/' + share.hash + '/auth?view=' + board.id)
	await expect.poll(() => new URL(guest.page.url()).pathname).toBe(path)
	await expect(guest.page.locator('header.guest')).toContainText('Shared project')
	await expect(guest.page.locator('.mast .identity')).toHaveCount(0)
	assert.deepEqual(guestAvatarRequests, [])
	assert.deepEqual(guest.errors, [])
	await guest.context.close()
	await visit(page, path)
	await expect(photo).toHaveAttribute('src', /^blob:/)
	const beforeMask = await photo.getAttribute('src')
	await button(page, 'Display settings').click()
	await button(page, 'Mask for screenshot').click()
	await expect(photo).toHaveCount(0)
	await expect(header).toContainText('•')
	await expect
		.poll(() =>
			page.evaluate(async (source) => {
				try {
					return (await fetch(source)).ok
				} catch {
					return false
				}
			}, beforeMask),
		)
		.toBe(false)
	await shot(page, 'avatar-screenshot-mask-390')
	const pictureURL = (url) =>
		url.pathname.includes('/api/v2/avatar/') && url.searchParams.get('size') === '64'
	const failPhoto = (route) => route.fulfill({ status: 503 })
	await page.route(pictureURL, failPhoto)
	const failure = page.waitForResponse((response) => pictureURL(new URL(response.url())))
	await button(page, 'Exit privacy mode').click()
	assert.equal((await failure).status(), 503, 'header image read failed at the server boundary')
	await expect(photo).toHaveCount(0)
	await expect(header).toContainText('M')
	await page.unroute(pictureURL, failPhoto)
	await visit(page, path)
	await expect(photo).toHaveAttribute('src', /^blob:/)
	const beforeSignOut = await photo.getAttribute('src')
	const second = await actor('reader')
	await second.request('/user/settings/avatar/provider', {
		method: 'PUT',
		token: second.token,
		data: { avatar_provider: 'default' },
	})
	await second.context.close()
	await button(page, 'Account and display').click()
	await button(page.getByRole('dialog'), 'Sign out').click()
	const signIn = button(page, 'Sign in')
	await expect(signIn).toBeVisible()
	await page.locator('input[autocomplete=username]:visible').fill('reader')
	await page.locator('#password').fill(password)
	await signIn.click()
	await expect(header).toContainText('R')
	await expect(photo).toHaveCount(0)
	await expect
		.poll(() =>
			page.evaluate(async (source) => {
				try {
					return (await fetch(source)).ok
				} catch {
					return false
				}
			}, beforeSignOut),
		)
		.toBe(false)
	console.log(
		version,
		'guests skip avatar requests, screenshots conceal the avatar, and fallback and account changes release the previous image',
	)
}

async function storedAvatar({ request, token }) {
	const list = await (await request('/drive/files', { token })).json()
	const id = Math.max(...list.files.map((file) => file.file_id))
	assert.ok(Number.isInteger(id) && id > 0, 'Drive contains the uploaded avatar original')
	const uses = await (await request(`/drive/files/${id}/usages`, { token })).json()
	assert.ok(uses.some((use) => use.kind === 'avatar'))
	return (await request(`/drive/files/${id}/download`, { token })).body()
}

async function avatarModes(owner) {
	const { page } = owner
	const photo = page.locator(legacy ? '.username-dropdown-trigger img.avatar' : '.mast .identity .avatar img')
	const crop = page.getByRole('checkbox', { name: legacy ? /^Crop to a square/ : 'Crop to square' })
	const file = legacy
		? page.getByRole('main').locator('input[type=file]')
		: page.getByLabel(/^(Choose|Replace) image$/)
	const format = page.getByRole('dialog', { name: 'Choose how to upload images' })
	const webp = field(page, 'Compress as WebP')
	const path = '/user/settings/avatar'
	let writes = 0
	page.on('request', (req) => {
		if (req.method() === 'PUT' && new URL(req.url()).pathname === '/api/v2' + path) writes++
	})
	await visit(page, settings('avatar'))
	if (legacy) await page.locator('input[name=avatarProvider][value=upload]').click()
	else await page.getByRole('combobox', { name: 'Source' }).selectOption('upload')
	let prior
	for (const [width, cropped] of [
		[390, false],
		[320, true],
	]) {
		await page.setViewportSize(plan(width))
		if (legacy) await expect(crop).not.toBeChecked()
		if (legacy && cropped) await crop.check()
		const source = await picture(page, 350, 210, 'survey-uncropped.png')
		await file.setInputFiles(source)
		const receipt = mutation(page, path, 'PUT')
		if (legacy) {
			if (cropped) {
				await expect(page.locator('.vue-advanced-cropper')).toBeVisible()
				await button(page.getByRole('main'), /^Upload Avatar$/i).click()
				await expect(format.getByRole('listitem')).toContainText('avatar.png')
				await expect(format.getByRole('radio', { name: 'Upload original' })).toBeChecked()
			} else {
				await expect(page.locator('.vue-advanced-cropper')).toHaveCount(0)
				await expect(format.getByRole('listitem')).toContainText(source.name)
				await format.getByRole('radio', { name: 'Compress to WebP before uploading' }).check()
			}
			await shot(page, `${width}-avatar-${cropped ? 'cropped-png' : 'uncropped-webp'}`, false)
			await button(format, 'Upload images').click()
		} else {
			await expect(crop).not.toBeChecked()
			if (cropped) {
				await crop.check()
				await expect(field(page, 'Zoom')).toBeVisible()
				await webp.uncheck()
			} else {
				await expect(field(page, 'Zoom')).toHaveCount(0)
				await webp.check()
			}
			await shot(page, `${width}-avatar-${cropped ? 'cropped-png' : 'uncropped-webp'}`)
			await button(page, 'Save avatar').click()
		}
		const response = await receipt
		assert.ok(response.ok())
		assert.equal(response.request().headers()['x-vikunja-image-mode'], cropped ? 'original' : 'webp')
		const stored = await storedAvatar(owner)
		if (cropped) assert.equal(stored.subarray(1, 4).toString(), 'PNG')
		else assert.equal(stored.subarray(8, 12).toString(), 'WEBP')
		if (engine !== 'webkit') assert.ok(response.request().postDataBuffer()?.includes(stored))
		const size = await page.evaluate(
			async ({ bytes, type }) => {
				const image = new Image()
				image.src = 'data:image/' + type + ';base64,' + bytes
				await image.decode()
				return [image.naturalWidth, image.naturalHeight]
			},
			{ bytes: stored.toString('base64'), type: cropped ? 'png' : 'webp' },
		)
		if (cropped) {
			assert.ok(size[0] > 30 && size[0] <= 210)
			assert.equal(size[0], size[1])
		} else assert.deepEqual(size, [350, 210])
		await expect(photo).toHaveAttribute('src', /^blob:|^data:/)
		if (prior) await expect(photo).not.toHaveAttribute('src', prior)
		prior = await photo.getAttribute('src')
		console.log(version, width, cropped ? 'explicit crop and original PNG' : 'default uncropped WebP', size)
	}
	assert.equal(writes, 2)
	await page.reload()
	await expect(photo).toHaveAttribute('src', /^blob:|^data:/)
}

async function avatar(owner) {
	const { page, request, token } = owner
	const header = page.locator(legacy ? '.username-dropdown-trigger' : '.mast .identity .avatar')
	const photo = header.locator(legacy ? 'img.avatar' : 'img')
	if (!legacy) {
		await request('/user/settings/avatar/provider', {
			method: 'PUT',
			token,
			data: { avatar_provider: 'default' },
		})
	}
	await visit(page, settings('avatar'))
	const crop = page.getByRole('checkbox', { name: legacy ? /^Crop to a square/ : 'Crop to square' })
	const webp = field(page, 'Compress as WebP')
	const file = legacy
		? page.getByRole('main').locator('input[type=file]')
		: page.getByLabel(/^(Choose|Replace) image$/)
	const format = page.getByRole('dialog', { name: 'Choose how to upload images' })
	const send = button(page, 'Save avatar')
	if (legacy) await page.locator('input[name=avatarProvider][value=upload]').click()
	else {
		await expect(header).toContainText('M')
		await expect(photo).toHaveCount(0)
		await page.getByRole('combobox', { name: 'Source' }).selectOption('upload')
		await file.focus()
		await expect(file).toBeFocused()
	}
	let previous
	for (const [width, height] of [
		[350, 210],
		[128, 128],
	]) {
		const viewport = width === 128 ? 320 : 390
		await page.setViewportSize(plan(viewport))
		const name = width === 128 ? 'avatar-' + 'survey-frame-'.repeat(10) + '128x128.png' : 'avatar-350x210.png'
		const source = await picture(page, width, height, name)
		await file.setInputFiles(source)
		await expect(crop).not.toBeChecked()
		const done = mutation(page, '/user/settings/avatar', 'PUT')
		if (legacy) {
			await expect(format.getByRole('listitem')).toContainText(source.name)
			await expect(format.getByRole('radio', { name: 'Upload original' })).toBeChecked()
			await shot(page, `avatar-original-${width}x${height}-${viewport}`, false)
			await button(format, 'Upload images').click()
		} else {
			await expect(webp).not.toBeChecked()
			const metadata = page.getByText(/EXIF.*location/)
			await expect(metadata).toBeVisible()
			await metadata.scrollIntoViewIfNeeded()
			await expect(page.getByRole('slider', { name: 'Zoom' })).toHaveCount(0)
			await shot(page, `avatar-original-${width}x${height}-${viewport}`)
			await send.click()
		}
		const response = await done
		assert.ok(response.ok(), 'original avatar was accepted')
		assert.equal(response.request().headers()['x-vikunja-image-mode'], 'original')
		if (engine !== 'webkit') {
			assert.ok(
				response.request().postDataBuffer()?.includes(source.buffer),
				'unchanged original payload bytes',
			)
		}
		assert.ok((await storedAvatar(owner)).equals(source.buffer), 'unchanged original bytes in Drive')
		if (legacy) await expect(page.locator('.global-notification')).toContainText('Success')
		else await expect(page.getByText('Avatar updated.')).toBeVisible()
		await expect(photo).toHaveAttribute('src', /^blob:|^data:/)
		if (previous) await expect(photo).not.toHaveAttribute('src', previous)
		previous = await photo.getAttribute('src')
	}
	if (legacy) await crop.check()
	const source = await picture(page, 350, 210, 'avatar-crop.png')
	await file.setInputFiles(source)
	const done = mutation(page, '/user/settings/avatar', 'PUT')
	if (legacy) {
		await expect(page.locator('.vue-advanced-cropper')).toBeVisible()
		await page.locator('.vue-advanced-cropper').scrollIntoViewIfNeeded()
		await shot(page, 'avatar-crop-320', false)
		const apply = button(page.getByRole('main'), /^Upload Avatar$/i)
		await expect(apply).toBeEnabled()
		await apply.click()
		await format.getByRole('radio', { name: 'Compress to WebP before uploading' }).check()
		await button(format, 'Upload images').click()
	} else {
		await crop.check()
		await field(page, 'Zoom').fill('1.2')
		await webp.check()
		await page.setViewportSize(plan(320))
		await shot(page, 'avatar-crop-webp-320')
		await send.click()
	}
	const response = await done
	assert.ok(response.ok(), 'cropped WebP avatar was accepted')
	const req = response.request()
	assert.equal(req.headers()['x-vikunja-image-mode'], 'webp')
	const body = await storedAvatar(owner)
	assert.equal(body.subarray(0, 4).toString(), 'RIFF')
	assert.equal(body.subarray(8, 12).toString(), 'WEBP')
	if (engine !== 'webkit') assert.ok(req.postDataBuffer()?.includes(body), 'stored WebP matches its upload')
	const image = body.toString('base64')
	const decoded = await page.evaluate(async (data) => {
		const photo = new Image()
		photo.src = 'data:image/webp;base64,' + data
		await photo.decode()
		return [photo.naturalWidth, photo.naturalHeight]
	}, image)
	assert.equal(decoded[0], decoded[1], 'cropped upload is square')
	assert.ok(decoded[0] > 30 && decoded[0] <= 210)
	await expect(photo).toHaveAttribute('src', /^blob:|^data:/)
	await expect(photo).not.toHaveAttribute('src', previous)
	console.log(
		version,
		'avatar keeps original bytes, uploads an explicitly cropped WebP, and updates the header without reload',
	)
	if (!legacy && engine === 'chromium') await avatarPrivacy(owner, header, photo)
}

let failure
try {
	const owner = await actor('mapper')
	await {
		avatar,
		'avatar-modes': avatarModes,
		email,
		password: changePassword,
		recovery,
		general,
		'general-retry': generalRetry,
		'bark-form': barkForm,
		factor,
		privacy,
	}[suite](owner)
	assert.deepEqual(owner.errors, [], 'uncaught browser errors')
} catch (error) {
	failure = String(error.stack ?? error)
	for (const value of privateValues) failure = failure.replaceAll(value, '[synthetic credential withheld]')
} finally {
	await browser.close()
}
if (failure) {
	console.error(failure)
	process.exitCode = 1
}
