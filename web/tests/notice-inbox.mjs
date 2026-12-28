import assert from 'node:assert/strict'
import { api, call, expect, flow, pathOf, protect, response, users } from './sharing-flow-lab.mjs'

const btn = (loc, name) => loc.getByRole('button', { name, exact: true })
const feed = '/notifications'
const inboxPath = api + feed
const account = (actor, path, options = {}) =>
	call(actor.client, path, { ...options, headers: actor.headers })
const create = (actor, path, data = undefined) => account(actor, path, { method: 'POST', status: 201, data })

await flow('inbox pagination, polling fallback, persisted reads and clear isolation', async (context) => {
	const owner = await context(1440, users[0])
	const reader = await context(320, users[1])
	const other = await context(390, users[2])
	const project = await create(owner, '/projects', { title: 'Private inbox project' })
	const path = '/projects/' + project.id
	for (const user of users.slice(1))
		await create(owner, path + '/users', { username: user.username, permission: 0 })
	for (const actor of [reader, other]) await create(actor, '/subscriptions/project/' + project.id)
	const tasks = []
	for (let index = 1; index <= 21; index++) {
		const title = `Inbox fixture ${String(index).padStart(2, '0')}`
		tasks.push(await create(owner, path + '/tasks', { title }))
	}
	const record = async () => account(reader, feed)
	await expect.poll(async () => (await record()).total).toBe(21)
	assert.equal((await account(other, feed)).total, 21)
	const page = reader.page
	const timeline = []
	await page.routeWebSocket('**/api/v2/ws', (browser) => {
		const actual = browser.connectToServer()
		actual.onMessage((data) => {
			const parsed = JSON.parse(data.toString())
			if (parsed.action !== 'auth.success') return browser.send(data)
			setTimeout(() => {
				timeline.push('socket-auth')
				browser.send(data)
			}, 300)
		})
	})
	page.on('request', (request) => {
		if (request.method() === 'GET' && pathOf(request) === inboxPath)
			timeline.push(new URL(request.url()).searchParams.get('page'))
	})
	await page.goto('/')
	await expect(page.locator('.bell')).toHaveAttribute('aria-label', 'Notifications, 21 unread')
	await page.waitForTimeout(1100)
	assert.deepEqual(timeline, ['socket-auth', '1'])
	await page.locator('.bell').click()
	const tray = page.getByRole('dialog', { name: 'Notifications' })
	await expect(tray.locator('article')).toHaveCount(20)
	await btn(tray, 'Open notification center').click()
	const inbox = page.getByRole('region', { name: 'Inbox' })
	const rows = inbox.locator('article')
	await expect(rows).toHaveCount(20)
	await btn(inbox, 'Next page').click()
	await expect(rows).toHaveCount(1)
	await expect(inbox.locator('footer')).toContainText('2 / 2')
	const older = tasks[0].title
	await expect(rows.getByText(older, { exact: true })).toBeVisible()
	assert.ok(timeline.includes('2'))
	await page.evaluate(() => {
		globalThis.noticeHidden = true
		Object.defineProperty(document, 'hidden', { configurable: true, get: () => globalThis.noticeHidden })
		Object.defineProperty(document, 'visibilityState', {
			configurable: true,
			get: () => (globalThis.noticeHidden ? 'hidden' : 'visible'),
		})
		document.dispatchEvent(new Event('visibilitychange'))
	})
	await page.evaluate(() => {
		globalThis.noticeHidden = false
		document.dispatchEvent(new Event('visibilitychange'))
	})
	await expect(inbox.locator('footer')).toContainText('2 / 2')
	await expect(rows.getByText(older, { exact: true })).toBeVisible()
	await btn(inbox, 'Previous page').click()
	const id = (await record()).items[0].id
	await page.route(
		inboxPath + '/' + id,
		(route) =>
			route.request().method() === 'PUT' ? route.fulfill({ status: 503, json: {} }) : route.fallback(),
		{ times: 1 },
	)
	await rows.first().locator('.mark').click()
	await expect(inbox.getByRole('alert')).toContainText('Update unconfirmed')
	await expect(rows.first()).toHaveClass(/\bunread\b/)
	const initialRead = (await record()).items[0].read_at
	assert.ok(!initialRead || initialRead.startsWith('0001'))
	const read = response(page, 'PUT', inboxPath + '/' + id)
	await rows.first().locator('.mark').click()
	assert.equal((await read).status(), 200)
	await expect(rows.first()).not.toHaveClass(/\bunread\b/)
	await page.reload()
	await expect(rows.first()).not.toHaveClass(/\bunread\b/)
	const storedRead = (await record()).items[0].read_at
	assert.ok(storedRead && !storedRead.startsWith('0001'))
	await account(other, feed + '/' + id, { method: 'PUT', status: 403, data: { read: true } })
	const all = response(page, 'POST', inboxPath)
	await btn(inbox, 'Mark all read').click()
	assert.equal((await all).status(), 200)
	await expect(inbox.locator('article.unread')).toHaveCount(0)
	await page.reload()
	await expect(btn(inbox, 'Mark all read')).toBeDisabled()
	await expect.poll(async () => (await account(other, feed)).items.filter((row) => row.read).length).toBe(0)
	await btn(inbox, 'Clear notifications').click()
	const confirm = page.getByRole('dialog', { name: 'Clear notifications' })
	await expect(confirm).toContainText('all pages of this account')
	await btn(confirm, 'Cancel').click()
	assert.equal((await record()).total, 21)
	await btn(inbox, 'Clear notifications').click()
	await page.route(
		(url) => url.pathname === inboxPath,
		(route) =>
			route.request().method() === 'DELETE' ? route.fulfill({ status: 503, json: {} }) : route.fallback(),
		{ times: 1 },
	)
	await btn(confirm, 'Delete all notifications').click()
	await expect(inbox.getByRole('alert')).toContainText('Update unconfirmed')
	assert.equal((await record()).total, 21)
	await btn(inbox, 'Clear notifications').click()
	const deleted = response(page, 'DELETE', inboxPath)
	await btn(confirm, 'Delete all notifications').click()
	assert.equal((await deleted).status(), 204)
	await expect(inbox.getByText('No notifications yet')).toBeVisible()
	await page.reload()
	await expect(inbox.getByText('No notifications yet')).toBeVisible()
	assert.equal((await record()).total, 0)
	assert.equal((await account(other, feed)).total, 21)
	assert.ok((await account(reader, path)).subscription)
	assert.equal((await account(owner, path + '/tasks')).total, 21)
	await reader.screenshot('cleared-inbox-320')

	const online = other.page
	await online.clock.install()
	let reads = 0
	await online.routeWebSocket('**/api/v2/ws', (socket) => socket.close())
	online.on('request', (request) => {
		if (request.method() === 'GET' && pathOf(request) === inboxPath) reads++
	})
	await online.goto('/')
	await expect(online.locator('.bell')).toBeVisible()
	await online.clock.runFor(3000)
	await expect.poll(() => reads).toBe(1)
	await expect(online.locator('.bell')).toHaveAttribute('aria-label', 'Notifications, 21 unread')
	await online.clock.runFor(65_000)
	await expect.poll(() => reads).toBe(2)
	await expect(online.locator('.bell')).toHaveAttribute('aria-label', 'Notifications, 21 unread')
	console.log('PASS real read receipts and clear, current page survives visibility changes, polling fallback')

	const share = await create(owner, path + '/shares', { name: 'Temporary read-only visit', permission: 0 })
	const hash = protect(share.hash)
	const guest = await context(390)
	const visitor = guest.page
	let visitorReads = 0
	visitor.on('request', (request) => {
		if (pathOf(request) === inboxPath) visitorReads++
	})
	const enter = response(visitor, 'POST', api + '/shares/' + hash + '/auth')
	await visitor.goto('/#share-auth-token=' + hash)
	const authorized = await enter
	assert.equal(authorized.status(), 200)
	const guestHeaders = { Authorization: 'Bearer ' + protect((await authorized.json()).token) }
	await expect(visitor.getByText(project.title, { exact: true }).first()).toBeVisible()
	await expect(visitor.locator('.bell')).toHaveCount(0)
	assert.equal(visitorReads, 0)
	await call(guest.client, feed, { headers: guestHeaders, status: 403 })
	await call(guest.client, '/client/notifications/snapshot', { headers: guestHeaders, status: 403 })
	console.log('PASS read-only visitor has no account notification UI or API access')
})
