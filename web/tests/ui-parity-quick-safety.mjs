import { base, api, account, browser, project, errors, folder, engine } from './ui-parity-context.mjs'
import { expect } from '@playwright/test'
import assert from 'node:assert/strict'
import { join } from 'node:path'

const source = '/projects/' + project
const review = (p) => p.locator('dialog.drive-ui[open]')
const button = (p, name) => p.getByRole('button', { name, exact: true })
const create = (p, zh) => review(p).getByRole('button', { name: zh ? /^确认添加/ : /^Create ·/ })
const listURL = (project) =>
	base + '/projects/' + project.id + '/' + project.views.find(({ view_kind }) => view_kind === 'list').id
let activePage

async function request(actor, path, body, method = body ? 'POST' : 'GET', status) {
	const response = await actor.ctx.request.fetch(api + path, {
		headers: {
			...actor.headers,
			...(method === 'PATCH' ? { 'Content-Type': 'application/merge-patch+json' } : {}),
		},
		method,
		data: body,
	})
	if (status) assert.equal(response.status(), status, method + ' ' + path)
	else assert.ok(response.ok(), method + ' ' + path + ' ' + response.status())
	return response.status() === 204 ? undefined : response.json()
}

function watch(p) {
	const writes = []
	p.on('request', (request) => {
		const path = new URL(request.url()).pathname.slice('/api/v2'.length)
		if (
			/^\/(?:projects\/\d+\/tasks(?:\/bulk)?|tasks\/\d+(?:\/assignees)?)$/.test(path) &&
			['POST', 'PATCH'].includes(request.method())
		) {
			writes.push({ path, data: request.postDataJSON() })
		}
	})
	return writes
}

async function reminders(actor, projectData) {
	const { p } = actor
	activePage = p
	await request(
		actor,
		'/user/settings/general',
		{
			timezone: 'America/New_York',
			frontend_settings: {
				quick_add_magic_mode: 'vikunja',
				default_due_time: '09:45',
				quick_add_default_reminders: [{ relative_period: -7200, relative_to: 'due_date' }],
			},
		},
		'PATCH',
	)
	const href = listURL(projectData)
	const writes = watch(p)
	await p.goto(href)
	await button(p, 'New task').first().click()
	const entry = p
		.getByRole('dialog', { name: 'New task', exact: true })
		.getByLabel('Task title', { exact: false })
	const dated = 'Review frame',
		undated = 'Record measurement'
	await entry.fill(dated + ' 2031-02-20\n' + undated)
	await entry.press('Enter')
	const form = review(p)
	await expect(form.getByText('2031-02-20 09:45 · America/New_York')).toBeVisible()
	await expect(form.getByText('-120 min')).toBeVisible()
	assert.equal(writes.length, 0)
	await create(p, false).click()
	await expect(form).toHaveCount(0)
	const tasks = (await request(actor, source + '/tasks?per_page=50')).items
	const saved = tasks.find(({ title }) => title === dated)
	const plain = tasks.find(({ title }) => title === undated)
	assert.ok(saved?.id && plain?.id)
	assert.deepEqual(
		writes.map(({ path }) => path),
		[source + '/tasks/bulk'],
	)
	assert.equal(writes[0].data.tasks[1].reminders, undefined)
	const timed = await request(actor, '/tasks/' + saved.id)
	assert.equal(new Date(timed.due_date).toISOString(), '2031-02-20T14:45:00.000Z')
	assert.deepEqual(
		timed.reminders.map(({ relative_period, relative_to }) => ({ relative_period, relative_to })),
		[{ relative_period: -7200, relative_to: 'due_date' }],
	)
	const noDeadline = await request(actor, '/tasks/' + plain.id)
	assert.ok(!noDeadline.due_date || noDeadline.due_date.startsWith('0001-01-01'))
	assert.equal(noDeadline.reminders?.length ?? 0, 0)
	await p.reload()
	await p.locator('[data-open="' + saved.id + '"]').click()
	await button(p.locator('dialog.detail'), 'Edit task').click()
	const properties = p.getByRole('dialog', { name: 'Edit task', exact: true })
	await expect(properties.getByRole('heading', { name: 'Reminders · 1' })).toBeVisible()
	await expect(properties.getByLabel('Reminder type 1')).toHaveValue('due_date')
	await expect(properties.getByLabel('Direction')).toHaveValue('-1')
	await expect(properties.getByLabel('Offset', { exact: true })).toHaveValue('2')
	await expect(properties.getByLabel('Offset unit').locator('option:checked')).toHaveText('hours')
	await p.screenshot({ path: join(folder, '1366-stored-reminder.png') })
	console.log(
		'PASS',
		engine,
		'deadline uses account zone and configured time, exactly one relative reminder, plain task has none',
	)
}

