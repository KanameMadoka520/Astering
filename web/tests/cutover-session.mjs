/** Session expiry against real servers and a maintenance proxy. Use the private launcher. */
import assert from 'node:assert/strict'
import { createInterface } from 'node:readline'
import { join } from 'node:path'
import { chromium, webkit, expect as playwrightExpect, request } from '@playwright/test'

const { LAB_ORIGIN: home, LAB_LOGIN, ENGINE, BROWSER_PATH, CUTOVER_EVIDENCE } = process.env
assert.ok(home === 'http://127.0.0.1:13456' && LAB_LOGIN && CUTOVER_EVIDENCE && !process.env.DATABASE_URL)
const browser = await { chromium, webkit }[ENGINE].launch({ executablePath: BROWSER_PATH })
const api = await request.newContext({ baseURL: home + '/api/v2/' })
const lines = createInterface({ input: process.stdin, terminal: false })
const expect = playwrightExpect.configure({ timeout: 12_000 })
const renew = home + '/api/v2/user/token/refresh'
const title = 'Authorized mobile cutover task'
const actors = {}
const release = Promise.withResolvers()
let phase, project, card, board

const shot = (page, name) =>
	page.screenshot({ path: join(CUTOVER_EVIDENCE, name + '.png'), animations: 'disabled' })
const claims = (encoded) => JSON.parse(Buffer.from(encoded.split('.')[1], 'base64url').toString('utf8'))
const legacyTask = (page) => page.locator('.kanban-card[data-task-id="' + card + '"]')
const currentTask = (page) => page.locator('[data-open="' + card + '"]')
const loginForm = (page) => page.locator('input[autocomplete=username], #username').first()
const retryDetails = (page) => page.getByRole('alert').getByRole('button', { name: /^(重试|Retry)$/ })

async function startup(page, ready) {
	const retry = page
		.getByRole('button', { name: /^(重新加载页面|Reload (?:this )?page)$/ })
		.filter({ visible: true })
	await expect(ready.or(retry).first()).toBeVisible()
	if (await retry.isVisible()) {
		console.error('Using one startup reload on the read-only navigation', phase)
		await retry.tap()
	}
	await expect(ready).toBeVisible()
}

async function legacy(userAgent) {
	const context = await browser.newContext({
		locale: 'zh-CN',
		userAgent,
		viewport: { width: 390, height: 844 },
		hasTouch: true,
		isMobile: true,
		serviceWorkers: 'block',
	})
	context.setDefaultTimeout(12_000)
	await context.route('**/*', (route) =>
		new URL(route.request().url()).origin === home ? route.continue() : route.abort(),
	)
	// This scenario forces the HTTP path. A separate scenario verifies live WebSockets.
	await context.routeWebSocket('**/*', (socket) => socket.close())
	const old = await context.newPage()
	await old.goto(home + '/login')
	await startup(old, loginForm(old))
	await loginForm(old).fill('mapper')
	const password = old.locator('input[type=password]').first()
	await password.fill(LAB_LOGIN)
	await old.locator('.login-submit').tap()
	await expect(password).toBeHidden()
	const sid = await old.evaluate(
		() =>
			JSON.parse(atob(localStorage.getItem('token').split('.')[1].replace(/-/g, '+').replace(/_/g, '/'))).sid,
	)
	assert.match(sid, /^[a-f0-9-]{36}$/)
	return { context, old, sid, observed: [] }
}

async function seed(legacyPage) {
	return legacyPage.evaluate(async (title) => {
		const token = localStorage.getItem('token')
		async function call(path, body) {
			const response = await fetch('/api/v2/' + path, {
				method: body ? 'POST' : 'GET',
				headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
				body: body && JSON.stringify(body),
			})
			if (response.status !== (body ? 201 : 200)) throw new Error('Synthetic fixture write failed')
			return response.json()
		}
		const { id } = await call('projects', { title: 'Private mobile cutover fixture' })
		const { views } = await call('projects/' + id)
		const lane = views.find((v) => v.view_kind === 'kanban')
		const task = await call(`projects/${id}/tasks`, {
			title,
			bucket_id: lane.default_bucket_id,
			description: '<p>Authorized session recovered in place</p>',
		})
		return { project: id, card: task.id, board: `/projects/${id}/${lane.id}` }
	}, title)
}

async function enterCandidate(actor, expectedStatus) {
	const next = await actor.context.newPage()
	actor.next = next
	next.on('response', (response) => {
		if (response.url() === renew) actor.observed.push([phase, response.status()])
	})
	const login = next.waitForResponse((response) => response.url() === renew)
	await next.goto(home + board)
	const response = await login
	assert.equal(response.status(), expectedStatus)
	if (expectedStatus === 401) {
		assert.equal((await response.json()).code, 16003)
		await expect(next.locator('.session-rejected')).toBeVisible()
		await gone(actor)
		return
	}
	const { sid, exp, iat } = claims((await response.json()).token)
	assert.equal(sid, actor.sid)
	assert.equal(exp - iat, 16)
	actor.expires = exp * 1000
	await startup(next, currentTask(next))
	await next.evaluate(() => (window.liveCutoverDocument = true))
}

