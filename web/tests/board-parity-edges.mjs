import assert from 'node:assert/strict'
import { join } from 'node:path'
import { chromium, expect } from '@playwright/test'

const {
	LAB_ORIGIN: base, LAB_DATABASE: database, APP_EVIDENCE: folder,
	APP_VERSION: version, BOARD_EDGES_CASE: scenario, BOARD_FIXTURE: raw, SYNTHETIC_LAB_LOGIN: password,
} = process.env
assert.match(base, /^http:\/\/127\.0\.0\.1:[1-9]\d+$/)
assert.match(database, /^rehearsal_[0-9a-f]{12}_b$/)
assert(password && !process.env.DATABASE_URL)
const fixture = JSON.parse(raw)
const legacy = version === 'legacy'
const api = base + '/api/v2'
const browser = await chromium.launch({ executablePath: process.env.BROWSER_PATH })
const outside = []

async function actor(width) {
	const phone = width < 500
	const ctx = await browser.newContext({ viewport: { width, height: 900 }, hasTouch: phone, isMobile: phone, serviceWorkers: 'block' })
	await ctx.route('**/*', (route) => {
		if (new URL(route.request().url()).origin === base) return route.continue()
		outside.push('outbound browser request')
		return route.abort()
	})
	const login = await ctx.request.post(api + '/login', { data: { username: 'reader', password } })
	assert.equal(login.status(), 200)
	const { token } = await login.json()
	const read = async (path, status = 200) => {
		const response = await ctx.request.get(api + path, { headers: { Authorization: 'Bearer ' + token } })
		assert.equal(response.status(), status, path)
		return response.json()
	}
	const { id } = await read('/user')
	const page = await ctx.newPage()
	await page.addInitScript(({ base, token, id }) => {
		localStorage.setItem('API_URL', base)
		if (token) localStorage.setItem('token', token)
		for (const hint of ['auto', 'en', 'zh-CN']) localStorage.setItem('astering.ui.person.' + id + '.lang.' + hint, 'en')
	}, { base, token: legacy ? token : '', id })
	const press = (locator) => phone ? locator.tap() : locator.click()
	async function ready(target) {
		const reload = page.getByRole('button', { name: /Reload (this )?page|重新加载/ })
		const retry = reload.or(page.locator('.kanban-view > .load-error').getByRole('button', { name: /^(Retry|重试)$/ })).filter({ visible: true }).first()
		await expect(target.or(retry).filter({ visible: true }).first()).toBeVisible()
		if (await retry.isVisible()) {
			console.log(version, width, 'used the startup reload control once')
			await press(retry)
		}
		await expect(target).toBeVisible()
	}
	async function open(path, target) {
		await page.goto(base + path)
		await ready(target)
	}
	const shot = (name) => page.screenshot({ path: join(folder, name + '-' + width + '.png') })
	return { ctx, page, read, press, open, ready, shot }
}

const listPath = `/projects/${fixture.project}/${fixture.list_view}`
const detail = (page) => legacy ? page.locator('.task-view') : page.getByRole('dialog', { name: 'Task details', exact: true })
const taskLink = (page, id, label) => legacy
	? page.locator('.tasks').getByText(label, { exact: true })
	: page.locator(`[data-open="${id}"]`)

