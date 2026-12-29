/** Lose real board creation receipts and compare the affected IDs with the service. */
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { chromium, expect as baseExpect } from '@playwright/test'

const origin = process.env.LAB_ORIGIN
const output = process.env.BOARD_CREATION_OUTPUT
const width = Number(process.env.BOARD_CREATION_WIDTH)
const baseline = process.env.BOARD_CREATION_BASELINE === '1'
const fallback = process.env.BOARD_CREATION_FALLBACK === '1'
assert.match(origin ?? '', /^http:\/\/127\.0\.0\.1:\d+$/)
assert.ok(output && [390, 1366].includes(width))
const expect = baseExpect.configure({ timeout: 10000 })
const unknownText = /No receipt|未收到保存回执/
const report = { width, baseline, fallback, cases: {} }

async function call(path, { method = 'GET', body, token, status = 200 } = {}) {
	const response = await fetch(origin + '/api/v2' + path, {
		method,
		redirect: 'error',
		headers: {
			'Content-Type': 'application/json',
			...(token ? { Authorization: 'Bearer ' + token } : {}),
		},
		body: body === undefined ? undefined : JSON.stringify(body),
	})
	assert.ok([status].flat().includes(response.status), `${method} ${path} returned ${response.status}`)
	return {
		status: response.status,
		data: response.ok && response.status !== 204 ? await response.json() : null,
	}
}

async function actor(browser) {
	const username = 'board-receipt-' + randomUUID().slice(0, 8)
	const password = randomUUID() + randomUUID()
	await call('/register', {
		method: 'POST',
		body: { username, password, email: username + '@example.test' },
		status: 201,
	})
	const {
		data: { token },
	} = await call('/login', { method: 'POST', body: { username, password } })
	const { data: user } = await call('/user', { token })
	assert.ok(user.id > 0)
	assert.notEqual(user.is_admin, true)
	const actor = await client(browser, user.id)
	const { page, live, foreign } = actor
	await page.goto(origin + '/login')
	await page.locator('input[autocomplete="username"]').fill(username)
	await page.locator('input[autocomplete="current-password"]').fill(password)
	await page.getByRole('button', { name: /^(Sign in|登录)$/ }).click()
	await expect.poll(() => live.ready).toBe(true)
	assert.deepEqual(foreign, [])
	return { ...actor, username, token }
}

async function client(browser, userId) {
	const context = await browser.newContext({
		locale: 'en-US',
		viewport: { width, height: width === 390 ? 844 : 900 },
		hasTouch: width === 390,
		isMobile: width === 390,
		reducedMotion: 'reduce',
		serviceWorkers: 'block',
	})
	const page = await context.newPage()
	const live = { ready: false, access: 0 }
	page.on('websocket', (socket) => {
		socket.on('framereceived', ({ payload }) => {
			const frame = JSON.parse(String(payload))
			if (frame.action === 'auth.success' && frame.subscribed?.includes('project.access.changed'))
				live.ready = true
			if (frame.event === 'project.access.changed' && frame.data.user_id === userId) live.access++
		})
	})
	const foreign = []
	await context.route('**/*', (route) => {
		const target = new URL(route.request().url())
		if (target.origin === origin || ['data:', 'blob:'].includes(target.protocol)) return route.continue()
		foreign.push(target.origin)
		return route.abort('blockedbyclient')
	})
	return { context, page, live, foreign }
}

async function setup(owner, editor, name) {
	const title = `Board receipt witness ${name}`
	const {
		data: { id, views },
	} = await call('/projects', {
		method: 'POST',
		token: owner.token,
		body: { title },
		status: 201,
	})
	const view = views.find((item) => item.view_kind === 'kanban')
	const path = `/projects/${id}`
	const {
		data: {
			items: [lane],
		},
	} = await call(`${path}/views/${view.id}/buckets`, { token: owner.token })
	if (editor.username && editor !== owner)
		await call(path + '/users', {
			method: 'POST',
			token: owner.token,
			body: { username: editor.username, permission: 1 },
			status: 201,
		})
	return { id, title, page: origin + path + '/' + view.id, path, lane: lane.id }
}

function ids(tasks) {
	return tasks.map((task) => task.id).sort((a, b) => a - b)
}

async function stored(owner, fixture) {
	const {
		data: { items },
	} = await call(fixture.path + '/tasks?per_page=50', { token: owner.token })
	return items
}

async function activate(button) {
	return width === 390 ? button.tap() : button.click()
}