async function boardRecovery(actor, projectData, width) {
	const { p } = actor,
		zh = width === 320
	activePage = p
	const board = projectData.views.find(({ view_kind }) => view_kind === 'kanban')
	await p.goto(base + source + '/' + board.id)
	await p.locator('[data-add]').first().click()
	const input = p.locator('.composer textarea').first()
	const title = 'Inspect dock ' + width
	const form = review(p)
	const writes = watch(p)
	let releaseLookup,
		lookups = 0,
		attempts = 0,
		allowLinks = false
	const lookupGate = new Promise((resolve) => (releaseLookup = resolve))
	await p.route(new RegExp('/api/v2' + source + '/users/search\\?'), async (route) => {
		lookups++
		await lookupGate
		return route.continue()
	})
	await p.route(/\/api\/v2\/tasks\/\d+\/assignees$/, (route) => {
		if (route.request().method() !== 'POST') return route.continue()
		attempts++
		return allowLinks ? route.continue() : route.fulfill({ status: 503, json: { status: 503 } })
	})
	try {
		await input.fill(title + ' @mapper')
		await input.press('Enter')
		await expect.poll(() => lookups).toBe(1)
		await expect(form.getByRole('status')).toContainText(
			zh ? '正在核对项目和成员' : 'Checking project and members',
		)
		await expect(input).toHaveAttribute('aria-disabled', 'true')
		await expect(create(p, zh)).toBeDisabled()
		await input.dispatchEvent('keydown', { key: 'Enter', code: 'Enter' })
		assert.equal(lookups, 1)
		assert.equal(writes.length, 0)
	} finally {
		releaseLookup()
	}
	await form.getByRole('checkbox').check()
	await create(p, zh).click()
	const retry = button(form, zh ? '重试缺失关联' : 'Retry missing links')
	await expect(retry).toBeVisible()
	await expect(form.getByRole('alert')).toContainText(zh ? '不会重复创建任务' : 'Tasks will not be recreated')
	await expect(form).toContainText('@mapper')
	const stored = () => request(actor, source + '/tasks?per_page=50')
	const before = (await stored()).items.filter((task) => task.title === title)
	assert.equal(before.length, 1)
	assert.equal(before[0].assignees?.length ?? 0, 0)
	assert.equal(writes.filter(({ path }) => path === source + '/tasks').length, 1)
	assert.equal(attempts, 1)
	await p.screenshot({ path: join(folder, width + '-missing-assignment.png') })
	allowLinks = true
	await retry.click()
	await expect(
		form.getByRole('heading', { name: zh ? '任务已创建' : 'Tasks created', exact: true }),
	).toBeVisible()
	assert.equal(attempts, 2)
	const after = await request(actor, '/tasks/' + before[0].id)
	assert.deepEqual(
		after.assignees.map(({ username }) => username),
		['mapper'],
	)
	await form
		.locator('footer')
		.getByRole('button', { name: zh ? '关闭' : 'Close', exact: true })
		.click()
	await expect(input).toHaveValue('')
	await p.reload()
	await expect(p.locator('[data-card="' + before[0].id + '"]')).toBeVisible()
	assert.equal((await stored()).items.filter((task) => task.title === title).length, 1)
	assert.equal(writes.filter(({ path }) => path === source + '/tasks').length, 1)
	console.log(
		'PASS',
		engine,
		width,
		'busy member lookup ignores repeated Enter and failed assignment retries only the missing link',
	)
}

