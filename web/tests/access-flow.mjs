import assert from 'node:assert/strict'
import { createHash, randomBytes } from 'node:crypto'
import { createServer } from 'node:http'
import { join } from 'node:path'
import { chromium, firefox, webkit, expect as baseExpect } from '@playwright/test'

const {
	LAB_ORIGIN: origin,
	LAB_DATABASE: database,
	ACCESS_VERSION: version,
	ACCESS_EVIDENCE: output,
	ACCESS_SUITE: suite,
	ACCESS_TEST_MAILBOX: inbox,
	SYNTHETIC_LAB_LOGIN: password,
	ENGINE: engine,
} = process.env
assert.match(origin, /^http:\/\/127\.0\.0\.1:\d+$/)
assert.match(database, /^rehearsal_[0-9a-f]{12}_b$/)
assert.ok(output && password && !process.env.DATABASE_URL)
if (inbox) assert.match(inbox, /^http:\/\/127\.0\.0\.1:\d+$/)
const legacy = version === 'legacy'
const expect = baseExpect.configure({ timeout: 11_000 })
const backend = origin + '/api/v2'
const browser = await { chromium, firefox, webkit }[engine].launch({
	executablePath: process.env.BROWSER_PATH,
	...(engine === 'chromium' && { args: ['--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1'] }),
})
const interrupted = new WeakMap()
let stage = 'start'

async function actor(width = 320, callbackOrigin) {
	const context = await browser.newContext({
		locale: 'en-US',
		reducedMotion: 'reduce',
		serviceWorkers: 'block',
		viewport: { width, height: width < 600 ? 680 : 870 },
		isMobile: width < 600 && engine !== 'firefox',
		hasTouch: width < 600,
	})
	await context.route('**/*', (route) => {
		const url = new URL(route.request().url())
		return url.origin === origin || url.origin === callbackOrigin || ['blob:', 'data:'].includes(url.protocol)
			? route.continue()
			: route.abort()
	})
	if (legacy)
		await context.addInitScript((base) => {
			if (location.origin !== base) return
			window.TESTING = true
			window.API_URL = base
			localStorage.setItem('API_URL', base)
		}, origin)
	context.on('page', (page) =>
		page.on('requestfailed', (request) => {
			if (request.failure()?.errorText.includes('ERR_NETWORK_CHANGED'))
				interrupted.set(page, (interrupted.get(page) ?? 0) + 1)
		}),
	)
	const page = await context.newPage()
	page.setDefaultTimeout(13_000)
	return { context, page }
}

async function visit(page, route, secret = false) {
	for (let retry = 0; retry < 3; retry++) {
		const count = interrupted.get(page) ?? 0
		try {
			await page.goto(origin + route)
			if ((interrupted.get(page) ?? 0) === count) return
		} catch (error) {
			if (!error.message.includes('ERR_NETWORK_CHANGED')) throw error
		}
		console.log(version, stage, 'ERR_NETWORK_CHANGED')
		if (secret) throw new Error('Network change during an account link visit')
		await page.waitForTimeout(600 * (retry + 1))
	}
	throw new Error('Loopback navigation repeatedly interrupted')
}

async function capture(page, name) {
	const overflow = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)
	assert.ok(overflow <= 1, `${name} overflows by ${overflow}px`)
	await page.evaluate(() => document.fonts.ready)
	const sensitive = page.locator(
		'input[type=password], input[autocomplete=current-password], input[autocomplete=new-password]',
	)
	const filled = await sensitive.evaluateAll((inputs) => inputs.some((input) => input.value.length > 0))
	await page.screenshot({
		path: join(output, name + '.png'),
		animations: 'disabled',
		mask: filled ? [sensitive] : [],
		maskColor: '#dedfdd',
	})
}

function awaits(page, path, method = 'POST') {
	const pending = page.waitForResponse(
		(response) => response.url().split('?')[0] === backend + path && response.request().method() === method,
	)
	// An action may fail before it produces a response. The caller still observes the original rejection.
	void pending.catch(() => {})
	return pending
}

