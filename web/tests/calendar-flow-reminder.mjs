import assert from 'node:assert/strict'

const title = '合成提醒：校准记录'
const local = (timestamp) => new Date(timestamp + 8 * 60 * 60_000).toISOString().slice(0, 16)

export async function createReminder({
	actor,
	go,
	shot,
	newProject,
	grant,
	calendarRoute,
	taskRoute,
	expect,
	legacy,
	step,
}) {
	step('private calendar reminder for an actual upcoming minute')
	const owner = await actor('mapper', 390, 'zh-CN', 'Asia/Shanghai')
	const former = await actor('editor', 390, 'en', 'America/Los_Angeles')
	const [recipient, removed] = await Promise.all([owner.api('/user'), former.api('/user')])
	const project = await newProject(owner, 'Reminder scheduling lab')
	await grant(owner, project.id, 'editor', 0)
	const now = Date.now()
	const trigger = Math.ceil((now + 50_000) / 60_000) * 60_000
	const starts = local(trigger + 10 * 60_000)
	const ends = local(trigger + 25 * 60_000)
	const { page } = owner
	await go(owner, calendarRoute(project.id, starts.slice(0, 10), starts.slice(11)))
	const launcher = legacy ? page.getByRole('navigation', { name: '日历快捷操作', exact: true }) : page
	await launcher.getByRole('button', { name: '新建安排', exact: true }).tap()
	const form = page.getByRole('dialog', { name: owner.words.dialog, exact: true })
	await form.getByPlaceholder(owner.words.title, { exact: true }).fill(title)
	await form.getByLabel(owner.words.start, { exact: true }).fill(starts)
	await form.getByLabel(owner.words.end, { exact: true }).fill(ends)
	await form
		.locator('summary')
		.filter({ hasText: /^\s*提醒(\s*·\s*0)?\s*$/ })
		.tap()
	await form.getByLabel(legacy ? '准确提醒日期和时间' : '准确提醒时间', { exact: true }).fill(local(trigger))
	await shot(page, '390-reminder-calendar-before-submit')
	const path = '/api/v2/projects/' + project.id + '/tasks'
	const [reply] = await Promise.all([
		page.waitForResponse(
			(response) => response.request().method() === 'POST' && new URL(response.url()).pathname === path,
		),
		form.getByRole('button', { name: owner.words.save, exact: true }).tap(),
	])
	assert.equal(reply.status(), 201)
	const { id } = await reply.json()
	const task = await owner.api(taskRoute(id))
	assert.equal(task.reminders.length, 1)
	assert.equal(Date.parse(task.reminders[0].reminder), trigger)
	assert.equal((await former.api(taskRoute(id))).id, id)
	await former.request('/subscriptions/project/' + project.id, {}, 'POST', [200, 201])
	await owner.request('/projects/' + project.id + '/users/editor', undefined, 'DELETE', [200, 204])
	await former.request(taskRoute(id), undefined, 'GET', [403, 404])
	const inbox = await owner.api('/notifications')
	assert.ok(
		!(inbox.items ?? []).some(
			(event) => event.name === 'task.reminder' && event.notification?.task?.id === id,
		),
	)
	assert.deepEqual(owner.writes, [['POST', path]])
	assert.equal(removed.id === recipient.id, false)
	assert.ok(Date.now() < trigger)
	await owner.context.close()
	await former.context.close()
	return { id, recipient: recipient.id, removed: removed.id, trigger }
}

export async function openReminder({ actor, go, shot, taskRoute, expect, legacy, step }) {
	step('delivered local calendar reminder opens the actual task')
	const id = Number(process.env.CALENDAR_REMINDER_TASK)
	assert.ok(Number.isSafeInteger(id) && id > 0)
	const owner = await actor('mapper', 390, 'zh-CN', 'Asia/Shanghai')
	const former = await actor('editor', 390, 'en', 'America/Los_Angeles')
	const reminder = (inbox) =>
		(inbox.items ?? []).filter(
			(event) => event.name === 'task.reminder' && event.notification?.task?.id === id,
		)
	assert.equal(reminder(await owner.api('/notifications')).length, 1)
	assert.equal(reminder(await former.api('/notifications')).length, 0)
	await former.request(taskRoute(id), undefined, 'GET', [403, 404])
	const { page } = owner
	let row
	if (legacy) {
		await go(owner, '/calendar')
		await page.getByRole('button', { name: /^通知/ }).first().tap()
		row = page
			.getByRole('dialog', { name: '通知' })
			.locator('.single-notification')
			.filter({ hasText: title })
	} else {
		await go(owner, '/notifications')
		row = page.locator('article').filter({ hasText: title }).locator('button.detail')
	}
	await expect(row).toHaveCount(1)
	await expect(row).toBeVisible()
	await shot(page, '390-reminder-real-inbox')
	await row.tap()
	await expect(page.getByText(title, { exact: true }).first()).toBeVisible()
	await shot(page, '390-reminder-opened-task')
	assert.equal((await owner.api(taskRoute(id))).title, title)
	assert.equal(reminder(await owner.api('/notifications')).length, 1)
	assert.deepEqual(owner.writes, [])
	await owner.context.close()
	await former.context.close()
	return { delivered: 1, removedRecipient: 0 }
}