async function listBoundary() {
	const { ctx, page, press, open, read, shot } = await actor(1440)
	const row = taskLink(page, fixture.first, 'Survey record 01')
	const heading = page.getByText('Survey list', { exact: true }).first()
	await open(listPath + '?page=1', heading)
	const coloredRail = legacy
		? page.locator('.menu-list .list-menu-link').filter({ hasText: 'Survey list' }).locator('.color-bubble')
		: page.locator(`[data-rail-row="${fixture.project}"] .swatch`)
	if (!legacy) {
		const rail = page.getByRole('button', { name: 'Toggle sidebar', exact: true })
		if (await rail.getAttribute('aria-expanded') === 'false') await press(rail)
	}
	await expect(coloredRail).toHaveCSS('background-color', 'rgb(0, 219, 96)')
	const list = page.locator(legacy ? '.list-view .tasks' : '[data-view-kind="list"] .list, main .list').last()
	await expect(list).toBeVisible()
	assert.equal(await list.evaluate((area) => [area, ...area.querySelectorAll('*')].some((element) => {
		const style = getComputedStyle(element)
		return [style.backgroundColor, style.borderInlineStartColor, style.color].includes('rgb(0, 219, 96)')
	})), false)
	await shot('list-navigation-color')
	const previous = legacy ? page.locator('.pagination-previous') : page.getByRole('button', { name: 'Previous page', exact: true })
	const next = legacy ? page.getByRole('link', { name: 'Goto page 2', exact: true }) : page.getByRole('button', { name: 'Next page', exact: true })
	assert(legacy ? await previous.getAttribute('aria-disabled') === 'true' : await previous.isDisabled())
	const reads = []
	page.on('request', (req) => {
		const url = new URL(req.url())
		if (url.pathname === `/api/v2${listPath.replace(/\/(\d+)$/, '/views/$1')}/tasks`) reads.push(url.searchParams.get('page'))
	})
	const before = page.url()
	await previous.click({ force: true })
	assert.equal(page.url(), before)
	assert.equal(reads.length, 0)
	await press(next)
	await expect(page).toHaveURL(/[?&]page=2/)
	await expect(taskLink(page, fixture.last, 'Survey record 55')).toBeVisible()
	await expect(row).toHaveCount(0)
	const missing = 2147483000
	await read('/projects/' + missing, legacy ? 404 : 403)
	await open('/projects/' + missing + '/' + fixture.list_view,
		page.getByText(legacy ? "This project doesn't exist or you no longer have access to it." : 'Page not found or unavailable for this account.', { exact: true }))
	const returnLink = legacy
		? page.getByRole('link', { name: 'Go to all projects', exact: true })
		: page.locator('main').getByRole('link', { name: /Projects/ })
	await shot('list-missing-project')
	await press(returnLink)
	await expect(page).toHaveURL(/\/projects$/)
	await ctx.close()
	console.log(version, 'list color stays in navigation, first page never moves below 1, missing project can return to catalogue')
}

async function columnPicker() {
	const width = legacy ? 1440 : 390
	const { ctx, page, read, press, open, shot } = await actor(width)
	const { board, view, member_task: item, current, origin_column: origin, destination, destination_title: title } = fixture
	const listProject = await read('/projects/' + fixture.project)
	assert(listProject.views.every((record) => record.view_kind !== 'kanban'))
	const listItem = taskLink(page, fixture.first, 'Survey record 01')
	await open(listPath, listItem)
	await press(listItem)
	await expect(detail(page)).toBeVisible()
	const picker = (root) => legacy ? root.locator('.subtitle .bucket-name') : root.getByRole('combobox', { name: 'Column', exact: true })
	await expect(picker(detail(page))).toHaveCount(0)
	await shot('column-no-board')
	const card = taskLink(page, item, 'Align the whole team')
	await open(`/projects/${board}/${view}`, card)
	await press(card)
	const drawer = detail(page)
	const remove = legacy ? drawer.locator('.assignees .remove-assignee') : drawer.getByRole('button', { name: /^Unassign witness\d+$/ })
	await expect(remove).toHaveCount(12)
	const column = picker(drawer)
	const memberships = async () => (await read(`/projects/${board}/views/${view}/buckets/tasks`)).items
		.filter((lane) => lane.tasks?.some((task) => task.id === item)).map((lane) => lane.id)
	const observedWrites = []
	page.on('request', (req) => { if (!['GET', 'HEAD', 'OPTIONS'].includes(req.method())) observedWrites.push(req.method()) })
	assert.deepEqual(await memberships(), [current])
	if (legacy) {
		await expect(column).toContainText(origin)
		await press(column)
		const menu = drawer.locator('.subtitle .dropdown-menu')
		await expect(menu).toBeVisible()
		await shot('column-over-members')
		const bounds = await menu.boundingBox()
		const points = []
		for (const button of await remove.all()) {
			const box = await button.boundingBox()
			const x = box.x + box.width / 2
			const y = box.y + box.height / 2
			if (x > bounds.x && x < bounds.x + bounds.width && y > bounds.y && y < bounds.y + bounds.height) points.push({ x, y })
		}
		assert(points.length > 0, 'Legacy fixture must physically overlap the menu and assignee removal controls')
		assert(await page.evaluate((points) => points.every(({ x, y }) => document.elementFromPoint(x, y)?.closest('.dropdown-menu')), points))
		await press(menu.getByText(title, { exact: true }))
		await expect(menu).toBeHidden()
		await expect(column).toContainText(title)
	} else {
		await expect(column).toHaveValue(String(current))
		await column.focus()
		await column.press('Home')
		await expect(column).toBeFocused()
		await column.selectOption(String(destination))
		assert.deepEqual(observedWrites, [])
		await expect(remove).toHaveCount(12)
		assert.deepEqual(await memberships(), [current])
		await shot('column-confirmation-over-members')
		await column.press('Tab')
		const move = drawer.getByRole('button', { name: 'Move task', exact: true })
		await expect(move).toBeFocused()
		await move.press('Enter')
		await expect(drawer.locator('.where')).toHaveText(title)
		await expect(column).toHaveValue(String(destination))
		assert.deepEqual(observedWrites, ['PUT'])
	}
	assert.deepEqual(await memberships(), [destination])
	assert.equal((await read('/tasks/' + item)).assignees.length, 12)
	await expect(legacy ? drawer.locator('.button--mark-done') : drawer.getByRole('button', { name: 'Mark complete', exact: true })).toBeVisible()
	await expect(drawer.getByRole('button', { name: legacy ? 'Set Due Date' : 'Due date', exact: true })).toBeVisible()
	await shot('column-after-move')
	await ctx.close()
	console.log(version, width, 'no picker with no Kanban view, verified assignees and action controls after a real move')
}