async function rejected(owner) {
	const fixture = await setup(owner, owner, 'corrected')
	const { page } = owner
	await page.goto(fixture.page)
	await expect(page.getByRole('heading', { level: 1, name: fixture.title })).toBeVisible()
	const lane = page.locator(`[data-lane="${fixture.lane}"]`)
	await activate(lane.locator(`[data-add="${fixture.lane}"]`))
	const composer = lane.locator('.composer')
	const input = composer.getByRole('textbox')
	const match = (reply) =>
		reply.request().method() === 'POST' && reply.url() === `${origin}/api/v2${fixture.path}/tasks/with-receipt`
	await input.fill('x'.repeat(65537))
	const refusal = page.waitForResponse(match)
	await activate(composer.locator('button.ba-solid'))
	const failed = await refusal
	assert.ok([400, 422].includes(failed.status()))
	await expect(composer.getByRole('alert')).toBeVisible()
	await expect(composer.getByRole('alert')).not.toContainText(unknownText)
	await expect(input).toBeEditable()
	assert.deepEqual(await stored(owner, fixture), [])
	await input.fill('Adjusted gasket witness')
	const accepted = page.waitForResponse(match)
	await input.press('Enter')
	const success = await accepted
	assert.equal(success.status(), 201)
	const key = (response) => response.request().headers()['idempotency-key']
	assert.ok(key(failed) && key(success) && key(failed) !== key(success))
	await expect(input).toHaveValue('')
	const items = await stored(owner, fixture)
	assert.deepEqual(items.map((task) => task.title), ['Adjusted gasket witness'])
	assert.deepEqual(ids(items), [(await success.json()).id])
	report.cases.corrected = { refusal: failed.status(), accepted: success.status(), finalIds: ids(items) }
}

