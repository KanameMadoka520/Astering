import assert from 'node:assert/strict'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { expect } from '@playwright/test'
import {
	api,
	base,
	browser,
	chats,
	engine,
	english,
	evidence,
	login,
	sameOrigin,
	users,
} from './arona-flow-lab.mjs'

const final = 'The card moved to the first position in its column.'
const mode = process.env.ARONA_PRIVATE_MODE
const mobile = engine === 'webkit'
const width = mobile ? 390 : 1440
const label = (en, zh) => (mobile ? zh : en)
assert.ok(mode?.endsWith('/peer/mode'))

const context = await browser.newContext({
	baseURL: base,
	locale: label('en', 'zh-CN'),
	viewport: { width, height: 900 },
	isMobile: mobile,
	hasTouch: mobile,
	serviceWorkers: 'block',
})
const page = await context.newPage()
page.setDefaultTimeout(12000)
const issues = []
page.on('pageerror', (error) => issues.push(error.name))
await sameOrigin(context, issues)
if (mobile) {
	await page.addInitScript((uid) => {
		for (const suffix of ['auto', 'zh-CN', 'en'])
			localStorage.setItem(`astering.ui.person.${uid}.lang.${suffix}`, 'zh-CN')
	}, users[0].uid)
} else await english(page, users[0].uid)
try {
	const headers = await login(context, users[0])
	async function call(path, body) {
		const response = await context.request.fetch(path, { headers, method: body ? 'POST' : 'GET', data: body })
		assert.ok([200, 201].includes(response.status()), `${path} HTTP ${response.status()}`)
		return response.json()
	}
	const project = await call(api + '/projects', { title: 'Board order fixture' })
	const projectPath = `${api}/projects/${project.id}`
	const board = project.views.find((view) => view.view_kind === 'kanban')
	const list = project.views.find((view) => view.view_kind === 'list')
	const viewPath = `${projectPath}/views/${board.id}`
	const boardURL = `${base}/projects/${project.id}/${board.id}`
	const beforeLanes = (await call(viewPath + '/buckets')).items
	const lane = beforeLanes.find((row) => row.id === board.default_bucket_id) ?? beforeLanes[0]
	const { tasks } = await call(projectPath + '/tasks/bulk', {
		tasks: Array.from({ length: 60 }, (_, i) => ({
			title: `Fixture card ${String(i + 1).padStart(2, '0')}`,
			bucket_id: lane.id,
		})),
	})
	assert.equal(tasks.length, 60)
	const orderPath = `${viewPath}/task-order?bucket_id=${lane.id}`
	const first = await call(orderPath)
	const second = await call(orderPath + '&page=2')
	const third = await call(orderPath + '&page=3')
	const orderedBefore = [...first.items, ...second.items, ...third.items].map(({ id }) => id)
	assert.equal(orderedBefore.length, 60)
	const target = orderedBefore.at(-1)
	const listOrder = async () => (await call(`${projectPath}/views/${list.id}/task-order`)).items.map(({ id }) => id)
	const listBefore = await listOrder()
	const chat = await call(chats, { title: 'Move a card from the unloaded page' })
	const detail = `${chats}/${chat.id}`
	const preferences = api + '/ai/preferences'
	await call(preferences, {
		revision: (await call(preferences)).revision,
		default_profile: 'custom-board-review',
		profiles: [{ id: 'custom-board-review', name: 'Board review', options: {
			connection_id: 'arona-fixture', mode: 'write', approval: 'review', max_rounds: 9,
			max_operations: 8, timeout_seconds: 45,
			tool_modules: { notes: 'off', compass: 'off', project_tasks: 'write' },
		} }],
	})
	await page.goto(boardURL, { waitUntil: 'domcontentloaded' })
	const column = page.locator(`[data-lane="${lane.id}"]`)
	const viewport = column.locator('[data-viewport]')
	const firstCard = viewport.locator('[data-index="0"] [data-card]')
	const rows = viewport.locator('[aria-setsize]')
	const form = page.locator('input[autocomplete=username]')
	await form.or(viewport).waitFor()
	if (await form.isVisible()) {
		await form.fill(users[0].username)
		await page.locator('#password').fill(users[0].password)
		await page.locator('button[type=submit]').click()
	}
	await expect(firstCard).toHaveAttribute('data-card', String(orderedBefore[0]))
	await expect(rows.first()).toHaveAttribute('aria-setsize', '25')
	const initialViewport = await viewport.elementHandle()
	const initialColumn = await column.elementHandle()
	const boardReads = []
	let navigations = 0
	let stream = false
	page.on('request', (request) => {
		if (request.isNavigationRequest() && request.frame() === page.mainFrame()) navigations++
		const url = new URL(request.url())
		if (request.method() === 'GET' && url.pathname === viewPath + '/tasks') {
			boardReads.push({ page: url.searchParams.get('page'), filter: url.searchParams.get('filter') })
		}
	})
	page.on('response', (response) => {
		if (response.url().startsWith(base + detail + '/events') && response.status() === 200 &&
			response.headers()['content-type']?.startsWith('text/event-stream')) stream = true
	})
	await viewport.getByRole('button', { name: label('Load more', '加载更多'), exact: true }).click()
	await expect(rows.first()).toHaveAttribute('aria-setsize', '50')
	assert.ok(boardReads.some((read) => read.page === '2'))
	await viewport.evaluate((node) => { node.scrollTop = 500 })
	await expect.poll(() => viewport.evaluate((node) => node.scrollTop)).toBeGreaterThan(300)
	const open = page.getByRole('button', { name: label('Open Arona panel', '打开阿罗娜浮窗'), exact: true })
	const dock = page.getByRole('dialog', { name: label('Arona panel', '阿罗娜浮窗'), exact: true })
	const turn = async () => (await call(detail)).turns?.at(-1)
	await writeFile(mode, 'hold-board-order')
	await open.click()
	await dock.getByRole('button', { name: label('Conversation history', '对话历史'), exact: true }).click()
	await dock.locator(`.ar-entry a[href*="${chat.id}"]`).click()
	await dock.locator('.ar-composer textarea').fill(`Move fixture card ${target} to the head of project ${project.id} view ${board.id} lane ${lane.id}.`)
	await dock.getByRole('button', { name: label('Send', '发送'), exact: true }).click()
	await dock.getByRole('button', { name: label('Review changes', '查看变更'), exact: true }).click()
	const review = page.getByRole('dialog', { name: label('Review changes', '审核变更'), exact: true })
	await expect(review).toBeVisible()
	const pending = (await turn()).result.pending
	assert.equal(pending.tool, 'reorder_view_tasks')
	assert.deepEqual(JSON.parse(pending.arguments), {
		project_id: project.id, view_id: board.id, bucket_id: lane.id, task_ids: [target],
		after_task_id: 0, before_task_id: orderedBefore[0], order_version: first.order_version,
	})
	assert.equal((await call(orderPath)).order_version, first.order_version)
	const scrollBefore = await viewport.evaluate((node) => node.scrollTop)
	assert.ok(scrollBefore > 300)
	boardReads.length = 0
	await review.getByRole('button', { name: label('Approve', '批准执行'), exact: true }).click()
	await expect(review).toHaveCount(0)
	const receipt = dock.locator('[data-receipt="order"]')
	await expect(receipt).toContainText(label('Task order saved', '已保存任务顺序'))
	await expect(receipt.getByRole('link')).toHaveAttribute('href', `/projects/${project.id}/${board.id}?bucket=${lane.id}`)
	await expect.poll(() => boardReads).toEqual([{ page: '2', filter: `bucket_id = ${lane.id}` }])
	await expect(rows.first()).toHaveAttribute('aria-setsize', '50')
	assert.ok(await initialColumn.evaluate((node) => node.isConnected))
	assert.ok(await initialViewport.evaluate((node) => node.isConnected))
	const scrollAfter = await viewport.evaluate((node) => node.scrollTop)
	assert.ok(Math.abs(scrollAfter - scrollBefore) <= 150, `scroll changed from ${scrollBefore} to ${scrollAfter}`)
	assert.equal((await turn()).status, 'running')
	await page.screenshot({ path: join(evidence, 'board-order-scroll.png') })
	await viewport.evaluate((node) => { node.scrollTop = 0 })
	await expect(firstCard).toHaveAttribute('data-card', String(target))
	const reordered = [target, ...orderedBefore.slice(0, -1)]
	assert.deepEqual((await call(orderPath)).items.map(({ id }) => id), reordered.slice(0, 25))
	assert.deepEqual((await call(orderPath + '&page=2')).items.map(({ id }) => id), reordered.slice(25, 50))
	assert.deepEqual(await listOrder(), listBefore)
	await writeFile(mode, 'release-board-order')
	await expect(dock.getByText(final, { exact: true })).toBeVisible()
	assert.deepEqual(boardReads, [{ page: '2', filter: `bucket_id = ${lane.id}` }])
	assert.equal(navigations, 0)
	assert.equal(stream, true)
	assert.deepEqual(issues, [])
	await dock.getByRole('button', { name: label('Minimize', '最小化'), exact: true }).click()
	await page.reload({ waitUntil: 'domcontentloaded' })
	await expect(rows.first()).toHaveAttribute('aria-setsize', '25')
	await expect(firstCard).toHaveAttribute('data-card', String(target))
	console.log(
		'PASS real Rust board order approval retains two loaded pages, column and scroll, and leaves list ordering intact',
		engine,
		width,
	)
} catch (error) {
	await page.screenshot({ path: join(evidence, 'board-order-failure.png') })
	throw error
} finally {
	await writeFile(mode, 'release-board-order')
	await context.close()
	await browser.close()
}