async function observer(owner) {
	const username = 'quick-observer'
	await request(owner, source + '/users', { username, permission: 0 })
	const reader = await account(320, username, 720)
	activePage = reader.p
	const client = reader.p
	const search = (page) => page.locator('[data-global-search]').filter({ visible: true })
	await client.goto(base + '/')
	await button(client, '打开导航').tap()
	await search(client).tap()
	const action = (page) => page.getByRole('option', { name: /新建任务/ })
	await action(client).tap()
	const compose = client.getByRole('dialog', { name: '新建任务' })
	const input = compose.locator('textarea')
	const text = '需要先选项目的草稿'
	const writes = watch(client)
	await input.fill(text)
	await expect(compose.getByLabel('目标项目').locator('option')).toHaveCount(1)
	await expect(button(compose, '预览任务')).toBeDisabled()
	await expect(button(compose, '先创建一个项目')).toBeVisible()
	await input.press('Control+Enter')
	await expect(input).toHaveValue(text)
	await expect(review(client)).toHaveCount(0)
	assert.deepEqual(writes, [])
	await client.screenshot({ path: join(folder, '320-no-writable-project.png') })
	const mine = await request(reader, '/projects', { title: 'Observer workspace' })
	await client.reload()
	assert.ok(mine?.id)
	const due_date = new Date(Date.now() + 60 * 60 * 1000).toISOString()
	const readonlyTask = await request(owner, source + '/tasks', { title: 'Read only checklist', due_date })
	const own = await request(reader, '/projects/' + mine.id + '/tasks', {
		title: 'Writable checklist',
		due_date,
	})
	await client.reload()
	const row = (task) =>
		client.locator('.agenda .item').filter({ has: client.locator(`[data-agenda-id="${task.id}"]`) })
	await expect(row(readonlyTask).getByRole('link')).toBeVisible()
	await expect(row(readonlyTask).getByRole('button')).toHaveCount(0)
	const editable = button(row(own), '标记完成 · ' + own.title)
	await expect(editable).toBeEnabled()
	await editable.tap()
	await expect(row(own)).toHaveCount(0)
	assert.equal((await request(reader, '/tasks/' + own.id)).done, true)
	assert.equal((await request(owner, '/tasks/' + readonlyTask.id)).done, false)
	await row(readonlyTask).getByRole('link').tap()
	const detail = client.locator('dialog.detail')
	await expect(detail.getByText(readonlyTask.title, { exact: true }).first()).toBeVisible()
	await expect(button(detail, '编辑任务')).toHaveCount(0)
	assert.deepEqual(
		writes.map(({ path }) => path),
		['/tasks/' + own.id],
	)
	console.log(
		'PASS',
		engine,
		320,
		'no writable destination preserves draft without write; own completion succeeds and shared read-only item remains',
	)
	await reader.ctx.close()
}

