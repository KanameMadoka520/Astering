import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { api, base, call, engine, expect, flow, protect, response, users } from './sharing-flow-lab.mjs'

const btn = (loc, name) => loc.getByRole('button', { name, exact: true })
const account = (actor, path, options = {}) =>
	call(actor.client, path, { ...options, headers: actor.headers })
const create = (actor, path, data) => account(actor, path, { method: 'POST', status: 201, data })
const title = 'Read a live mention from another account'
const text = 'Please review this isolated task'
const feed = '/notifications'
const devicePath = '/client/notifications/snapshot'

function socketEvents(page) {
	const events = { auth: false, subscribed: false, notifications: [] }
	page.on('websocket', (socket) => {
		const url = new URL(socket.url())
		if (url.pathname !== '/api/v2/ws' || url.host !== new URL(base).host) return
		socket.on('framesent', ({ payload }) => {
			const message = JSON.parse(payload.toString())
			if (message.action === 'subscribe' && message.event === 'notification.created') events.subscribed = true
		})
		socket.on('framereceived', ({ payload }) => {
			const message = JSON.parse(payload.toString())
			if (message.action === 'auth.success') {
				events.auth = message.success
				if (message.subscribed?.includes('notification.created')) events.subscribed = true
			}
			if (message.event === 'notification.created') {
				const { id, created, name, notification } = message.data
				events.notifications.push({ id, created, name, task: notification?.task?.id })
			}
		})
	})
	return events
}