function loginForm(page) {
	const username = page.locator(legacy ? '#username' : 'input[autocomplete=username]')
	const passwordField = page.locator('#password')
	const submit = legacy
		? page.locator('.login-submit')
		: page.getByRole('button', { name: 'Sign in', exact: true })
	return { username, passwordField, submit }
}

async function submitLogin(page, username = 'mapper', secret = password) {
	const form = loginForm(page)
	await form.username.fill(username)
	await form.passwordField.fill(secret)
	const login = awaits(page, '/login')
	await form.submit.click()
	return login
}

async function profile(response, username) {
	assert.equal(response.status(), 200)
	assert.ok(response.request().headers().authorization?.startsWith('Bearer '))
	const account = await response.json()
	assert.equal(account.username, username)
	return account.id
}

async function login() {
	const protectedRoute = '/projects/9/64'
	stage = 'anonymous-deep-link'
	const initial = await actor()
	const { page } = initial
	await visit(page, protectedRoute)
	await loginForm(page).submit.waitFor()
	if (legacy) assert.equal(new URL(page.url()).pathname, '/login')
	await capture(page, 'anonymous-320')
	stage = 'empty-login-form'
	let writes = 0
	page.on('request', (request) => {
		if (request.method() === 'POST' && request.url() === backend + '/login') writes++
	})
	if (!legacy) {
		await loginForm(page).submit.click()
		assert.equal(writes, 0)
		assert.equal(await loginForm(page).username.evaluate((input) => input.validity.valueMissing), true)
	}
	for (const [label, user, secret] of [
		['wrong-password', 'mapper', 'Offline-rejected-65'],
		['unknown-user', 'access-lab-missing', password],
	]) {
		stage = label
		const denied = await submitLogin(page, user, secret)
		assert.equal(denied.status(), 403)
		assert.equal((await denied.json()).code, 1011)
		await page
			.locator(legacy ? 'div.message.danger' : 'form [role=alert]')
			.first()
			.waitFor()
		await loginForm(page).submit.waitFor()
	}
	assert.equal(writes, 2)
	stage = 'deep-link-after-login'
	const user = awaits(page, '/user', 'GET')
	assert.equal((await submitLogin(page)).status(), 200)
	await profile(await user, 'mapper')
	await page.waitForURL(origin + protectedRoute)
	const card = page.locator(legacy ? '[data-task-id]' : '[data-card]')
	await card.first().waitFor()
	assert.equal(await loginForm(page).submit.count(), 0)
	await initial.context.close()
	for (const offset of [1, -1]) {
		stage = offset > 0 ? 'clock-ahead' : 'clock-behind'
		const { context, page } = await actor(1366)
		await page.clock.install({ time: new Date(Date.now() + offset * 20 * 60_000) })
		await visit(page, '/login')
		const signIn = awaits(page, '/user', 'GET')
		const response = await submitLogin(page)
		if (response.status() !== 200) console.log(version, stage, 'login status', response.status())
		assert.equal(response.status(), 200)
		await profile(await signIn, 'mapper')
		const workspace = page.locator(legacy ? '[data-tour=nav-calendar]' : '.identity').first()
		await workspace.waitFor()
		assert.equal(await loginForm(page).submit.count(), 0)
		const refresh = []
		context.on('response', (response) => {
			if (['/user/token/refresh', '/user/token'].some((path) => response.url() === backend + path))
				refresh.push(response.status())
		})
		for (let reload = 0; reload < 3; reload++) {
			const request = awaits(page, '/user', 'GET')
			await page.reload({ waitUntil: 'domcontentloaded' })
			await profile(await request, 'mapper')
			await workspace.waitFor()
			assert.equal(await loginForm(page).submit.count(), 0)
		}
		assert.ok(refresh.length <= 3 && refresh.every((status) => status === 200), 'unexpected refresh behavior')
		console.log(version, stage, 'signed in and reloaded three times, successful refreshes', refresh.length)
		await context.close()
	}
	console.log(version, 'blank and rejected credentials, deep project return and clock drift passed')
}

