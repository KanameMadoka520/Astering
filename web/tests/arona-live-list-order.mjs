import assert from 'node:assert/strict'
import { join } from 'node:path'
import { expect as baseExpect } from '@playwright/test'
import { api, base, browser, chats, engine, english, evidence, login, sameOrigin, users } from './arona-flow-lab.mjs'

const expect = baseExpect.configure({ timeout: 12000 })
const mobile = engine === 'webkit'
const scoped = process.env.ARONA_LIST_ORDER_SCOPED === '1'
const language = process.env.ARONA_LIST_ORDER_LANGUAGE ?? 'en'
const zh = language === 'zh-CN'
const text = (chinese, english) => (zh ? chinese : english)
const context = await browser.newContext({
	baseURL: base, locale: language, viewport: { width: mobile ? 390 : 1440, height: 900 },
	isMobile: mobile, hasTouch: mobile, serviceWorkers: 'block',
})
const page = await context.newPage()
page.setDefaultTimeout(12000)
const phases = []
const issues = []
page.on('pageerror', (error) => issues.push(error.name))
const button = (parent, name) => parent.getByRole('button', { name, exact: true })
const dock = page.getByRole('dialog', { name: text('阿罗娜浮窗', 'Arona panel'), exact: true })
const review = page.getByRole('dialog', { name: text('审核变更', 'Review changes'), exact: true })
const openDock = button(page, text('打开阿罗娜浮窗', 'Open Arona panel'))
const minimize = button(dock, text('最小化', 'Minimize'))
const reviewButton = button(dock, text('查看变更', 'Review changes'))
const selectView = page.getByRole('combobox', { name: text('项目视图', 'Project view'), exact: true })
const receipt = dock.locator('[data-receipt="order"]')
const tasks = page.locator('[data-view="list"] [data-row]')
const visibleIDs = () => tasks.evaluateAll((rows) => rows.map((row) => Number(row.dataset.row)))
const expression = 'priority >= 1'
const title = (number) => `Task ${String(number).padStart(2, '0')}`