async function nestedRecovery(actor, projectData, entry) {
	const { p } = actor
	activePage = p
	const target = await request(actor, '/projects', { title: 'Bridge ' + entry, identifier: 'LINK' + entry })
	const remote = '/projects/' + target.id
	const heading = 'Origin ' + entry,
		child = 'Descendant ' + entry,
		grandchild = 'Last ' + entry
	const draft =
		heading + '\n  ' + child + ' +' + target.identifier + '\n    ' + grandchild + ' +' + target.identifier
	const board = projectData.views.find(({ view_kind }) => view_kind === 'kanban')
	const href = entry === 'BOARD' ? base + source + '/' + board.id : listURL(projectData)
	const writes = watch(p)
	let rejectParent = true
	const parentWrite = (route) => {
		if (route.request().method() === 'POST' && rejectParent)
			return route.fulfill({ status: 409, json: { status: 409 } })
		return route.continue()
	}
	await p.route(api + source + '/tasks', parentWrite)
	await p.goto(href)
	if (entry === 'SEARCH') {
		const launch = p.locator('[data-global-search]').filter({ visible: true })
		await launch.click()
		const combo = p.getByRole('combobox', { name: 'Search and actions', exact: true })
		await expect(combo).toBeFocused()
		await combo.fill(target.title)
		await expect(p.getByRole('option', { name: new RegExp(target.title) })).toHaveAttribute(
			'aria-selected',
			'true',
		)
		await combo.press('Enter')
		await expect(p).toHaveURL(new RegExp('/projects/' + target.id + '(?:/\\d+)?$'))
		await p.goBack()
		await launch.click()
		await p.getByRole('option', { name: /^New task/ }).click()
		const editor = p.getByRole('dialog', { name: 'New task' })
		await editor.getByLabel('Destination project').selectOption(String(project))
		await editor.locator('textarea').fill(draft)
		await editor.locator('textarea').press('Control+Enter')
	} else {
		await p.locator('[data-add]').first().click()
		const editor = p.locator('.composer textarea').first()
		await editor.fill(draft)
		await editor.press('Control+Enter')
	}
	const form = review(p)
	await expect(form.getByText('Parent task · 1', { exact: true })).toBeVisible()
	await expect(form.getByText('Parent task · 2', { exact: true })).toBeVisible()
	await form.getByRole('checkbox').check()
	await create(p, false).click()
	const retry = button(form, 'Retry unfinished entries')
	await expect(retry).toBeVisible()
	await expect(form.getByRole('heading', { name: 'Batch partially saved' })).toBeVisible()
	await expect(form.getByText('Creation rejected, retry available')).toBeVisible()
	await expect(form.getByRole('status')).toContainText('2 created · 1 pending · 1 link unfinished')
	const stored = (path) => request(actor, path + '/tasks?per_page=50').then(({ items }) => items)
	const first = await stored(remote)
	assert.deepEqual(first.map(({ title }) => title).sort(), [child, grandchild].sort())
	assert.ok(!(await stored(source)).some(({ title }) => title === heading))
	await p.screenshot({ path: join(folder, entry.toLowerCase() + '-parent-rejected.png') })
	rejectParent = false
	await retry.click()
	await expect(form.getByRole('heading', { name: 'Tasks created', exact: true })).toBeVisible()
	assert.deepEqual(
		writes.map(({ path }) => path),
		[source + '/tasks', remote + '/tasks/bulk', source + '/tasks'],
	)
	assert.deepEqual(
		(await stored(remote)).map(({ id }) => id),
		first.map(({ id }) => id),
	)
	const [parent] = (await stored(source)).filter(({ title }) => title === heading)
	const lower = first.find(({ title }) => title === child),
		bottom = first.find(({ title }) => title === grandchild)
	for (const [task, upper] of [
		[lower, parent],
		[bottom, lower],
	]) {
		const saved = await request(actor, '/tasks/' + task.id)
		assert.deepEqual(
			saved.related_tasks.parenttask.map(({ id }) => id),
			[upper.id],
		)
	}
	await form.locator('footer').getByRole('button', { name: 'Close', exact: true }).click()
	await p.unroute(api + source + '/tasks', parentWrite)
	console.log(
		'PASS',
		engine,
		entry,
		'three levels retained and rejected parent retried without recreating the two descendants',
	)
}

try {
	const owner = await account(1366, 'mapper', 920)
	const details = await request(owner, source)
	await reminders(owner, details)
	await boardRecovery(owner, details, 1366)
	const mobile = await account(320, 'mapper', 790)
	await boardRecovery(mobile, details, 320)
	await observer(owner)
	const recovered = await account(1366, 'mapper', 920)
	await nestedRecovery(recovered, details, 'SEARCH')
	await nestedRecovery(recovered, details, 'BOARD')
	assert.deepEqual(errors, [])
} catch (error) {
	if (activePage) await activePage.screenshot({ path: join(folder, 'failure.png') }).catch(() => {})
	throw error
} finally {
	await browser.close()
}
