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

async function actor(width, username = 'reader') {
	const phone = width < 500
	const ctx = await browser.newContext({ viewport: { width, height: 900 }, hasTouch: phone, isMobile: phone, serviceWorkers: 'block' })
	await ctx.route('**/*', (route) => {
		if (new URL(route.request().url()).origin === base) return route.continue()
		outside.push('outbound browser request')
		return route.abort()
	})
	const login = await ctx.request.post(api + '/login', { data: { username, password } })
	assert.equal(login.status(), 200)
	const { token } = await login.json()
	const call = async (path, { method = 'GET', data, status = 200 } = {}) => {
		const response = await ctx.request.fetch(api + path, { method, data, headers: { Authorization: 'Bearer ' + token } })
		assert.equal(response.status(), status, path)
		if (status !== 204) return response.json()
	}
	const read = (path, status = 200) => call(path, { status })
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
	return { ctx, page, read, call, press, open, ready, shot }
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
	const { project, view, lane, tasks: [removed, kept, excluded, lower] } = fixture[width]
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
		const exactPriority = 'priority >= 4'
		const rule = `/projects/${project}/${view}?${new URLSearchParams({ filter: exactPriority })}#main-content`
		const reads = []
		const ruleWrites = []
		page.on('request', (request) => {
			const url = new URL(request.url())
			if (/^\/api\/v2\/(projects|tasks|views)(\/|$)/.test(url.pathname)
				&& ['POST', 'PUT', 'PATCH', 'DELETE'].includes(request.method()))
				ruleWrites.push(request.method() + ' ' + url.pathname)
			if (url.pathname !== `/api/v2/projects/${project}/views/${view}/buckets/tasks`) return
			if (request.method() === 'GET') reads.push(url.searchParams.get('filter'))
		})
		await open(rule, columns.first())
		await expect(page).toHaveURL(base + rule)
		if (width === 1440) {
			const toggle = legacy ? page.locator('.project-kanban .filter-container .base-button') : page.getByRole('button', { name: 'Filter', exact: true })
			await expect(toggle).toBeVisible()
		}
		await locate()
		await expect(row(kept)).toBeVisible()
		await expect(row(excluded)).toBeVisible()
		await expect(row(lower)).toHaveCount(0)
		await expect(row(removed)).toHaveCount(0)
		assert(reads.includes(exactPriority))
		assert.deepEqual(ruleWrites, [])
		assert.deepEqual(replies, [204])
		await shot('old-priority-query-after-reload')
		console.log(version, width, 'old named filter requested the exact rule; two high-priority cards visible, lower priority card filtered out')
	} finally {
		await ctx.close()
	}
}