async function gone(actor) {
	await expect(loginForm(actor.next)).toBeVisible()
	await expect(loginForm(actor.old)).toBeVisible()
	await expect(legacyTask(actor.old)).toHaveCount(0)
	await expect(currentTask(actor.next)).toHaveCount(0)
	assert.equal(await actor.old.evaluate(() => localStorage.getItem('token') === null), true)
}

async function revoke(actor) {
	const login = await api.post('login', { data: { username: 'mapper', password: LAB_LOGIN } })
	assert.equal(login.status(), 200)
	const token = (await login.json()).token
	assert.notEqual(claims(token).sid, actor.sid)
	const revoked = await api.delete('user/sessions/' + encodeURIComponent(actor.sid), {
		headers: { Authorization: 'Bearer ' + token },
	})
	assert.equal(revoked.status(), 204)
}

async function holdRejection(actor) {
	const reached = Promise.withResolvers()
	await actor.next.route(
		(url) => url.pathname === '/api/v2/tasks/' + card,
		async (route) => {
			if (route.request().method() !== 'GET' || actor.initialRead) return route.continue()
			actor.initialRead = true
			try {
				const response = await route.fetch({ maxRedirects: 0 })
				assert.equal(response.status(), 401)
				assert.equal((await response.json()).code, 11)
				reached.resolve()
				await release.promise
				await route.fulfill({ response })
			} catch (error) {
				reached.reject(error)
				await route.abort()
			}
		},
	)
	await currentTask(actor.next).tap()
	await reached.promise
}

function recover(actor, status) {
	const next = actor.next
	const retry = retryDetails(next)
	return Promise.all([
		next.waitForResponse((response) => response.url() === renew && response.status() === status),
		retry.tap(),
	]).then(([response]) => response)
}

try {
	for await (const step of lines) {
		phase = step
		if (step === 'open-81') {
			for (const name of ['valid', 'revoked', 'expired'])
				actors[name] = await legacy(name === 'expired' ? 'AsteringCutoverIdleExpiry' : undefined)
			;({ project, card, board } = await seed(actors.valid.old))
			assert.ok(project > 0 && card > 0)
			for (const actor of Object.values(actors)) {
				await actor.old.goto(home + board)
				await startup(actor.old, legacyTask(actor.old))
			}
		} else if (step === 'maintenance-1') {
			const response = await api.get('info')
			assert.equal(response.status(), 503)
			for (const actor of Object.values(actors)) await expect(legacyTask(actor.old)).toBeVisible()
		} else if (step === 'move-3') {
			await enterCandidate(actors.expired, 401)
			await shot(actors.expired.next, 'idle-session-expired-in-first-window')
			await Promise.all([enterCandidate(actors.valid, 200), enterCandidate(actors.revoked, 200)])
			const expires = Math.max(actors.valid.expires, actors.revoked.expires)
			const wait = Math.max(0, expires - Date.now() + 500)
			assert.ok(wait < 17_000)
			await new Promise((resolve) => setTimeout(resolve, wait))
			await Promise.all([holdRejection(actors.valid), holdRejection(actors.revoked)])
			await revoke(actors.revoked)
		} else if (step === 'maintenance-2') {
			const ready = [actors.valid, actors.revoked].map((actor) => actor.next.waitForResponse(renew))
			release.resolve()
			for (const response of await Promise.all(ready)) {
				assert.equal(response.status(), 503)
				assert.equal(response.headers()['retry-after'], '10')
				assert.equal(response.headers()['cache-control'], 'no-store')
			}
			for (const actor of [actors.valid, actors.revoked]) {
				await expect(retryDetails(actor.next)).toBeVisible()
				await expect(loginForm(actor.next)).toHaveCount(0)
				assert.ok(await actor.old.evaluate(() => localStorage.getItem('token') !== null))
			}
			await shot(actors.valid.next, 'renewal-503-keeps-private-session')
		} else {
			assert.equal(step, 'back-81')
			const successful = await recover(actors.valid, 200)
			assert.equal(claims((await successful.json()).token).sid, actors.valid.sid)
			await expect(
				actors.valid.next.getByText('Authorized session recovered in place', { exact: true }),
			).toBeVisible()
			assert.ok(await actors.valid.next.evaluate(() => window.liveCutoverDocument === true))
			const denied = await recover(actors.revoked, 401)
			assert.equal((await denied.json()).code, 16002)
			await gone(actors.revoked)
			await expect(legacyTask(actors.valid.old)).toBeVisible()
			await shot(actors.revoked.next, 'revocation-401-after-return')
			assert.deepEqual(actors.valid.observed, [
				['move-3', 200],
				['maintenance-2', 503],
				['back-81', 200],
			])
			assert.deepEqual(actors.revoked.observed, [
				['move-3', 200],
				['maintenance-2', 503],
				['back-81', 401],
			])
			assert.deepEqual(actors.expired.observed, [['move-3', 401]])
			console.error('PASS expired idle session, unchanged SID after 503 and rejection after real revocation')
		}
		console.log('ok')
		if (step === 'back-81') break
	}
} catch (error) {
	console.error(
		'Failed session phase',
		phase,
		Object.fromEntries(Object.entries(actors).map(([name, actor]) => [name, actor.observed])),
	)
	throw error
} finally {
	release.resolve()
	lines.close()
	await api.dispose()
	await browser.close()
}
