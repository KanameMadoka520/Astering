import assert from 'node:assert/strict'
import { join } from 'node:path'
import { expect } from '@playwright/test'
import { api, base, browser, chats, english, evidence, login, sameOrigin, users } from './arona-flow-lab.mjs'

const title = 'Fixture card created by Arona'
const context = await browser.newContext({
	baseURL: base, locale: 'en', viewport: { width: 1440, height: 900 }, serviceWorkers: 'block',
})
const page = await context.newPage()
page.setDefaultTimeout(12000)
const issues = []
page.on('pageerror', (error) => issues.push(error.name))
await sameOrigin(context, issues)
await english(page, users[0].uid)
try {
	const headers = await login(context, users[0])
	async function call(path, body) {
		const response = await context.request.fetch(path, { headers, method: body ? 'POST' : 'GET', data: body })
		assert.ok([200, 201].includes(response.status()), `${path} HTTP ${response.status()}`)
		return response.json()
	}
	const project = await call(api + '/projects', { title: 'Board membership fixture' })
	const projectPath = `${api}/projects/${project.id}`
	const board = project.views.find((view) => view.view_kind === 'kanban')
	const viewPath = `${projectPath}/views/${board.id}`
	const target = `${base}/projects/${project.id}/${board.id}`
	const lanes = (await call(viewPath + '/buckets')).items
	const todo = lanes.find((row) => row.id === board.default_bucket_id) ?? lanes[0]
	const done = lanes.find((row) => row.id === board.done_bucket_id)
	assert.ok(done?.id)
	const { tasks } = await call(projectPath + '/tasks/bulk', {
		tasks: Array.from({ length: 30 }, (_, i) => ({
			title: `Existing fixture card ${String(i + 1).padStart(2, '0')}`,
			bucket_id: todo.id,
		})),
	})
	assert.equal(tasks.length, 30)
	const first = tasks[0]
	const chat = await call(chats, { title: 'Board membership operations' })
	const detail = `${chats}/${chat.id}`
	const preferences = api + '/ai/preferences'
	await call(preferences, {
		revision: (await call(preferences)).revision,
		default_profile: 'custom-task-review',
		profiles: [{ id: 'custom-task-review', name: 'Board membership review', options: {
			connection_id: 'arona-fixture', mode: 'write', approval: 'review', allow_delete: true,
			max_rounds: 9, max_operations: 8, timeout_seconds: 45,
			tool_modules: { notes: 'off', compass: 'off', project_tasks: 'write' },
		} }],
	})
	await page.goto(target, { waitUntil: 'domcontentloaded' })
	const backlog = page.locator(`[data-lane="${todo.id}"] [data-viewport]`)
	const complete = page.locator(`[data-lane="${done.id}"] [data-viewport]`)
	const rows = backlog.locator('[aria-setsize]')
	const form = page.locator('input[autocomplete=username]')
	await form.or(backlog).waitFor()
	if (await form.isVisible()) {
		await form.fill(users[0].username)
		await page.locator('#password').fill(users[0].password)
		await page.locator('button[type=submit]').click()
	}
	await expect(rows.first()).toHaveAttribute('aria-setsize', '25')
	await backlog.getByRole('button', { name: 'Load more', exact: true }).click()
	await expect(rows.first()).toHaveAttribute('aria-setsize', '30')
	const boardNode = await backlog.elementHandle()
	const boardReads = []
	let navigations = 0
	let stream = false
	page.on('request', (request) => {
		if (request.isNavigationRequest() && request.frame() === page.mainFrame()) navigations++
		const url = new URL(request.url())
		if (request.method() === 'GET' && [viewPath + '/tasks', viewPath + '/buckets/tasks'].includes(url.pathname)) {
			boardReads.push(url.pathname.endsWith('/buckets/tasks') ? 'buckets' : url.searchParams.get('page'))
		}
	})
	page.on('response', (response) => {
		if (response.url().startsWith(base + detail + '/events') && response.status() === 200 &&
			response.headers()['content-type']?.startsWith('text/event-stream')) stream = true
	})
	const open = page.getByRole('button', { name: 'Open Arona panel' })
	const dock = page.getByRole('dialog', { name: 'Arona panel', exact: true })
	const turn = async () => (await call(detail)).turns?.at(-1)
	const review = page.getByRole('dialog', { name: 'Review changes', exact: true })
	async function approve(prompt, tool, checkUnchanged) {
		await dock.locator('.ar-composer textarea').fill(prompt)
		await dock.getByRole('button', { name: 'Send', exact: true }).click()
		await dock.getByRole('button', { name: 'Review changes', exact: true }).click()
		await expect(review).toBeVisible()
		const pending = (await turn()).result.pending
		assert.equal(pending.tool, tool)
		await checkUnchanged()
		await review.getByRole('button', { name: 'Approve', exact: true }).click()
		await expect.poll(async () => (await turn()).status).toBe('completed')
		const finished = await turn()
		const op = finished.result.operations.find((row) => row.id === pending.id)
		assert.equal(op.status, 'succeeded')
		assert.equal(op.verified, true)
		return JSON.parse(finished.result.actions.find((row) => row.result_ref === pending.id).result)
	}
	await open.click()
	await dock.getByRole('button', { name: 'Conversation history' }).click()
	await dock.locator(`.ar-entry a[href*="${chat.id}"]`).click()
	const created = await approve(`Create a fixture card for project ${project.id} lane ${todo.id}.`,
		'create_task', async () => expect(rows.first()).toHaveAttribute('aria-setsize', '30'))
	assert.equal((await call(`${api}/tasks/${created.id}`)).title, title)
	await expect(rows.first()).toHaveAttribute('aria-setsize', '31')
	const orderPath = `${viewPath}/task-order?bucket_id=${todo.id}`
	const stored = [...(await call(orderPath)).items, ...(await call(orderPath + '&page=2')).items]
	assert.equal(stored.length, 31)
	assert.equal(stored.filter((task) => task.id === created.id).length, 1)
	const rank = stored.findIndex((task) => task.id === created.id)
	await backlog.evaluate((node, at) => {
		node.scrollTop = node.scrollHeight * at / 31
	}, rank)
	await expect(backlog.locator(`[data-card="${created.id}"]`)).toHaveCount(1)
	await expect(backlog.getByText(title, { exact: true })).toBeVisible()
	assert.deepEqual(boardReads, ['buckets', '2'])
	assert.ok(await boardNode.evaluate((node) => node.isConnected))
	await page.screenshot({ path: join(evidence, 'board-created.png') })
	await backlog.evaluate((node) => { node.scrollTop = 0 })
	const moved = await approve(`Complete fixture card ${first.id}.`, 'update_task', async () => {
		await expect(backlog.locator(`[data-card="${first.id}"]`)).toBeVisible()
		assert.equal((await call(`${api}/tasks/${first.id}`)).done, false)
	})
	assert.equal(moved.id, first.id)
	assert.equal((await call(`${api}/tasks/${first.id}`)).done, true)
	await expect(complete.locator(`[data-card="${first.id}"]`)).toBeVisible()
	await expect(backlog.locator(`[data-card="${first.id}"]`)).toHaveCount(0)
	await expect(rows.first()).toHaveAttribute('aria-setsize', '30')
	assert.ok(await boardNode.evaluate((node) => node.isConnected))
	assert.equal(navigations, 0)
	assert.equal(stream, true)
	await page.screenshot({ path: join(evidence, 'board-completed.png') })
	assert.deepEqual(issues, [])
	console.log('PASS real Rust create and complete reconcile two loaded board pages and keep the original column')
} catch (error) {
	await page.screenshot({ path: join(evidence, 'board-tasks-failure.png') })
	throw error
} finally {
	await context.close()
	await browser.close()
}