async function exercise(
	owner,
	writer,
	name,
	titles,
	{ sent = true, revoked = false, expired = false, downgraded = false, rolledBack = false } = {},
) {
	const fixture = await setup(owner, writer, name)
	const { page, context } = writer
	const draft = titles.join('\n')
	const multi = titles.length > 1
	const plain = `${origin}/api/v2${fixture.path}/tasks${multi ? '/bulk' : ''}`
	const endpoint = baseline || fallback ? plain : plain + '/with-receipt'
	let unprotected = 0
	const observed = (request) => {
		if (request.method() === 'POST' && request.url() === plain) unprotected++
	}
	page.on('request', observed)
	const proof = (report.cases[name] = {
		project: fixture.id,
		lane: fixture.lane,
		shared: writer.guest ? 'link' : owner !== writer ? 'member' : false,
		attempts: [],
	})
	const retryArrived = Promise.withResolvers()
	const allowRetry = Promise.withResolvers()
	const infoEndpoint = origin + '/api/v2/info'
	let capabilityReads = 0
	const disableReceipts = async (route) => {
		const actual = await route.fetch({ maxRedirects: 0, maxRetries: 0 })
		assert.equal(actual.status(), 200)
		const info = await actual.json()
		assert.equal(info.task_creation_receipts, true)
		assert.equal(info.creation_receipt_paths, true)
		delete info.creation_receipt_paths
		capabilityReads++
		await route.fulfill({ response: actual, json: info })
	}
	const handler = async (route) => {
		const request = route.request()
		if (request.method() !== 'POST') return route.fallback()
		const index = proof.attempts.length
		const attempt = { status: null, ids: [], key: request.headers()['idempotency-key'] ?? null }
		proof.attempts.push(attempt)
		const data = request.postDataJSON()
		assert.deepEqual(
			multi ? data.tasks : [data],
			titles.map((title) => ({ title, bucket_id: fixture.lane })),
		)
		if (!index && !sent) return route.abort('failed')
		if (index) {
			retryArrived.resolve()
			if (revoked) await allowRetry.promise
			if (rolledBack) {
				assert.equal(index, 1)
				assert.equal(attempt.key, proof.attempts[0].key)
				// Both old servers return 404 on this alias in the cross-version
				// contract. Simulate a swap after the fresh /info response.
				attempt.status = 404
				return route.fulfill({ status: 404, json: { message: 'Not Found' } })
			}
		}
		const response = await route.fetch({ maxRedirects: 0, maxRetries: 0 })
		attempt.status = response.status()
		if (attempt.status === 201) {
			const json = await response.json()
			const tasks = multi ? json.tasks : [json]
			assert.deepEqual(
				tasks.map((task) => task.title),
				titles,
			)
			assert.ok(
				tasks.every((task) => task.project_id === fixture.id && Number.isSafeInteger(task.id) && task.id > 0),
			)
			assert.equal(new Set(ids(tasks)).size, titles.length)
			attempt.ids = tasks.map((task) => task.id)
		}
		if (!index) {
			assert.equal(attempt.status, 201)
			return route.abort('failed')
		}
		return route.fulfill({ response })
	}
	await context.route(endpoint, handler)
	try {
		if (expired) await page.clock.install()
		if (writer.guest) {
			const { data: share } = await call(fixture.path + '/shares', {
				method: 'POST',
				token: owner.token,
				body: { name: 'Board witness invitation', permission: 1 },
				status: 201,
			})
			const auth = page.waitForResponse(
				(response) =>
					response.request().method() === 'POST' &&
					new URL(response.url()).pathname === '/api/v2/shares/' + share.hash + '/auth',
			)
			await page.goto(fixture.page + '#share-auth-token=' + share.hash)
			assert.equal((await auth).status(), 200)
		} else {
			writer.live.ready = false
			await page.goto(fixture.page)
			await expect.poll(() => writer.live.ready).toBe(true)
		}
		await expect(page.getByRole('heading', { level: 1, name: fixture.title })).toBeVisible()
		assert.deepEqual(await stored(owner, fixture), [])
		const lane = page.locator(`[data-lane="${fixture.lane}"]`)
		await activate(lane.locator(`[data-add="${fixture.lane}"]`))
		const composer = lane.locator('.composer')
		const input = composer.getByRole('textbox')
		const add = composer.locator('button.ba-solid')
		const retry = composer.getByRole('button', { name: /Retry this draft|重试此草稿/ })
		await input.fill(draft)
		await expect(input).toHaveValue(draft)
		if (multi) await activate(add)
		else await input.press('Enter')
		await expect(composer.getByRole('alert')).toContainText(unknownText)
		await expect(input).toHaveValue(draft)
		proof.draftRetained = true
		assert.equal(proof.attempts.length, 1)
		proof.afterUnknown = ids(await stored(owner, fixture))
		assert.deepEqual(
			proof.afterUnknown,
			[...proof.attempts[0].ids].sort((a, b) => a - b),
		)
		await page.screenshot({ path: join(output, name + '-unknown.png') })
		assert.equal(proof.attempts.length, 1)
		if (!baseline) {
			assert.equal((await input.getAttribute('readonly')) !== null, true)
			await input.press(multi ? 'Control+Enter' : 'Enter')
			await expect(input).toHaveValue(draft)
			assert.equal(proof.attempts.length, 1)
			assert.ok(await composer.evaluate((element) => element.scrollWidth <= element.clientWidth + 1))
		}
		if (fallback || expired || downgraded || rolledBack) {
			if (expired) {
				await expect(retry).toBeVisible()
				await page.clock.fastForward(10 * 60000 + 1000)
				await expect(composer.getByRole('alert')).toContainText(/retry window has ended|安全重试时限已过/)
			} else {
				if (downgraded || rolledBack) {
					if (downgraded) await context.route(infoEndpoint, disableReceipts)
					await activate(retry)
				}
				await expect(composer.getByRole('alert')).toContainText(/cannot safely retry|无法安全重试/)
			}
			assert.equal(capabilityReads, downgraded ? 1 : 0)
			assert.equal(proof.attempts[0].key !== null, !fallback)
			await expect(retry).toHaveCount(0)
			await activate(composer.getByRole('button', { name: /Check the board|核对看板/ }))
			await expect(composer.getByRole('status')).toContainText(/still unconfirmed|原稿仍未确认/)
			await expect(input).toHaveValue(draft)
			assert.equal(proof.attempts.length, rolledBack ? 2 : 1)
			if (rolledBack) {
				assert.equal(proof.attempts[1].status, 404)
				await page.screenshot({ path: join(output, name + '-retained.png') })
			}
			const discard = composer.getByRole('button', { name: /Discard draft|丢弃草稿/ })
			let warning = page.waitForEvent('dialog')
			let action = activate(discard)
			let prompt = await warning
			assert.match(prompt.message(), /may already have been saved|可能已经保存/)
			await prompt.dismiss()
			await action
			await expect(input).toHaveValue(draft)
			warning = page.waitForEvent('dialog')
			action = activate(discard)
			prompt = await warning
			await prompt.accept()
			await action
			await expect(composer).toHaveCount(0)
			assert.equal(proof.attempts.length, rolledBack ? 2 : 1)
			proof.finalIds = ids(await stored(owner, fixture))
			assert.deepEqual(proof.finalIds, proof.afterUnknown)
			proof.checkedAndDiscarded = true
			proof.capabilityReads = capabilityReads
			await page.screenshot({ path: join(output, name + '-final.png') })
			return
		}
		const access = writer.live.access
		if (!baseline && width === 1366) await retry.press('Enter')
		else await activate(baseline ? add : retry)
		if (revoked) {
			await Promise.race([
				retryArrived.promise,
				new Promise((_, reject) => {
					const timer = setTimeout(() => reject(new Error('Retry never reached the local relay')), 10000)
					timer.unref()
				}),
			])
			await call(fixture.path + '/users/' + writer.username, {
				method: 'DELETE',
				token: owner.token,
				status: 204,
			})
			proof.deniedRead = (
				await call(fixture.path + '/tasks', { token: writer.token, status: [403, 404] })
			).status
			allowRetry.resolve()
			await expect.poll(() => proof.attempts[1]?.status).toBe(proof.deniedRead)
			await expect.poll(() => writer.live.access).toBeGreaterThan(access)
			await expect(composer).toHaveCount(0)
			await expect(page.getByText(fixture.title, { exact: true })).toHaveCount(0)
			await expect(page.getByText(titles[0], { exact: true })).toHaveCount(0)
			proof.retracted = true
		} else {
			await expect.poll(() => proof.attempts[1]?.status).toBe(201)
			await expect(input).toHaveValue('')
		}
		assert.equal(proof.attempts.length, 2)
		const [first, second] = proof.attempts
		if (baseline) assert.deepEqual([first.key, second.key], [null, null])
		else {
			assert.match(first.key ?? '', /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i)
			assert.equal(second.key, first.key)
		}
		const final = await stored(owner, fixture)
		proof.finalIds = ids(final)
		assert.equal(final.length, revoked ? titles.length : baseline && sent ? 2 * titles.length : titles.length)
		assert.deepEqual(
			proof.finalIds,
			[...new Set(first.ids.concat(second.ids))].sort((a, b) => a - b),
		)
		if (sent && !revoked && !baseline) assert.deepEqual(second.ids, first.ids)
		if (sent && !revoked && baseline) assert.ok(second.ids.every((id) => !first.ids.includes(id)))
		assert.deepEqual(
			final.map((task) => task.title).sort(),
			(sent && !revoked && baseline ? titles.concat(titles) : [...titles]).sort(),
		)
		await page.screenshot({ path: join(output, name + '-final.png') })
		assert.deepEqual(writer.foreign, [])
		console.log(JSON.stringify({ case: name, ...proof }))
	} finally {
		allowRetry.resolve()
		if (downgraded) await context.unroute(infoEndpoint, disableReceipts)
		await context.unroute(endpoint, handler)
		page.off('request', observed)
		if (!baseline && !fallback) assert.equal(unprotected, 0)
	}
}

