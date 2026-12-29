import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { api, base, call, expect, flow, protect, response, users } from './sharing-flow-lab.mjs'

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
	const recipient = await context(320, users[1])
	const outsider = await context(390, users[2])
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
	const socket = socketEvents(recipient.page)
	const stranger = socketEvents(outsider.page)
	await Promise.all([recipient.page.goto('/'), outsider.page.goto('/'), author.page.goto(taskPath)])
	await expect(recipient.page.locator('.bell')).toHaveAttribute('aria-label', 'Notifications')
	await expect.poll(() => socket.auth && socket.subscribed).toBe(true)
	await expect.poll(() => stranger.auth && stranger.subscribed).toBe(true)
	const discussion = author.page.getByRole('region', { name: 'Discussion' })
	const insert = async (probe = false) => {
		await btn(discussion, 'Write a comment').click()
		const editor = discussion.getByRole('textbox', { name: 'Comment text' })
		await editor.fill(text + ' ')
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
	await expect(recipient.page.locator('.bell')).toHaveAttribute('aria-label', 'Notifications, 1 unread')
	let received = await snapshot()
	assert.equal(received.user_id, users[1].uid)
	assert.equal(received.counts.unread_notifications, 1)
	assert.equal(received.notifications[0].id, firstEvent.id)
	const written = await insert()
	assert.notEqual(first.id, written.id)
	await expect.poll(() => socket.notifications.length).toBe(2)
	assert.notEqual(firstEvent.id, socket.notifications[1].id)
	await expect(recipient.page.locator('.bell')).toHaveAttribute('aria-label', 'Notifications, 2 unread')
	assert.ok(stranger.notifications.every((entry) => entry.task !== task.id))
	assert.equal((await account(outsider, feed)).total, 0)
	await account(outsider, taskPath, { status: 403 })
	await recipient.page.locator('.bell').click()
	const tray = recipient.page.getByRole('dialog', { name: 'Notifications' })
	const rows = tray.locator('article')
	await expect(rows).toHaveCount(2)
	await expect(rows.getByText(title, { exact: true })).toHaveCount(2)
	await recipient.screenshot('live-mentions-320')
	assert.ok(await recipient.page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1))
	const latest = socket.notifications[1]
	const marking = response(recipient.page, 'PUT', api + feed + '/' + latest.id)
	await rows.first().locator('.detail').click()
	assert.equal((await marking).status(), 200)
	await expect(recipient.page.getByRole('dialog').getByText(text, { exact: false }).first()).toBeVisible()
	received = await snapshot()
	assert.equal(received.counts.unread_notifications, 1)
	assert.deepEqual(
		received.notifications.map((row) => row.id),
		[firstEvent.id],
	)
	await account(author, projectPath + '/users/' + users[1].username, { method: 'DELETE', status: 204 })
	assert.equal((await snapshot()).counts.unread_notifications, 0)
	assert.equal((await account(recipient, feed)).total, 0)
	await account(recipient, taskPath, { status: 403 })
	console.log('PASS real comments, WebSocket events and access-limited mobile snapshots')
})