await flow('real browser comment, live mention and mobile notification snapshot', async (context) => {
	const author = await context(1440, users[0])
	const zh = engine === 'webkit'
	const recipient = await context(zh ? 390 : 320, users[1], zh ? 'zh-CN' : 'en')
	const outsider = await context(390, users[2])
	const notifications = zh ? '通知' : 'Notifications'
	const unreadLabel = (count) => (zh ? `通知，${count} 条未读` : `Notifications, ${count} unread`)
	const project = await create(author, '/projects', { title: 'Private discussion fixture' })
	const projectPath = '/projects/' + project.id
	const task = await create(author, projectPath + '/tasks', { title })
	const taskPath = '/tasks/' + task.id
	await create(author, projectPath + '/users', { username: users[1].username, permission: 0 })
	const device = await create(recipient, '/user/client/notifications/token', {
		installation_id: randomUUID(),
		device_name: 'Synthetic mobile notice reader',
	})
	assert.equal(device.scope, 'client:notifications_snapshot')
	const deviceHeaders = { Authorization: 'Bearer ' + protect(device.token) }
	const snapshot = () => call(recipient.client, devicePath, { headers: deviceHeaders })
	assert.equal((await snapshot()).counts.unread_notifications, 0)
	await call(recipient.client, feed, { headers: deviceHeaders, status: 401 })
	// This case independently exercises reopening when the permission-change
	// signal is lost. Preserve the real notification subscription and frames.
	await recipient.page.routeWebSocket('**/api/v2/ws', (browser) => {
		const actual = browser.connectToServer()
		actual.onMessage((payload) => {
			if (JSON.parse(payload.toString()).event !== 'project.access.changed') browser.send(payload)
		})
	})
	const socket = socketEvents(recipient.page)
	const stranger = socketEvents(outsider.page)
	await Promise.all([recipient.page.goto('/'), outsider.page.goto('/'), author.page.goto(taskPath)])
	await expect(recipient.page.locator('.bell')).toHaveAttribute('aria-label', notifications)
	await expect.poll(() => socket.auth && socket.subscribed).toBe(true)
	await expect.poll(() => stranger.auth && stranger.subscribed).toBe(true)
	const discussion = author.page.getByRole('region', { name: 'Discussion' })
	const insert = async (probe = false) => {
		await btn(discussion, 'Write a comment').click()
		const editor = discussion.getByRole('textbox', { name: 'Comment text' })
		await editor.fill((probe ? 'Earlier: ' : 'Latest: ') + text + ' ')
		await discussion.getByRole('button', { name: /Mention$/ }).click()
		const find = discussion.getByRole('searchbox', { name: 'Find a member to mention' })
		if (probe) {
			await find.fill(users[2].username)
			await expect(discussion.getByText('No matching members')).toBeVisible()
		}
		await find.fill(users[1].username)
		await discussion.getByRole('button', { name: new RegExp('@' + users[1].username) }).click()
		const saved = response(author.page, 'POST', api + taskPath + '/comments')
		await btn(discussion, 'Post comment').click()
		const result = await saved
		assert.equal(result.status(), 201)
		assert.match(result.request().postDataJSON().comment, /mention-user/)
		return result.json()
	}
	const first = await insert(true)
	await expect.poll(() => socket.notifications.length).toBe(1)
	const firstEvent = socket.notifications[0]
	assert.equal(firstEvent.task, task.id)
	assert.equal(firstEvent.name, 'task.comment')
	assert.ok(new Date(firstEvent.created).getUTCFullYear() >= 2020)
	await expect(recipient.page.locator('.bell')).toHaveAttribute('aria-label', unreadLabel(1))
	let received = await snapshot()
	assert.equal(received.user_id, users[1].uid)
	assert.equal(received.counts.unread_notifications, 1)
	assert.equal(received.notifications[0].id, firstEvent.id)
	const written = await insert()
	assert.notEqual(first.id, written.id)
	await expect.poll(() => socket.notifications.length).toBe(2)
	assert.notEqual(firstEvent.id, socket.notifications[1].id)
	await expect(recipient.page.locator('.bell')).toHaveAttribute('aria-label', unreadLabel(2))
	assert.ok(stranger.notifications.every((entry) => entry.task !== task.id))
	assert.equal((await account(outsider, feed)).total, 0)
	await account(outsider, taskPath, { status: 403 })
	await recipient.page.locator('.bell').click()
	const tray = recipient.page.getByRole('dialog', { name: notifications })
	const rows = tray.locator('article')
	await expect(rows).toHaveCount(2)
	await expect(rows.getByText(title, { exact: true })).toHaveCount(2)
	await recipient.screenshot('live-mentions')
	assert.ok(await recipient.page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1))
	const latest = socket.notifications[1]
	const marking = response(recipient.page, 'PUT', api + feed + '/' + latest.id)
	await rows.first().locator('.detail').click()
	assert.equal((await marking).status(), 200)
	const detail = recipient.page.getByRole('dialog').getByRole('region', { name: zh ? '讨论' : 'Discussion' })
	await expect(detail.getByText('Latest: ' + text, { exact: false }).first()).toBeVisible()
	const commentLink = new URL(recipient.page.url()).hash
	const focusedComment = detail
		.locator(`article[data-comment="${written.id}"]:focus`)
		.or(
			detail
				.getByRole('complementary', { name: zh ? '原评论' : 'Original comment', exact: true })
				.and(detail.locator(':focus')),
		)
	await expect(focusedComment).toBeInViewport()
	await expect(recipient.page.locator('.bell')).toHaveAttribute('aria-label', unreadLabel(1))
	received = await snapshot()
	assert.equal(received.counts.unread_notifications, 1)
	assert.deepEqual(
		received.notifications.map((row) => row.id),
		[firstEvent.id],
	)
	await recipient.page.goBack()
	await expect(detail).toHaveCount(0)
	await account(author, projectPath + '/users/' + users[1].username, { method: 'DELETE', status: 204 })
	assert.equal((await snapshot()).counts.unread_notifications, 0)
	assert.equal((await account(recipient, feed)).total, 0)
	await account(recipient, taskPath, { status: 403 })

	// Hold the real inbox response at the point where a revoked title used to
	// appear from the fresh HTTP cache from the previous tray opening.
	let release
	const held = new Promise((resolve) => (release = resolve))
	let refreshes = 0
	await recipient.page.route('**/api/v2/notifications?*', async (route) => {
		refreshes++
		const refreshed = await route.fetch({ maxRedirects: 0 })
		assert.equal(refreshed.status(), 200)
		assert.equal((await refreshed.json()).total, 0)
		await held
		await route.fulfill({ response: refreshed })
	})
	try {
		await recipient.page.locator('.bell').click()
		await expect(tray).toBeVisible()
		await expect(tray.getByText(title, { exact: true })).toHaveCount(0, { timeout: 3500 })
		await expect(tray.getByRole('status')).toHaveText(zh ? '正在读取通知…' : 'Reading notifications…')
	} finally {
		release()
	}
	await expect(
		tray.getByRole('heading', { name: zh ? '暂时没有通知' : 'No notifications yet' }),
	).toBeVisible()
	await expect(recipient.page.locator('.bell')).toHaveAttribute('aria-label', notifications)
	assert.equal(refreshes, 1)
	assert.equal(commentLink, `#comment-${written.id}`)
	console.log(
		'PASS real comments, exact comment link, WebSocket events, revoked cached tray and mobile snapshots',
	)
})
