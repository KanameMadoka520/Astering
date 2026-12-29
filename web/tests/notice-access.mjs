import assert from 'node:assert/strict'
import { api, base, call, engine, expect, flow, pathOf, users } from './sharing-flow-lab.mjs'

const eventName = 'project.access.changed'
const notifications = '/notifications'
const zh = engine === 'webkit'
const localized = (english, chinese) => (zh ? chinese : english)
const request = (actor, path, options = {}) =>
	call(actor.client, path, { ...options, headers: actor.headers })

function observeAccess(page) {
	const access = { watched: false, changes: [], reads: 0 }
	page.on('websocket', (socket) => {
		const url = new URL(socket.url())
		if (url.host !== new URL(base).host || url.pathname !== '/api/v2/ws') return
		socket.on('framereceived', ({ payload }) => {
			const event = JSON.parse(payload.toString())
			if (event.action === 'auth.success') access.watched = event.subscribed?.includes(eventName)
			if (event.event === eventName) access.changes.push(event.data)
		})
	})
	page.on('request', (req) => {
		if (pathOf(req) === api + notifications && req.method() === 'GET') access.reads++
	})
	return access
}

await flow('open inbox follows live project access changes', async (context) => {
	const owner = await context(1440, users[0])
	const member = await context(zh ? 390 : 320, users[1], zh ? 'zh-CN' : 'en')
	const outsider = await context(1440, users[2])
	const memberAccess = observeAccess(member.page)
	const outsiderAccess = observeAccess(outsider.page)
	const restrictedTitle = 'Notice from the project losing access'
	const retainedTitle = 'Notice from the project staying visible'
	const create = (path, data) => request(owner, path, { method: 'POST', status: 201, data })
	const fixture = async (title) => {
		const project = await create('/projects', { title: `Fixture for ${title}` })
		const path = `/projects/${project.id}`
		await create(`${path}/users`, { username: users[1].username, permission: 0 })
		const task = await create(`${path}/tasks`, { title })
		await create(`/tasks/${task.id}/comments`, {
			comment: `<p>For <mention-user data-id="${users[1].username}">@${users[1].username}</mention-user></p>`,
		})
		return { path, task }
	}
	const restricted = await fixture(restrictedTitle)
	const retained = await fixture(retainedTitle)
	await Promise.all([member.page.goto('/'), outsider.page.goto('/')])
	await expect.poll(() => memberAccess.watched && outsiderAccess.watched).toBe(true)
	const bell = member.page.locator('.bell')
	const tray = member.page.getByRole('dialog', { name: localized('Notifications', '通知') })
	await expect(bell).toHaveAttribute('aria-label', localized('Notifications, 2 unread', '通知，2 条未读'))
	await bell.click()
	await expect(tray.getByText(restrictedTitle, { exact: true })).toBeVisible()
	await expect(tray.getByText(retainedTitle, { exact: true })).toBeVisible()
	const reads = memberAccess.reads

	await request(owner, `/tasks/${retained.task.id}`, {
		method: 'PATCH',
		data: { description: '<p>Ordinary permitted edit</p>' },
	})
	await request(owner, `${restricted.path}/users/${users[1].username}`, { method: 'DELETE', status: 204 })
	await expect.poll(() => memberAccess.changes).toEqual([{ user_id: users[1].uid }])
	await expect(tray.getByText(restrictedTitle, { exact: true })).toHaveCount(0)
	await expect(tray.getByText(retainedTitle, { exact: true })).toBeVisible()
	await expect(bell).toHaveAttribute('aria-label', localized('Notifications, 1 unread', '通知，1 条未读'))
	assert.equal(memberAccess.reads - reads, 1)
	assert.deepEqual(outsiderAccess.changes, [])
	const remaining = await request(member, notifications)
	assert.equal(remaining.total, 1)
	assert.equal(remaining.items[0].notification.task.id, retained.task.id)
	assert.equal((await request(outsider, notifications)).total, 0)
	await request(member, `/tasks/${restricted.task.id}`, { status: 403 })
	assert.ok(await member.page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1))
	await member.screenshot('live-access-after-revocation')
	console.log(
		'PASS one notification recheck for live access change, other project and account remain isolated',
	)
})
