import assert from 'node:assert/strict'
import { api, call, expect, flow, pathOf, users } from './sharing-flow-lab.mjs'

const account = (actor, path, options = {}) =>
	call(actor.client, path, { ...options, headers: actor.headers })
const create = (actor, path, data) => account(actor, path, { method: 'POST', status: 201, data })

await flow('real notification replay and distinct notifications for identical content', async (context) => {
	const owner = await context(1440, users[0])
	const recipient = await context(390, users[1])
	const project = await create(owner, '/projects', { title: 'Review replayed events' })
	const projectPath = '/projects/' + project.id
	await create(owner, projectPath + '/users', { username: users[1].username, permission: 0 })
	await create(recipient, '/subscriptions/project/' + project.id)
	const browser = recipient.page
	let reads = 0
	let replay
	let subscribed = false
	const ids = []
	await browser.routeWebSocket('**/api/v2/ws', (client) => {
		const actual = client.connectToServer()
		client.onMessage((frame) => {
			const event = JSON.parse(frame.toString())
			if (event.action === 'subscribe' && event.event === 'notification.created') subscribed = true
			actual.send(frame)
		})
		actual.onMessage((frame) => {
			const event = JSON.parse(frame.toString())
			if (event.action === 'auth.success' && event.subscribed?.includes('notification.created')) subscribed = true
			if (event.event === 'notification.created') {
				ids.push(event.data.id)
				replay ??= () => client.send(frame)
			}
			client.send(frame)
		})
	})
	browser.on('request', (request) => {
		if (request.method() === 'GET' && pathOf(request) === api + '/notifications') reads++
	})
	await browser.goto('/')
	await expect.poll(() => subscribed && reads === 1).toBe(true)
	const bell = browser.locator('.bell')
	const title = 'Distinct tasks can have the same title'
	await create(owner, projectPath + '/tasks', { title })
	await expect.poll(() => ids.length).toBe(1)
	await expect(bell).toHaveAttribute('aria-label', 'Notifications, 1 unread')
	const firstRead = reads
	for (let index = 0; index < 24; index++) replay()
	// Repeat after a real read and wait out the frontend's event coalescing window.
	await browser.waitForTimeout(1700)
	assert.equal(reads, firstRead, 'Replaying a committed notification should not trigger another read')
	await create(owner, projectPath + '/tasks', { title })
	await expect(bell).toHaveAttribute('aria-label', 'Notifications, 2 unread')
	assert.equal(new Set(ids).size, 2)
	await bell.click()
	const rows = browser.getByRole('dialog', { name: 'Notifications' }).locator('article')
	await expect(rows.getByText(title, { exact: true })).toHaveCount(2)
	assert.equal((await account(recipient, '/notifications')).total, 2)
	await recipient.screenshot('distinct-notice-events-390')
	console.log(
		'PASS duplicate packets for one stored ID suppressed, two identical titles with different IDs remain',
	)
})