async function mobileLogin() {
	const { page, context } = await actor(360)
	await page.setViewportSize({ width: 360, height: 800 })
	stage = 'mobile-login-form'
	await visit(page, '/login')
	const { username, passwordField, submit } = loginForm(page)
	await username.fill('mapper')
	await passwordField.fill(password)
	await expect(passwordField).toHaveAttribute('type', 'password')
	for (const control of [username, passwordField, submit]) {
		const bounds = await control.boundingBox()
		assert.ok(bounds && bounds.x >= 0 && bounds.x + bounds.width <= 361, 'mobile login control fits')
	}
	await capture(page, '360-login-form-filled')
	stage = 'mobile-login-submit'
	const auth = awaits(page, '/login')
	const user = awaits(page, '/user', 'GET')
	await submit.tap()
	assert.equal((await auth).status(), 200)
	await profile(await user, 'mapper')
	await page.waitForURL(origin + '/')
	await expect(page.locator(legacy ? '[data-tour="account-menu"]' : '.identity')).toBeVisible()
	await expect(submit).toHaveCount(0)
	await capture(page, '360-login-workspace')
	await context.close()
	console.log(version, '360px mobile sign-in fits before and after the real credential exchange')
}

async function registration() {
	const requiresEmail = suite === 'registration'
	assert.equal(Boolean(inbox), requiresEmail)
	const { page, context } = await actor()
	const name = 'access-' + randomBytes(6).toString('hex')
	const email = name + '@example.test'
	const secret = 'Offline-' + randomBytes(16).toString('hex')
	const username = page.locator(legacy ? '#username' : 'input[autocomplete=username]')
	const emailField = page.locator('input[type=email]')
	const passwords = page.locator('input[autocomplete=new-password], #password[type=password]')
	const submit = legacy
		? page.locator('#register-submit')
		: page.getByRole('button', { name: 'Create account', exact: true })
	stage = 'registration-form'
	await visit(page, '/register')
	await submit.waitFor()
	await capture(page, 'register-320')
	await username.fill(name)
	await emailField.fill(email)
	await passwords.first().fill(secret)
	if (!legacy) {
		await passwords.nth(1).fill('Mismatched-Offline')
		await submit.click()
		await page.getByRole('alert').filter({ hasText: 'Passwords do not match' }).waitFor()
		await passwords.nth(1).fill(secret)
	}
	if (!requiresEmail) {
		stage = 'registered-username-rejected'
		await username.fill('mapper')
		const duplicate = awaits(page, '/register')
		await submit.click()
		const rejected = await duplicate
		assert.ok([400, 409, 422].includes(rejected.status()))
		assert.equal((await rejected.json()).code, 1001)
		await username.fill(name)
	}
	stage = requiresEmail ? 'register-send-mail' : 'register-without-mail'
	const attempts = []
	const count = (request) => {
		if (request.method() === 'POST' && [backend + '/register', backend + '/login'].includes(request.url()))
			attempts.push(new URL(request.url()).pathname)
	}
	page.on('request', count)
	const created = awaits(page, '/register')
	const autoLogin = awaits(page, '/login')
	const profileAfterSignup = requiresEmail ? undefined : awaits(page, '/user', 'GET')
	await submit.click()
	assert.equal((await created).status(), 201)
	assert.equal((await autoLogin).status(), requiresEmail ? 412 : 200)
	assert.deepEqual(attempts, ['/api/v2/register', '/api/v2/login'])
	page.off('request', count)
	if (!requiresEmail) {
		await profile(await profileAfterSignup, name)
		await context.close()
		if (!legacy) await signupFromAuthorization()
		console.log(
			version,
			'public signup without mail, automatic sign-in and duplicate username rejection passed',
		)
		return
	}
	await page
		.getByText(/check your inbox|confirmation email/i)
		.first()
		.waitFor()
	await capture(page, 'check-inbox-320')
	stage = 'pending-login'
	await visit(page, '/login')
	assert.equal((await submitLogin(page, name, secret)).status(), 412)
	await page
		.getByText(/confirm your email|email address of the user not confirmed/i)
		.first()
		.waitFor()
	stage = 'read-local-smtp'
	let token
	await expect
		.poll(async () => {
			const response = await context.request.get(
				inbox + '/?' + new URLSearchParams({ to: email, purpose: 'userEmailConfirm' }),
			)
			if (response.status() === 200) token = (await response.json()).token
			return Boolean(token)
		})
		.toBe(true)
	const link = '/#userEmailConfirm=' + token
	async function confirm(status) {
		const response = awaits(page, '/user/confirm')
		await visit(page, link, true)
		if (!legacy) await page.getByRole('button', { name: 'Confirm email', exact: true }).click()
		const reply = await response
		assert.equal(reply.status(), status)
		if (!legacy) assert.equal(new URL(page.url()).hash, '')
	}
	stage = 'confirm-mail'
	await confirm(200)
	await page
		.getByText(/successfully confirmed|email confirmed/i)
		.first()
		.waitFor()
	stage = 'replay-mail'
	await visit(page, '/login')
	await confirm(412)
	stage = 'confirmed-login'
	await visit(page, '/login')
	const user = awaits(page, '/user', 'GET')
	assert.equal((await submitLogin(page, name, secret)).status(), 200)
	await profile(await user, name)
	await context.close()
	console.log(version, 'registration, actual SMTP confirmation, pending refusal and one-use mail passed')
}

