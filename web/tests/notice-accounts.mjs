import assert from 'node:assert/strict'
import { api, call, expect, flow, response, users } from './sharing-flow-lab.mjs'

const btn = (loc, name) => loc.getByRole('button', { name, exact: true })
const account = (actor, path, options = {}) =>
	call(actor.client, path, { ...options, headers: actor.headers })
const create = (actor, path, data) => account(actor, path, { method: 'POST', status: 201, data })
const former = 'Only the first account can see this notification'
const next = 'Only the second account can see this notification'

await flow('notification state stays scoped during real account switch', async (context) => {
	const first = await context(390, users[0])
	const second = await context(390, users[1])
	const collaborator = await context(1440, users[2])
	for (const [recipient, title] of [
		[first, former],
		[second, next],
	]) {
		const project = await create(recipient, '/projects', { title: 'Private notification project' })
		const projectPath = '/projects/' + project.id
		await create(recipient, `/subscriptions/project/${project.id}`)
		await create(recipient, projectPath + '/users', { username: users[2].username, permission: 1 })
		await create(collaborator, projectPath + '/tasks', { title })
		await expect.poll(async () => (await account(recipient, '/notifications')).total).toBe(1)
	}
	const active = first.page
	const background = await first.client.newPage()
	let arrived = false
	let release
	let complete
	const hold = new Promise((resolve) => (release = resolve))
	const held = new Promise((resolve) => (complete = resolve))
	await background.route(
		(url) => url.pathname === api + '/notifications',
		async (route) => {
			const reply = await route.fetch()
			assert.equal(reply.status(), 200)
			assert.ok((await reply.text()).includes(former))
			arrived = true
			await hold
			try {
				await route.fulfill({ response: reply })
			} catch {
				// The prior session may abort its browser request while we hold its response.
			} finally {
				complete()
			}
		},
		{ times: 1 },
	)
	await Promise.all([background.goto('/notifications'), active.goto('/notifications')])
	await expect(active.getByText(former, { exact: true })).toBeVisible()
	for (const tab of [active, background]) await tab.evaluate(() => (globalThis.originalNoticeDocument = true))
	try {
		await expect.poll(() => arrived).toBe(true)
		await active.locator('.identity').click()
		await btn(active, 'Remember and switch').click()
		await expect(background.locator('#password')).toBeVisible()
		await active.locator('input[autocomplete=username]').fill(users[1].username)
		await active.locator('#password').fill(users[1].password)
		const login = response(active, 'POST', api + '/login')
		await btn(active, 'Sign in').click()
		assert.equal((await login).status(), 200)
		await expect(active.locator('.bell')).toHaveAttribute('aria-label', 'Notifications, 1 unread')
	} finally {
		release()
	}
	await held
	await expect(background.locator('#password')).toBeVisible()
	await active.locator('.bell').click()
	const tray = active.getByRole('dialog', { name: 'Notifications' })
	await expect(tray.getByText(next, { exact: true })).toBeVisible()
	await expect(tray.locator('article')).toHaveCount(1)
	for (const tab of [active, background]) {
		await expect(tab.getByText(former, { exact: true })).toHaveCount(0)
		assert.ok(await tab.evaluate(() => globalThis.originalNoticeDocument))
	}
	await first.screenshot('inbox-after-account-switch-390')
	console.log(
		'PASS safe account switch discarded cached and in-flight notifications without reloading either tab',
	)
})