async function crossProjectMove(width) {
	const { ctx, page, read, press, open, ready, shot } = await actor(width)
	const { source, current, target, destination, name, task, siblings } = fixture[width]
	const sourceBoard = `/projects/${source}/${current}`
	const targetBoard = `/projects/${target}/${destination}`
	const columns = page.locator(legacy ? '.kanban .bucket[data-bucket-id]' : '[data-lane]')
	const card = taskLink(page, task.id, task.title)
	const dialog = detail(page)
	const endpoint = '/tasks/' + task.id
	const replies = []
	const writes = []
	const boardsRead = async (project, view) => (await read(`/projects/${project}/views/${view}/buckets/tasks`)).items
		.flatMap((lane) => (lane.tasks ?? []).map((item) => item.id))
	page.on('request', (request) => {
		const url = new URL(request.url())
		if (url.pathname === '/api/v2' + endpoint && ['POST', 'PATCH', 'PUT', 'DELETE'].includes(request.method()))
			writes.push(request.method())
	})
	page.on('response', (response) => {
		const url = new URL(response.url())
		if (url.pathname === '/api/v2' + endpoint && ['POST', 'PATCH', 'PUT', 'DELETE'].includes(response.request().method()))
			replies.push(response.status())
	})
	try {
		await open(sourceBoard, card)
		await expect(columns).toHaveCount(5)
		await expect(card).toBeInViewport()
		const originalIds = await boardsRead(source, current)
		assert.deepEqual(new Set(originalIds), new Set([task.id, ...siblings.map((item) => item.id)]))
		await press(card)
		await expect(dialog).toBeVisible()
		if (legacy) {
			await press(dialog.locator('.action-buttons .button').filter({ hasText: /^Move$/ }))
			const input = dialog.locator('.details .multiselect.control .input-wrapper input')
			await press(input)
			await input.pressSequentially(name)
			const option = dialog.locator('.details .multiselect.control .search-results > *').filter({ hasText: name })
			await expect(option).toHaveCount(1)
			assert.deepEqual(writes, [])
			await shot('move-project-choice')
			await press(option)
			await expect(page.locator('.global-notification')).toContainText('Success')
			await page.goBack()
		} else {
			await press(dialog.getByRole('button', { name: 'Move to project', exact: true }))
			const chooser = page.getByRole('dialog', { name: 'Move to project', exact: true })
			await chooser.getByRole('searchbox', { name: 'Find destination' }).fill(name)
			const option = chooser.getByRole('radio', { name: new RegExp(name) })
			await expect(option).toHaveCount(1)
			await option.check()
			await expect(chooser.getByRole('status')).toContainText('#' + target)
			assert.deepEqual(writes, [])
			await shot('move-project-choice')
			await press(chooser.getByRole('button', { name: 'Move task', exact: true }))
		}
		await expect(page).toHaveURL(base + sourceBoard)
		await ready(columns.first())
		await expect(columns).toHaveCount(5)
		await expect(dialog).toHaveCount(0)
		await expect(columns.getByText(task.title, { exact: true })).toHaveCount(0)
		await expect.poll(() => replies).toEqual([200])
		assert.equal(writes.length, 1)
		assert.deepEqual(new Set(await boardsRead(source, current)), new Set(siblings.map((item) => item.id)))
		assert.deepEqual(await boardsRead(target, destination), [task.id])
		const moved = await read(endpoint)
		assert.equal(moved.id, task.id)
		assert.equal(moved.project_id, target)
		assert.equal(moved.title, task.title)
		assert.equal(moved.is_favorite, true)
		assert.equal(moved.done, false)
		await shot('move-project-source-clean')
		await page.reload()
		await ready(columns.first())
		await expect(columns).toHaveCount(5)
		await expect(card).toHaveCount(0)
		await open(targetBoard, card)
		await expect(card).toBeInViewport()
		await page.reload()
		await ready(card)
		await shot('move-project-destination-reloaded')
		assert.equal(writes.length, 1)
		console.log(version, width, 'one genuine cross-project move, source five lanes clean, all five unrelated cards unchanged, same task/favorite state visible at destination after reload')
	} finally {
		await ctx.close()
	}
}