async function signupFromAuthorization() {
	stage = 'signup-then-native-consent'
	const { context, page } = await actor()
	const username = 'client-access-' + randomBytes(5).toString('hex')
	const password = 'Offline-' + randomBytes(14).toString('hex')
	const client = 'Local signup client'
	const query = new URLSearchParams({
		response_type: 'code',
		client_id: client,
		redirect_uri: 'http://127.0.0.1:8951/callback',
		code_challenge: randomBytes(32).toString('base64url'),
		code_challenge_method: 'S256',
		state: randomBytes(16).toString('base64url'),
	})
	await visit(page, '/oauth/authorize?' + query)
	const create = page.getByRole('button', { name: 'Create account', exact: true })
	await create.click()
	await page.locator('input[autocomplete=username]').fill(username)
	await page.locator('input[type=email]').fill(username + '@example.test')
	for (const input of await page.locator('input[autocomplete=new-password]').all()) await input.fill(password)
	const created = awaits(page, '/register')
	const signed = awaits(page, '/login')
	const profile = awaits(page, '/user', 'GET')
	let grants = 0
	page.on('request', (request) => {
		if (request.url() === backend + '/oauth/authorize') grants++
	})
	await create.click()
	assert.equal((await created).status(), 201)
	assert.equal((await signed).status(), 200)
	assert.equal((await (await profile).json()).username, username)
	await page.getByRole('button', { name: 'Allow sign-in', exact: true }).waitFor()
	assert.equal(await page.getByText(client, { exact: true }).count(), 1)
	assert.equal(grants, 0)
	await context.close()
	console.log(version, 'signup from native authorization preserved the explicit consent screen')
}