async function filteredDeletion(width) {
	const { ctx, page, read, press, open, ready, shot } = await actor(width)
	const { project, view, lane, tasks: [removed, kept, excluded] } = fixture[width]
	const board = `/projects/${project}/${view}?s=Ferry#main-content`
	const columns = page.locator(legacy ? '.kanban .bucket[data-bucket-id]' : '[data-lane]')
	const row = (task) => taskLink(page, task.id, task.title)
	const endpoint = '/tasks/' + removed.id
	const dialog = detail(page)
	async function locate() {
		if (width >= 500) return
		if (legacy) await page.getByRole('combobox', { name: /^(Jump to column|跳转到栏目)$/ }).selectOption(String(lane))
		else await press(page.locator(`[data-station="${lane}"]`))
	}
	try {
		await open(board, columns.first())
		await expect(columns).toHaveCount(5)
		await locate()
		await expect(row(removed)).toBeInViewport()
		await expect(row(kept)).toBeVisible()
		await expect(row(excluded)).toHaveCount(0)
		await press(row(removed))
		await expect(dialog).toBeVisible()
		const remove = legacy
			? dialog.locator('.action-buttons').getByRole('button', { name: 'Delete', exact: true })
			: dialog.getByRole('button', { name: 'Delete task', exact: true })
		await press(remove)
		const confirm = page.getByRole('dialog', { name: legacy ? 'Delete this task' : 'Delete this task?', exact: true })
		await expect(confirm).toBeVisible()
		await press(confirm.getByRole('button', { name: 'Cancel', exact: true }))
		await expect(confirm).toHaveCount(0)
		assert.equal((await read(endpoint)).id, removed.id)
		await press(remove)
		await expect(confirm).toBeVisible()
		const replies = []
		page.on('response', (response) => {
			if (new URL(response.url()).pathname === '/api/v2' + endpoint && response.request().method() === 'DELETE')
				replies.push(response.status())
		})
		await press(confirm.getByRole('button', { name: 'Delete task', exact: true }))
		await expect.poll(() => replies).toEqual([204])
		await expect(dialog).toHaveCount(0)
		await expect(page).toHaveURL(base + board)
		await expect(columns).toHaveCount(5)
		await expect(row(removed)).toHaveCount(0)
		await expect(row(excluded)).toHaveCount(0)
		await read(endpoint, 404)
		assert.equal((await read('/tasks/' + kept.id)).title, kept.title)
		assert.equal((await read('/tasks/' + excluded.id)).title, excluded.title)
		await shot('filtered-board-after-deletion')
		await page.reload()
		await expect(page).toHaveURL(base + board)
		await ready(columns.first())
		await expect(columns).toHaveCount(5)
		await locate()
		await expect(row(kept)).toBeVisible()
		await expect(row(removed)).toHaveCount(0)
		await page.goBack()
		await expect(page).toHaveURL(base + board)
		await ready(columns.first())
		await expect(columns).toHaveCount(5)
		await expect(dialog).toHaveCount(0)
		await expect(row(removed)).toHaveCount(0)
		assert.deepEqual(replies, [204])
		console.log(version, width, 'cancel preserved task, actual single 204 kept filtered board URL on return/reload/back, other tasks persisted')
	} finally {
		await ctx.close()
	}
}

try {
	if (scenario === 'deletion') {
		for (const width of [1440, 390]) await filteredDeletion(width)
	} else {
		if (scenario !== 'columns') await listBoundary()
		if (scenario !== 'list') await columnPicker()
	}
	assert.deepEqual(outside, [])
} finally {
	await browser.close()
}
