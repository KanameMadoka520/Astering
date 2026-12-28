import assert from 'node:assert/strict'
import { join } from 'node:path'
import { expect } from '@playwright/test'
import { api, base, browser, chats, english, evidence, login, sameOrigin, users } from './arona-flow-lab.mjs'

const title = 'Fixture card created by Arona'
const context = await browser.newContext({
	baseURL: base, locale: 'en', viewport: { width: 1440, height: 900 }, serviceWorkers: 'block',
})
const otherContext = await browser.newContext({ baseURL: base })
const page = await context.newPage()
page.setDefaultTimeout(12000)
const issues = []
page.on('pageerror', (error) => issues.push(error.name))
await sameOrigin(context, issues)
await english(page, users[0].uid)
try {
	const headers = await login(context, users[0])
	const otherHeaders = await login(otherContext, users[1])
	const otherProject = await otherContext.request.post(api + '/projects', {
		headers: otherHeaders, data: { title: 'Private fixture project' },
	})
	assert.equal(otherProject.status(), 201)
	const otherProjectID = (await otherProject.json()).id
	const otherTask = await otherContext.request.post(`${api}/projects/${otherProjectID}/tasks`, {
		headers: otherHeaders, data: { title: 'Private fixture task' },
	})
	assert.equal(otherTask.status(), 201)
	const deniedTask = (await otherTask.json()).id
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
	const due = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString()
	const { tasks } = await call(projectPath + '/tasks/bulk', {
		tasks: Array.from({ length: 30 }, (_, i) => ({
			title: `Existing fixture card ${String(i + 1).padStart(2, '0')}`,
			bucket_id: todo.id,
			...(i < 3 && { due_date: due }),
		})),
	})
	assert.equal(tasks.length, 30)
	const [first, upcoming, removable, remaining] = tasks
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
	let upcomingReads = 0
	let navigations = 0
	let stream = false
	page.on('request', (request) => {
		if (request.isNavigationRequest() && request.frame() === page.mainFrame()) navigations++
		const url = new URL(request.url())
		if (request.method() === 'GET' && url.pathname === api + '/tasks') upcomingReads++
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
	async function resume() {
		await open.click()
		await dock.getByRole('button', { name: 'Conversation history' }).click()
		await dock.locator(`.ar-entry a[href*="${chat.id}"]`).click()
	}
	await resume()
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
	boardReads.length = 0
	const moved = await approve(`Complete fixture card ${first.id}.`, 'update_task', async () => {
		await expect(backlog.locator(`[data-card="${first.id}"]`)).toBeVisible()
		assert.equal((await call(`${api}/tasks/${first.id}`)).done, false)
	})
	assert.equal(moved.id, first.id)
	assert.equal((await call(`${api}/tasks/${first.id}`)).done, true)
	await expect(complete.locator(`[data-card="${first.id}"]`)).toBeVisible()
	await expect(backlog.locator(`[data-card="${first.id}"]`)).toHaveCount(0)
	await expect(rows.first()).toHaveAttribute('aria-setsize', '30')
	assert.deepEqual(boardReads, ['buckets', '2'])
	assert.ok(await boardNode.evaluate((node) => node.isConnected))
	assert.equal(navigations, 0)
	assert.equal(stream, true)
	await page.screenshot({ path: join(evidence, 'board-completed.png') })
	console.log('PASS real Rust create and complete each read board first pages once and the loaded second page once, keeping the original column')
	await dock.getByRole('button', { name: 'Minimize', exact: true }).click()
	await page.getByRole('link', { name: 'Upcoming', exact: true }).first().click()
	const upcomingRow = page.locator(`[data-upcoming="${upcoming.id}"]`)
	const remainingRow = page.locator(`[data-upcoming="${removable.id}"]`)
	await expect(upcomingRow).toBeVisible()
	await expect(remainingRow).toBeVisible()
	await resume()
	upcomingReads = 0
	await approve(`Complete fixture card ${upcoming.id}.`, 'update_task', async () => {
		await expect(upcomingRow).toBeVisible()
		assert.equal((await call(`${api}/tasks/${upcoming.id}`)).done, false)
	})
	await expect(upcomingRow).toHaveCount(0)
	await expect(remainingRow).toBeVisible()
	assert.equal(upcomingReads, 1)
	await page.screenshot({ path: join(evidence, 'upcoming-completed.png') })
	await dock.getByRole('button', { name: 'Minimize', exact: true }).click()
	await page.goto(`${base}/tasks/${removable.id}`, { waitUntil: 'domcontentloaded' })
	const detailSheet = page.getByRole('dialog', { name: 'Task details', exact: true })
	await expect(detailSheet.getByRole('heading', { name: removable.title, exact: true })).toBeVisible()
	const opened = page.url()
	const priorNavigations = navigations
	await resume()
	const removed = await approve(`Delete fixture card ${removable.id}.`, 'delete_task', async () => {
		assert.equal((await call(`${api}/tasks/${removable.id}`)).id, removable.id)
	})
	assert.equal(removed.id, removable.id)
	assert.equal(removed.deleted, true)
	await expect(detailSheet.getByRole('heading', { name: removable.title, exact: true })).toHaveCount(0)
	await expect(detailSheet).toHaveCount(0)
	const deletion = page.getByRole('alert').filter({ hasText: 'This task was deleted.' })
	await expect(deletion).toBeVisible()
	await expect(deletion.getByRole('button', { name: 'Retry' })).toHaveCount(0)
	await expect(page).toHaveURL(opened)
	assert.equal(navigations, priorNavigations)
	assert.equal((await context.request.get(`${api}/tasks/${removable.id}`, { headers })).status(), 404)
	await page.screenshot({ path: join(evidence, 'open-detail-deleted.png') })
	await dock.getByRole('button', { name: 'Minimize', exact: true }).click()
	await deletion.getByRole('button', { name: 'Back to board' }).click()
	await backlog.locator(`[data-open="${remaining.id}"]`).click()
	await expect(detailSheet.getByRole('heading', { name: remaining.title, exact: true })).toBeVisible()
	await expect(deletion).toHaveCount(0)

	async function openTaskLink(id, status) {
		const url = new URL(opened)
		url.searchParams.set('task', String(id))
		const request = page.waitForResponse((response) => new URL(response.url()).pathname === `${api}/tasks/${id}`)
		await page.evaluate((href) => {
			history.pushState(history.state, '', href)
			window.dispatchEvent(new PopStateEvent('popstate', { state: history.state }))
		}, url.href)
		assert.equal((await request).status(), status)
		const unknown = page.getByRole('alert').filter({ hasText: 'Check your access and connection.' })
		await expect(unknown).toBeVisible()
		await expect(unknown.getByRole('button', { name: 'Retry' })).toBeVisible()
		await expect(deletion).toHaveCount(0)
	}
	await openTaskLink(900000001, 404)
	await openTaskLink(deniedTask, 403)
	assert.equal(navigations, priorNavigations)
	console.log('PASS real Rust completion leaves the upcoming view and deletion clears the open task detail')

	const revisedTitle = 'Completed earlier, edited since'
	const edited = await context.request.patch(`${api}/tasks/${first.id}`, {
		headers, data: [
			{ op: 'replace', path: '/title', value: revisedTitle },
			{ op: 'replace', path: '/done', value: false },
		],
	})
	assert.equal(edited.status(), 200)
	const later = await edited.json()
	assert.equal(later.title, revisedTitle)
	assert.equal(later.done, false)
	await page.goto(target + '?task=' + first.id, { waitUntil: 'domcontentloaded' })
	const reopened = detailSheet.getByRole('heading', { name: revisedTitle, exact: true })
	await expect(reopened).toBeVisible()
	const beforeHistory = await reopened.elementHandle()
	await open.click()
	await dock.getByRole('button', { name: 'Conversation history' }).click()
	const archived = dock.locator(`.ar-entry a[href*="${chat.id}"]`)
	await expect(archived).toBeVisible()
	const historicReads = []
	const recordRead = (request) => {
		const path = new URL(request.url()).pathname
		if (request.method() === 'GET' && /\/api\/v2\/(tasks|projects|labels)(\/|$)/.test(path))
			historicReads.push(path)
	}
	page.on('request', recordRead)
	await archived.click()
	await expect(dock.getByText('The fixture card deletion was verified.', { exact: true })).toBeVisible()
	await page.evaluate(() => new Promise((painted) => requestAnimationFrame(() => requestAnimationFrame(painted))))
	await dock.getByRole('button', { name: 'Minimize', exact: true }).click()
	await expect(reopened).toBeVisible()
	assert.equal(await beforeHistory.evaluate((node) => node.isConnected), true)
	assert.deepEqual(historicReads, [])
	page.off('request', recordRead)
	const retained = await call(`${api}/tasks/${first.id}`)
	assert.equal(retained.title, revisedTitle)
	assert.equal(retained.done, false)
	assert.equal((await context.request.get(`${api}/tasks/${removable.id}`, { headers })).status(), 404)
	assert.deepEqual(issues, [])
	await page.screenshot({ path: join(evidence, 'task-after-history.png') })
	console.log('PASS reopening actual completed tool history performs no task, project, or label reads and keeps a newer task edit')
} catch (error) {
	await page.screenshot({ path: join(evidence, 'board-tasks-failure.png') })
	throw error
} finally {
	await context.close()
	await otherContext.close()
	await browser.close()
}