async function sessions() {
	const { page, context } = await actor(1366)
	const path = '/user/settings/sessions'
	const current = legacy
		? page.locator('.session-list .tag.is-primary')
		: page.getByText(/^(Current|本次登录)$/)
	const refreshButton = page.getByRole('button', { name: /^(Refresh sessions|刷新设备)$/ })
	const renewals = []
	page.on('response', (response) => {
		if (response.url() === backend + '/user/token/refresh') renewals.push(response.status())
	})
	stage = 'active-session-list'
	await visit(page, path)
	const signed = await submitLogin(page)
	assert.equal(signed.status(), 200)
	const { token } = await signed.json()
	assert.ok(token)
	await current.waitFor()
	const readIdentity = (credential) =>
		context.request.get(backend + '/user', {
			headers: { Authorization: 'Bearer ' + credential },
		})
	assert.equal((await readIdentity(token)).status(), 200)
	if (!legacy) {
		stage = 'resource-rejection-without-expiry'
		let deniedReads = 0
		let denialRenewals = 0
		const countAfterDenial = (request) => {
			if (deniedReads && request.url() === backend + '/user/token/refresh') denialRenewals++
		}
		page.on('request', countAfterDenial)
		const endpoint = (url) => url.origin + url.pathname === backend + '/user/sessions'
		const reject = async (route) => {
			deniedReads++
			await route.fulfill({ status: 401, json: { code: 1002, message: 'Resource access refused' } })
		}
		await page.route(endpoint, reject)
		await refreshButton.click()
		await expect.poll(() => deniedReads).toBeGreaterThan(0)
		// A failed list is rendered after any transport retry has finished.
		await page.locator('section').filter({ has: current }).waitFor({ state: 'hidden' })
		await page.unroute(endpoint, reject)
		page.off('request', countAfterDenial)
		console.log(version, 'simulated unrelated 401, reads', deniedReads, 'refreshes', denialRenewals)
		assert.equal(deniedReads, 1)
		assert.equal(denialRenewals, 0)
		await refreshButton.click()
		await current.waitFor()
	}
	const recorded = []
	page.on('response', (response) => {
		if (response.url().split('?')[0] === backend + '/user/sessions') recorded.push(response.status())
	})
	stage = 'genuine-access-expiry'
	let expired
	await expect
		.poll(
			async () => {
				expired = await readIdentity(token)
				return expired.status()
			},
			{ timeout: 22_000, intervals: [1_000] },
		)
		.toBe(401)
	assert.equal((await expired.json()).code, 11)
	const refreshBefore = renewals.length
	if (legacy) {
		await page.reload({ waitUntil: 'domcontentloaded' })
	} else {
		await refreshButton.click()
	}
	if (legacy) await expect.poll(() => renewals.filter((status) => status === 200).length).toBeGreaterThan(0)
	else await expect.poll(() => renewals.length).toBe(refreshBefore + 1)
	await expect.poll(() => recorded.at(-1)).toBe(200)
	if (!legacy) assert.equal(renewals.at(-1), 200)
	if (!legacy) assert.deepEqual(recorded, [401, 200])
	await current.waitFor()
	console.log(
		version,
		'expired bearer returned 401/11, refresh returned 200, active device recovered',
		recorded.join('/'),
	)
	stage = 'genuine-server-revocation'
	let restoredToken
	const observe = (request) => {
		if (request.url().split('?')[0] === backend + '/user/sessions')
			restoredToken = request.headers().authorization?.slice(7)
	}
	page.on('request', observe)
	if (legacy) await page.reload({ waitUntil: 'domcontentloaded' })
	else await refreshButton.click()
	await expect.poll(() => Boolean(restoredToken)).toBe(true)
	page.off('request', observe)
	const sessions = await context.request.get(backend + '/user/sessions', {
		headers: { Authorization: 'Bearer ' + restoredToken },
	})
	assert.equal(sessions.status(), 200)
	const { items } = await sessions.json()
	const currentId = JSON.parse(Buffer.from(restoredToken.split('.')[1], 'base64url')).sid
	assert.ok(items.some((item) => item.id === currentId))
	const other = await actor(1366)
	try {
		const signedSeparately = await other.context.request.post(backend + '/login', {
			data: { username: 'mapper', password },
		})
		assert.equal(signedSeparately.status(), 200)
		const admin = (await signedSeparately.json()).token
		const revoke = await other.context.request.delete(
			backend + '/user/sessions/' + encodeURIComponent(currentId),
			{
				headers: { Authorization: 'Bearer ' + admin },
			},
		)
		assert.equal(revoke.status(), 204)
	} finally {
		await other.context.close()
	}
	const revoked = await readIdentity(restoredToken)
	assert.equal(revoked.status(), 401)
	assert.equal((await revoked.json()).code, 11)
	const renew = awaits(page, '/user/token/refresh')
	if (legacy) await page.reload({ waitUntil: 'domcontentloaded' })
	else await refreshButton.click()
	const refused = await renew
	assert.equal(refused.status(), 401)
	const { code } = await refused.json()
	assert.ok([16002, 16003].includes(code))
	await loginForm(page).username.waitFor()
	console.log(version, 'revoked bearer returned 401/11, refresh rejected with', code)
	await context.close()
}