const browser = await chromium.launch({ executablePath: process.env.BROWSER_PATH })
try {
	const { data: capabilities } = await call('/info')
	assert.equal(capabilities.creation_receipt_paths === true, !baseline && !fallback)
	if (!baseline && !fallback) assert.equal(capabilities.task_creation_receipts, true)
	const owner = await actor(browser)
	const guest = { ...(await client(browser)), guest: true }
	await exercise(owner, owner, 'single', ['Copper hinge witness'])
	await exercise(owner, guest, 'shared-batch', ['Amber socket witness', 'Plain collar witness'])
	if (!fallback) {
		const writer = await actor(browser)
		await exercise(owner, owner, 'undelivered', ['Tin clasp witness'], { sent: false })
		await exercise(owner, writer, 'revoked', ['Bronze latch witness'], { revoked: true })
		if (!baseline) {
			await rejected(owner)
			await exercise(owner, owner, 'downgraded', ['Iron handle witness'], { downgraded: true })
			await exercise(owner, owner, 'rolled-back', ['Slate tray witness'], { rolledBack: true })
			await exercise(owner, guest, 'guest-roll', ['Door witness', 'Bolt witness'], { rolledBack: true })
			await exercise(owner, owner, 'expired', ['Silver axle witness'], { expired: true })
		}
	}
} finally {
	writeFileSync(join(output, 'summary.json'), JSON.stringify(report, null, 2) + '\n')
	await browser.close()
}