try {
	if (!zh) await english(page, users[0].uid)
	await sameOrigin(context, issues)
	const headers = await login(context, users[0])
	async function call(path, body) {
		const response = await context.request.fetch(path, { headers, method: body ? 'POST' : 'GET', data: body })
		assert.ok([200, 201].includes(response.status()), `${path} HTTP ${response.status()}`)
		return response.json()
	}
	const project = await call(api + '/projects', { title: 'Filtered list order fixture' })
	const projectPath = `${api}/projects/${project.id}`
	const list = project.views.find((view) => view.view_kind === 'list')
	const board = project.views.find((view) => view.view_kind === 'kanban')
	const table = project.views.find((view) => view.view_kind === 'table')
	const listPath = `${projectPath}/views/${list.id}`
	const lanes = (await call(`${projectPath}/views/${board.id}/buckets`)).items
	const lane = (lanes.find((row) => row.id === board.default_bucket_id) ?? lanes[0]).id
	assert.ok(lane)
	const { tasks: created } = await call(projectPath + '/tasks/bulk', {
		tasks: [
			...Array.from({ length: 60 }, (_, i) => ({ title: title(i + 1), priority: 2, bucket_id: lane })),
			{ title: 'Task 00 excluded by priority', priority: 0, bucket_id: lane },
			{ title: 'Task 00 excluded by status', priority: 2, bucket_id: lane },
			{ title: 'Unrelated search entry', priority: 2, bucket_id: lane },
		],
	})
	assert.equal(created.length, 63)
	const excludedByStatus = created.find((task) => task.title === 'Task 00 excluded by status')
	const closed = await context.request.patch(`${api}/tasks/${excludedByStatus.id}`, {
		headers, data: [{ op: 'replace', path: '/done', value: true }],
	})
	assert.equal(closed.status(), 200)
	const eligible = created.filter((task) => /^Task \d\d$/.test(task.title)).sort((a, b) => a.title.localeCompare(b.title))
	const pageTwo = eligible.slice(50).map(({ id }) => id)
	const target = eligible.at(-1)
	const manualOrder = async () => {
		const pages = []
		for (const page of [1, 2, 3]) pages.push(await call(`${listPath}/task-order?page=${page}`))
		return { latest: pages[0].order_version, ids: pages.flatMap(({ items }) => items.map(({ id }) => id)) }
	}
	const boardOrder = async () => (await call(`${projectPath}/views/${board.id}/task-order?bucket_id=${lane}`))
	const before = await manualOrder()
	assert.equal(before.ids.length, 62)
	assert.ok(!before.ids.includes(excludedByStatus.id))
	assert.notEqual(before.ids[0], target.id)
	const boardBefore = await boardOrder()
	const chat = await call(chats, { title: 'Manual list order' })
	const turn = async () => (await call(`${chats}/${chat.id}`)).turns?.at(-1)
	const preferences = api + '/ai/preferences'
	await call(preferences, {
		revision: (await call(preferences)).revision,
		default_profile: 'custom-list-review',
		profiles: [{ id: 'custom-list-review', name: 'List review', options: {
			connection_id: 'arona-fixture', mode: 'write', approval: 'review', max_rounds: 9,
			max_operations: 8, timeout_seconds: 45,
			tool_modules: { notes: 'off', compass: 'off', project_tasks: 'write' },
		} }],
	})
	const params = new URLSearchParams({ sort: 'title:asc', s: 'Task', status: 'open', filter: expression, page: '2' })
	const location = `/projects/${project.id}/${list.id}`
	const initialURL = `${base}${location}?${params}`
	const restored = { page: '2', q: 'Task', filter: expression, status: 'open', sort_by: 'title', order_by: 'asc' }
	await page.goto(initialURL, { waitUntil: 'domcontentloaded' })
	const form = page.locator('input[autocomplete=username]')
	await form.or(tasks.first()).waitFor()
	if (await form.isVisible()) {
		await form.fill(users[0].username)
		await page.locator('#password').fill(users[0].password)
		await page.locator('button[type=submit]').click()
	}
	await expect.poll(visibleIDs).toEqual(pageTwo)
	const listing = await page.locator('[data-view="list"]').elementHandle()
	let navigations = 0
	let streams = 0
	page.on('request', (request) => {
		if (request.isNavigationRequest() && request.frame() === page.mainFrame()) navigations++
	})
	page.on('response', (response) => {
		if (new URL(response.url()).pathname === `${chats}/${chat.id}/events` && response.status() === 200 &&
			response.headers()['content-type']?.startsWith('text/event-stream')) streams++
	})
	await openDock.click()
	await button(dock, text('对话历史', 'Conversation history')).click()
	await dock.locator(`.ar-entry a[href*="chat=${chat.id}"]`).click()

	async function propose(word) {
		await dock.locator('.ar-composer textarea').fill(`${word} moving task ${target.id} to the head of project ${project.id} list ${list.id}.`)
		await button(dock, text('发送', 'Send')).click()
		await reviewButton.click()
		await expect(review.getByRole('row').last()).toContainText(target.title)
		assert.deepEqual(JSON.parse((await turn()).result.pending.arguments), {
			project_id: project.id, view_id: list.id, bucket_id: 0, task_ids: [target.id],
			after_task_id: 0, before_task_id: before.ids[0], order_version: before.latest,
		})
		assert.deepEqual(await manualOrder(), before)
		await expect(page).toHaveURL(initialURL)
		await expect.poll(visibleIDs).toEqual(pageTwo)
	}

	phases.push('reject the first proposal without changing list or board order')
	await propose('Preview')
	await button(review, text('拒绝', 'Reject')).click()
	await expect(dock.getByText('The list order request was declined.', { exact: true })).toBeVisible()
	assert.deepEqual(await manualOrder(), before)
	assert.deepEqual(await boardOrder(), boardBefore)
	await expect(receipt).toHaveCount(0)

	phases.push('approve the actual reorder while preserving the original title and page')
	await propose('Approve')
	const siblingRequests = []
	if (scoped) {
		phases.push('show another view in the same project before the order receipt arrives')
		await button(review, text('关闭', 'Close')).click()
		await minimize.click()
		await selectView.selectOption(String(table.id))
		await expect(page).toHaveURL(base + `/projects/${project.id}/${table.id}`)
		const sibling = page.locator('[data-view="table"]')
		await expect(sibling.getByRole('button', { name: target.title, exact: true })).toBeVisible()
		const siblingPath = `${projectPath}/views/${table.id}/tasks`
		page.on('request', (request) => {
			if (request.method() === 'GET' && new URL(request.url()).pathname === siblingPath)
				siblingRequests.push(siblingPath)
		})
		await openDock.click()
		await reviewButton.click()
	}
	await button(review, text('批准执行', 'Approve')).click()
	await expect(dock.getByText('The list order was saved.', { exact: true })).toBeVisible()
	await expect(receipt).toHaveCount(1)
	const updated = await manualOrder()
	assert.notEqual(updated.latest, before.latest)
	assert.deepEqual(updated.ids, [target.id, ...before.ids.filter((id) => id !== target.id)])
	assert.deepEqual(await boardOrder(), boardBefore)
	if (scoped) {
		await expect(page).toHaveURL(base + `/projects/${project.id}/${table.id}`)
		await expect(dock.locator('[data-receipt="order"]').getByRole('link')).toHaveAttribute(
			'href', `${location}?sort_by=position&order_by=asc`,
		)
		assert.equal(siblingRequests.length, 0, 'A list-only order commit requested the unrelated table again')
		await minimize.click()
		await selectView.selectOption(String(list.id))
		await expect(page).toHaveURL((url) => url.pathname === location)
		await expect.poll(() => Object.fromEntries(new URL(page.url()).searchParams)).toEqual(restored)
		await openDock.click()
	} else await expect(page).toHaveURL(initialURL)
	await expect.poll(visibleIDs).toEqual(pageTwo)
	const link = receipt.getByRole('link', { name: text(/查看手动顺序/, /See manual order/) })
	await expect(link).toBeVisible()
	await page.screenshot({ path: join(evidence, 'list-order-receipt.png') })

	phases.push('switch to manual page one with the original search, status and expression')
	await link.click()
	const manual = new URLSearchParams({ q: 'Task', filter: expression, status: 'open', sort_by: 'position', order_by: 'asc' })
	await expect.poll(() => Object.fromEntries(new URL(page.url()).searchParams)).toEqual(Object.fromEntries(manual))
	await minimize.click()
	const eligibleIDs = new Set(eligible.map(({ id }) => id))
	const manualPage = updated.ids.filter((id) => eligibleIDs.has(id)).slice(0, 50)
	const assertManualPage = () => expect.poll(visibleIDs).toEqual(manualPage)
	await assertManualPage()
	if (!scoped) assert.ok(await listing.evaluate((node) => node.isConnected))
	assert.equal(navigations, 0)
	assert.ok(streams >= 2)
	assert.deepEqual(issues, [])
	await page.reload({ waitUntil: 'domcontentloaded' })
	await assertManualPage()
	console.log('PASS real list order refusal and approval, scoped receipt and filtered legacy deep link', engine, language,
		scoped ? 'with an unrelated open view' : '')
} catch (error) {
	console.log('List order phases:', phases)
	await page.screenshot({ path: join(evidence, 'list-order-failure.png') }).catch(() => {})
	throw error
} finally {
	await context.close()
	await browser.close()
}