async function filteredMove() {
	const owner = await actor(390)
	const viewer = await actor(390, 'visitor')
	const { page, read, call, press, open, ready, shot } = owner
	const { project, view, source, destination, tasks: [moving, keeper, low, other] } = fixture
	const projectPath = '/projects/' + project
	const buckets = projectPath + '/views/' + view + '/buckets'
	const query = new URLSearchParams({ s: 'Ferry', filter: 'priority >= 4' })
	const board = projectPath + '/' + view + '?' + query + '#main-content'
	const endpoint = '/tasks/' + moving.id
	const row = (page, task) => taskLink(page, task.id, task.title)
	const card = row(page, moving)
	const dialog = detail(page)
	const picker = (root) => legacy
		? root.locator('.subtitle .bucket-name')
		: root.getByRole('combobox', { name: 'Column', exact: true })
	const moveButton = (root) => root.getByRole('button', { name: 'Move task', exact: true })
	const writes = []
	page.on('request', (request) => {
		const path = new URL(request.url()).pathname
		if (path.startsWith('/api/v2' + buckets) && request.method() !== 'GET') writes.push([request.method(), path])
	})
	const memberships = async () => (await read(buckets + '/tasks')).items
		.filter((lane) => lane.tasks?.some(({ id }) => id === moving.id)).map(({ id }) => id)
	async function locate(user, id) {
		if (legacy) await user.page.getByRole('combobox', { name: /Jump to column/ }).selectOption(String(id))
		else await user.press(user.page.locator(`[data-station="${id}"]`))
	}
	async function close(user) {
		const drawer = detail(user.page)
		if (legacy) await user.press(drawer.locator('.task-properties .close'))
		else await user.press(drawer.getByRole('button', { name: 'Close', exact: true }))
		await expect(drawer).toHaveCount(0)
		if (!legacy) await expect(user.page).toHaveURL(base + board)
		else {
			const current = new URL(user.page.url())
			assert.equal(current.pathname, projectPath + '/' + view)
			for (const [name, value] of query) assert.equal(current.searchParams.get(name), value)
		}
	}
	try {
		await open(board, card)
		await expect(row(page, keeper)).toBeVisible()
		await expect(row(page, low)).toHaveCount(0)
		await expect(row(page, other)).toHaveCount(0)
		await expect(card).toBeInViewport()
		await page.evaluate(() => (window.filteredMoveDocument = true))
		await press(card)
		const column = picker(dialog)
		if (legacy) {
			await expect(column).toContainText(source.title)
			await press(column)
			await press(dialog.locator('.subtitle .dropdown-menu').getByText(destination.title, { exact: true }))
			await expect(column).toContainText(destination.title)
		} else {
			await expect(column).toHaveValue(String(source.id))
			await column.selectOption(String(destination.id))
			assert.deepEqual(writes, [])
			assert.deepEqual(await memberships(), [source.id])
			await press(moveButton(dialog))
			await expect(dialog.locator('.where')).toHaveText(destination.title)
		}
		await expect.poll(memberships).toEqual([destination.id])
		assert.deepEqual(writes, [['PUT', '/api/v2' + buckets + '/' + destination.id + '/tasks']])
		await shot('filtered-board-move-applied')
		await close(owner)
		if (legacy) await locate(owner, destination.id)
		else {
			try {
				await expect(card).toBeFocused()
			} catch (error) {
				console.error('Return focus', await card.evaluate((card) => ({
					destination: card.closest('[data-lane]')?.getAttribute('data-lane'),
					focused: document.activeElement?.outerHTML.slice(0, 180),
					activeStation: document.querySelector('[data-station][aria-current=true]')?.getAttribute('data-station'),
				})))
				await shot('filtered-board-return-unfocused')
				throw error
			}
		}
		await expect(card).toBeInViewport()
		await press(card)
		await expect(picker(dialog)).toBeVisible()
		if (legacy) await expect(picker(dialog)).toContainText(destination.title)
		else await expect(picker(dialog)).toHaveValue(String(destination.id))
		await close(owner)
		assert.equal(await page.evaluate(() => window.filteredMoveDocument), true)
		await expect(row(page, low)).toHaveCount(0)
		await expect(row(page, other)).toHaveCount(0)
		assert.equal((await read(endpoint)).done, false)
		assert.equal(writes.length, 1)

		const viewerCard = row(viewer.page, moving)
		await viewer.open(board, row(viewer.page, keeper))
		if (legacy) await viewerCard.scrollIntoViewIfNeeded()
		else await locate(viewer, destination.id)
		await viewer.press(viewerCard)
		await expect(detail(viewer.page)).toBeVisible()
		const viewerPicker = picker(detail(viewer.page))
		if (!legacy) await expect(viewerPicker).toHaveCount(0)
		else await expect(detail(viewer.page).locator('.subtitle .dropdown-menu')).toBeHidden()
		const deniedMove = legacy
			? { task_id: moving.id, bucket_id: source.id, project_view_id: view }
			: { task_id: moving.id, from_bucket_id: destination.id }
		await viewer.call(buckets + '/' + source.id + '/tasks', {
			method: 'PUT', data: deniedMove, status: 403,
		})
		assert.deepEqual(await memberships(), [destination.id])
		await close(viewer)
		await call(projectPath + '/users/visitor', { method: 'DELETE', status: 204 })
		await viewer.read(endpoint, 403)
		const denied = viewer.page.waitForResponse((response) => {
			const path = new URL(response.url()).pathname
			if (!legacy) return path === '/api/v2/projects' && response.status() === 200
			return (path === '/api/v2' + projectPath || path.startsWith('/api/v2' + buckets)) &&
				[403, 404].includes(response.status())
		})
		await viewer.page.reload()
		const scoped = await denied
		if (!legacy) {
			const rows = await scoped.json()
			assert.ok((Array.isArray(rows) ? rows : rows.items).every((item) => item.id !== project))
			await expect(viewer.page.getByText('Page not found or unavailable for this account.', { exact: true })).toBeVisible()
		}
		await expect(viewerCard).toHaveCount(0)
		assert.equal(writes.length, 1)
		await ready(card)
		await shot('filtered-board-move-returned')
		if (!legacy) {
			const withoutFragment = board.split('#')[0]
			await open(withoutFragment, row(page, keeper))
			await locate(owner, destination.id)
			await press(card)
			await expect(dialog).toBeVisible()
			await page.keyboard.press('Escape')
			await expect(page).toHaveURL(base + withoutFragment)
			await expect(card).toBeFocused()
			assert.equal(writes.length, 1)
		}
		console.log(version, '390 board search + priority retained through real column move, task reopen, read-only rejection and revocation PASS')
	} finally {
		await owner.ctx.close()
		await viewer.ctx.close()
	}
}

try {
	if (scenario === 'deletion') {
		for (const width of [1440, 390]) await filteredDeletion(width)
	} else if (scenario === 'project-move') {
		for (const width of [1440, 390]) await crossProjectMove(width)
	} else if (scenario === 'filtered-move') {
		await filteredMove()
	} else {
		if (scenario !== 'columns') await listBoundary()
		if (scenario !== 'list') await columnPicker()
	}
	assert.deepEqual(outside, [])
} finally {
	await browser.close()
}