async function authorize() {
	let result
	const listener = createServer((request, response) => {
		const target = new URL(request.url, 'http://127.0.0.1')
		if (target.pathname !== '/callback') {
			response.writeHead(404).end()
			return
		}
		result = { code: target.searchParams.get('code'), state: target.searchParams.get('state') }
		response
			.writeHead(200, { 'Cache-Control': 'no-store', 'Content-Type': 'text/plain' })
			.end('Local client callback')
	})
	await new Promise((ready) => listener.listen(0, '127.0.0.1', ready))
	const callbackOrigin = 'http://127.0.0.1:' + listener.address().port
	const { context, page } = await actor(320, callbackOrigin)
	const callback = callbackOrigin + '/callback'
	try {
		for (const copied of [false, true]) {
			stage = copied ? 'authorized-copy-link' : 'anonymous-authorize-link'
			result = undefined
			const verifier = randomBytes(32).toString('base64url')
			const state = randomBytes(16).toString('base64url')
			const client = 'vikunja'
			const query = new URLSearchParams({
				response_type: 'code',
				client_id: client,
				redirect_uri: callback,
				code_challenge: createHash('sha256').update(verifier).digest('base64url'),
				code_challenge_method: 'S256',
				state,
			})
			const direct = '/oauth/authorize?' + query.toString()
			const outgoing = legacy ? awaits(page, '/oauth/authorize') : undefined
			await visit(page, copied ? '/login#redirect=' + encodeURIComponent(direct) : direct, copied)
			if (!copied) {
				if (legacy) {
					await page.waitForURL(/\/login#redirect=/)
					assert.ok(decodeURIComponent(new URL(page.url()).hash.slice(10)) === direct)
				}
				assert.equal((await submitLogin(page)).status(), 200)
			} else assert.equal(await loginForm(page).submit.count(), 0)
			if (legacy) {
				const receipt = await outgoing
				assert.ok(receipt.ok())
				await expect.poll(() => Boolean(result)).toBe(true)
			} else {
				const allow = page.getByRole('button', { name: /^(Allow sign-in|允许登录)$/ })
				await allow.waitFor()
				assert.equal(result, undefined)
				assert.equal(new URL(page.url()).search, '')
				if (!copied) await capture(page, 'local-client-consent-320')
				const receipt = awaits(page, '/oauth/authorize')
				await allow.click()
				assert.ok((await receipt).ok())
				await expect.poll(() => Boolean(result)).toBe(true)
			}
			stage = 'local-client-token-exchange'
			assert.ok(result?.code && result.state === state)
			const response = await context.request.post(backend + '/oauth/token', {
				data: {
					grant_type: 'authorization_code',
					client_id: client,
					redirect_uri: callback,
					code: result.code,
					code_verifier: verifier,
				},
			})
			assert.equal(response.status(), 200)
			const { access_token: token, refresh_token: refresh } = await response.json()
			assert.ok(token && refresh)
			const account = await context.request.get(backend + '/user', {
				headers: { Authorization: 'Bearer ' + token },
			})
			assert.ok(account.ok() && (await account.json()).username === 'mapper')
		}
		console.log(version, 'copied and fresh browser authorization, loopback and local token exchange passed')
	} finally {
		await context.close()
		listener.closeAllConnections()
		await new Promise((ready) => listener.close(ready))
	}
}

async function tokens() {
	const { context, page } = await actor(legacy ? 1366 : 320)
	const path = '/user/settings/api-tokens'
	const title = 'Local scoped checklist'
	stage = 'token-prefill'
	await visit(page, path + '?' + new URLSearchParams({ title, scopes: 'tasks:read_all' }))
	const login = await submitLogin(page)
	assert.equal(login.status(), 200)
	const owner = (await login.json()).token
	const name = legacy ? page.locator('#apiTokenTitle') : page.getByLabel(/^(Token name|令牌名称)$/)
	await expect(name).toHaveValue(title)
	const scope = legacy
		? page
				.locator('.mbe-2')
				.filter({ has: page.getByRole('checkbox', { name: 'tasks', exact: true }) })
				.getByRole('checkbox', { name: 'read all', exact: true })
		: page.getByRole('checkbox', { name: 'tasks:read_all', exact: true })
	await expect(scope).toBeChecked()
	await capture(page, legacy ? 'token-prefill-1366' : 'token-prefill-320')
	stage = 'token-create'
	const dialog = page.locator('dialog[open]').last()
	if (!legacy) await page.getByRole('button', { name: /^(Review permissions|核对授权)$/ }).click()
	const created = awaits(page, '/tokens')
	if (legacy) await page.locator('form').filter({ has: name }).locator('[type=submit]').click()
	else await dialog.getByRole('button', { name: /^(Create token|确认创建)$/ }).click()
	const response = await created
	assert.ok(response.ok())
	const { token, id } = await response.json()
	assert.ok(token && id)
	const auth = { Authorization: 'Bearer ' + token }
	assert.ok((await context.request.get(backend + '/tasks', { headers: auth })).ok())
	assert.ok(
		[401, 403].includes((await context.request.get(backend + '/projects', { headers: auth })).status()),
	)
	stage = 'token-reload-and-failed-revoke'
	await visit(page, path)
	const row = page.locator(legacy ? 'tbody tr' : '.keys article').filter({ hasText: title })
	await row.waitFor()
	assert.ok(!(await page.locator('body').innerText()).includes(token))
	assert.ok(
		!(await page.evaluate(() => JSON.stringify([localStorage, sessionStorage, history.state]))).includes(
			token,
		),
	)
	const target = backend + '/tokens/' + id
	const failRevoke = (route) =>
		route.request().method() === 'DELETE'
			? route.fulfill({ status: 500, json: { message: 'Lab revoke failure' } })
			: route.continue()
	await page.route(target, failRevoke)
	const open = legacy
		? row.locator('td:last-child button')
		: row.getByRole('button', { name: new RegExp('^(Revoke|撤销) #' + id + '$') })
	await open.click()
	const confirm = legacy
		? dialog.locator('[data-cy=modalPrimary]')
		: dialog.getByRole('button', { name: /^(Confirm revocation|确认撤销)$/ })
	const failed = awaits(page, '/tokens/' + id, 'DELETE')
	await confirm.click()
	assert.equal((await failed).status(), 500)
	await expect(confirm).toBeEnabled()
	await expect(dialog).toBeVisible()
	assert.ok((await context.request.get(backend + '/tasks', { headers: auth })).ok())
	await page.unroute(target, failRevoke)
	stage = 'token-revoke-retry'
	const revoked = awaits(page, '/tokens/' + id, 'DELETE')
	await confirm.click()
	assert.ok((await revoked).ok())
	await expect(row).toHaveCount(0)
	assert.ok([401, 403].includes((await context.request.get(backend + '/tasks', { headers: auth })).status()))
	stage = 'token-pagination'
	const headers = { Authorization: 'Bearer ' + owner }
	const info = await context.request.get(backend + '/info')
	assert.ok(info.ok())
	const limit = (await info.json()).max_items_per_page
	const size = legacy ? limit : Math.min(limit, 20)
	assert.ok(Number.isInteger(size) && size > 1 && size <= 100)
	const existing = await context.request.get(backend + '/tokens', { headers })
	assert.ok(existing.ok())
	const { total } = await existing.json()
	assert.ok(Number.isInteger(total) && total < size)
	for (let index = total; index <= size; index++) {
		const seeded = await context.request.post(backend + '/tokens', {
			headers,
			data: {
				title: 'Pagination fixture ' + index,
				permissions: { tasks: ['read_all'] },
				expires_at: '2099-01-01T00:00:00Z',
			},
		})
		assert.ok(seeded.ok())
	}
	await visit(page, path)
	const rows = page.locator(legacy ? 'tbody tr' : '.keys article')
	await expect(rows).toHaveCount(size)
	const next = legacy
		? page.locator('nav.pagination').getByText('2', { exact: true })
		: page.getByRole('button', { name: /^(Next page|下一页)$/ })
	await next.click()
	await page.waitForURL(/\bpage=2/)
	await expect(rows).toHaveCount(1)
	await page.reload()
	await expect(rows).toHaveCount(1)
	stage = 'token-list-failure'
	const tokenList = (url) => url.origin + url.pathname === backend + '/tokens'
	await page.route(tokenList, (route) =>
		route.request().method() === 'GET'
			? route.fulfill({ status: 500, json: { message: 'Lab list failure' } })
			: route.continue(),
	)
	await page.reload()
	await page
		.locator(legacy ? '.load-error' : '.keys [role=alert]')
		.first()
		.waitFor()
	await expect(rows).toHaveCount(0)
	await context.close()
	console.log(
		version,
		'token scope, one-time secret, failed revoke, explicit retry, pagination and list errors passed',
	)
}

async function logout() {
	const { context, page } = await actor(1366)
	stage = 'owner-private-project'
	await visit(page, '/login')
	const login = await submitLogin(page)
	assert.equal(login.status(), 200)
	const owner = (await login.json()).token
	const title = 'Owner-only project ' + randomBytes(5).toString('hex')
	const created = await context.request.post(backend + '/projects', {
		headers: { Authorization: 'Bearer ' + owner },
		data: { title },
	})
	assert.ok(created.ok())
	const { id } = await created.json()
	assert.ok(id > 0)
	const path = '/projects/' + id
	await visit(page, path)
	await page.getByText(title, { exact: true }).first().waitFor()
	if (legacy)
		await page.waitForFunction(
			(id) => JSON.parse(localStorage.getItem('projectHistory') || '[]').some((item) => item.id === id),
			id,
		)
	stage = 'owner-sign-out'
	const identity = page.locator(legacy ? '.navbar .username-dropdown-trigger' : '.identity')
	await identity.click()
	const signedOut = awaits(page, '/logout')
	if (legacy)
		await page
			.locator('.dropdown-item')
			.filter({ hasText: /^(Logout|注销)$/ })
			.click()
	else await page.getByRole('button', { name: /^(Sign out|退出登录)$/ }).click()
	assert.ok((await signedOut).ok())
	await loginForm(page).username.waitFor()
	assert.equal(await page.evaluate(() => localStorage.getItem('token') === null), true)
	assert.equal(await page.evaluate(() => localStorage.getItem('projectHistory') === null), true)
	assert.equal(await page.getByText(title, { exact: true }).count(), 0)
	const expired = await context.request.get(backend + '/user', {
		headers: { Authorization: 'Bearer ' + owner },
	})
	assert.equal(expired.status(), 401)
	stage = 'second-account-isolation'
	const shown = awaits(page, '/user', 'GET')
	const viewer = await submitLogin(page, 'reader')
	assert.equal(viewer.status(), 200)
	const reader = (await viewer.json()).token
	await profile(await shown, 'reader')
	await identity.waitFor()
	const inaccessible = await context.request.get(backend + path, {
		headers: { Authorization: 'Bearer ' + reader },
	})
	assert.ok([403, 404].includes(inaccessible.status()))
	await visit(page, '/user/settings/sessions')
	const current = legacy
		? page.locator('.session-list .tag.is-primary')
		: page.getByText(/^(Current|本次登录)$/)
	await current.first().waitFor()
	assert.equal(await page.getByText(title, { exact: true }).count(), 0)
	assert.equal(await page.evaluate((name) => JSON.stringify(localStorage).includes(name), title), false)
	await context.close()
	console.log(
		version,
		'private project, ordinary sign-out, session revocation and same-browser second account isolation passed',
	)
}

try {
	await {
		login,
		'mobile-login': mobileLogin,
		registration,
		'public-signup': registration,
		authorize,
		sessions,
		tokens,
		logout,
	}[suite]()
} catch (error) {
	// Playwright's diagnostics include navigated URLs and input values. Report only the step and callsite.
	const callsite = error.stack?.split('\n').find((line) => /access-flow\.mjs:\d+:\d+/.test(line))
	console.error(version, suite, stage, error.name, callsite || '')
	process.exitCode = 1
} finally {
	await browser.close()
}
