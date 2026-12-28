import assert from 'node:assert/strict'
import { api, call, expect, flow, response, users } from './sharing-flow-lab.mjs'

const button = (page, name) => page.getByRole('button', { name, exact: true })
const privateProject = 'Owner-only sharing panel'

await flow('same-device account switch while sharing reads are in flight', async (context) => {
	const owner = await context(390, users[0])
	const observer = await context(390, users[1])
	const make = (actor, path, data) =>
		call(actor.client, path, { method: 'POST', status: 201, headers: actor.headers, data })
	const owned = await make(owner, '/projects', { title: privateProject })
	const separate = await make(observer, '/projects', { title: 'Second person private project' })
	const project = `/projects/${owned.id}`
	await make(owner, project + '/users', { username: users[2].username, permission: 0 })
	const sharing = project + '/settings/share'
	const active = owner.page
	const waiting = await owner.client.newPage()
	let arrived = false
	let allowResponse
	let signalCompletion
	const allow = new Promise((resolve) => (allowResponse = resolve))
	const completed = new Promise((resolve) => (signalCompletion = resolve))
	await waiting.route(
		(url) => url.pathname === api + project + '/users',
		async (route) => {
			const held = await route.fetch()
			assert.equal(held.status(), 200)
			arrived = true
			await allow
			try {
				await route.fulfill({ response: held })
			} catch {
				// The old session can cancel its route before Playwright releases the original response.
			} finally {
				signalCompletion()
			}
		},
		{ times: 1 },
	)
	await waiting.goto(sharing)
	await active.goto(sharing)
	await expect(active.getByRole('heading', { name: 'Project sharing' })).toBeVisible()
	await expect(active.locator('.access .sharing-record').filter({ hasText: users[2].username })).toBeVisible()
	await active.evaluate(() => (globalThis.initialDocument = true))
	await waiting.evaluate(() => (globalThis.initialDocument = true))
	try {
		await expect.poll(() => arrived).toBe(true)
		await active.locator('.identity').click()
		await button(active, 'Remember and switch').click()
		await expect(active.locator('#password')).toBeVisible()
		await expect(waiting.locator('#password')).toBeVisible()
		assert.ok(await active.evaluate(() => globalThis.initialDocument))
		assert.ok(await waiting.evaluate(() => globalThis.initialDocument))
		assert.ok(
			(await owner.client.cookies()).some(
				(cookie) => cookie.name === '__Host-aster_device_accounts' && cookie.httpOnly && cookie.secure,
			),
		)
		const signin = response(active, 'POST', api + '/login')
		await active.locator('input[autocomplete=username]').fill(users[1].username)
		await active.locator('#password').fill(users[1].password)
		await button(active, 'Sign in').click()
		assert.equal((await signin).status(), 200)
		await expect(active.locator('.identity')).toBeVisible()
		await expect(waiting.locator('#password')).toBeVisible()
	} finally {
		allowResponse()
	}
	await completed
	for (const tab of [active, waiting]) {
		assert.ok(await tab.evaluate(() => globalThis.initialDocument))
		await expect(tab.getByText(privateProject, { exact: true })).toHaveCount(0)
		await expect(tab.getByText(users[2].username, { exact: true })).toHaveCount(0)
		await expect(tab.locator('.access .sharing-record')).toHaveCount(0)
	}
	await active.goto(`/projects/${separate.id}`)
	await expect(active.getByText(separate.title, { exact: true }).first()).toBeVisible()
	await waiting.goto(sharing)
	await expect(waiting.locator('main')).toBeVisible()
	await call(observer.client, project + '/users', { status: 403, headers: observer.headers })
	await expect(waiting.getByText(privateProject, { exact: true })).toHaveCount(0)
	await expect(waiting.locator('.access .sharing-record')).toHaveCount(0)
	console.log('PASS second account signs in and former background tab remains sealed without a reload')
	await active.locator('.identity').click()
	await button(active, 'Remember and switch').click()
	await expect(active.locator('#password')).toBeVisible()
	const restore = response(active, 'POST', api + '/user/account-sessions/switch')
	await active.locator('.remember').getByRole('button', { name: users[0].username, exact: true }).click()
	assert.equal((await restore).status(), 200)
	await expect(active.locator('.identity')).toBeVisible()
	await active.goto(sharing)
	await expect(active.getByRole('heading', { name: 'Project sharing' })).toBeVisible()
	await expect(active.locator('.access .sharing-record').filter({ hasText: users[2].username })).toBeVisible()
	assert.ok(await active.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1))
	await owner.screenshot('owner-sharing-return-390')
	console.log(
		'PASS two real accounts and tabs, delayed old sharing response discarded, account switch preserves same documents',
	)
})
