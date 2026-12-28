import assert from 'node:assert/strict'
import { join } from 'node:path'
import { chromium, expect } from '@playwright/test'

const {
	LAB_ORIGIN: base, LAB_DATABASE: database, APP_EVIDENCE: folder,
	APP_VERSION: version, BOARD_FIXTURE: raw, BOARD_LANE_CASE: scenario, SYNTHETIC_LAB_LOGIN: password,
} = process.env
assert.match(base, /^http:\/\/127\.0\.0\.1:[1-9]\d+$/)
assert.match(database, /^rehearsal_[0-9a-f]{12}_b$/)
assert(password && !process.env.DATABASE_URL)
const fixtures = JSON.parse(raw)
const legacy = version === 'legacy'
const browser = await chromium.launch({ executablePath: process.env.BROWSER_PATH })

async function actor(width, username) {
	const { project, view, first } = fixtures[width]
	const pagePath = `/projects/${project}/${view}`
	const phone = width < 500
	const context = await browser.newContext({
		viewport: { width, height: 844 }, isMobile: phone, hasTouch: phone,
		serviceWorkers: 'block', reducedMotion: 'reduce',
	})
	await context.route('**/*', (route) => new URL(route.request().url()).origin === base ? route.continue() : route.abort())
	const login = await context.request.post(base + '/api/v2/login', { data: { username, password } })
	assert.equal(login.status(), 200)
	const { token } = await login.json()
	const api = (path, method = 'GET', data) => context.request.fetch(base + path, {
		method, data, headers: { Authorization: 'Bearer ' + token },
	})
	const get = async (path) => {
		const response = await api(path)
		assert.equal(response.status(), 200, path)
		return response.json()
	}
	const { id } = await get('/api/v2/user')
	const page = await context.newPage()
	await page.addInitScript(({ base, token, id, lang }) => {
		localStorage.setItem('API_URL', base)
		if (token) localStorage.setItem('token', token)
		for (const hint of ['auto', 'en', 'zh-CN']) localStorage.setItem('astering.ui.person.' + id + '.lang.' + hint, lang)
	}, { base, token: legacy ? token : '', id, lang: width === 320 ? 'zh-CN' : 'en' })
	const press = (locator) => phone ? locator.tap() : locator.click()
	const shot = (name) => page.screenshot({ path: join(folder, name + '-' + width + '.png') })
	const lane = (id) => legacy
		? page.locator(`.kanban .bucket[data-bucket-id="${id}"]`)
		: page.locator(`[data-lane="${id}"]`)
	const lanes = legacy ? page.locator('.kanban .bucket[data-bucket-id]') : page.locator('[data-lane]')
	const cards = (id) => lane(id).locator(legacy ? '.task' : '[data-card]')
	const options = (id) => lane(id).getByRole('button', { name: legacy ? /^(Bucket options|分组选项)$/ : /^(Edit column|编辑栏目) ·/ })
	async function jump(id) {
		if (phone && legacy) await page.getByRole('combobox', { name: /^(Jump to column|跳转到栏目)$/ }).selectOption(String(id))
		else if (!legacy) await press(page.locator(`[data-station="${id}"]`))
		else await lane(id).scrollIntoViewIfNeeded()
		await expect(lane(id)).toBeInViewport()
	}
	async function ready() {
		const reload = page.getByRole('button', { name: /Reload (this )?page/ })
		const retry = legacy ? page.locator('.kanban-view > .load-error').getByRole('button', { name: 'Retry' }) : reload
		await expect(lane(first).or(reload).or(retry).filter({ visible: true }).first()).toBeVisible()
		const unavailable = reload.or(retry).filter({ visible: true }).first()
		if (await unavailable.isVisible()) {
			console.log(version, width, 'used the visible board load recovery once')
			await press(unavailable)
		}
		await expect(lane(first)).toBeVisible()
	}
	async function go() {
		await page.goto(base + pagePath)
		await ready()
	}
	return { context, page, phone, api, get, press, shot, lane, lanes, cards, options, jump, go, ready }
}

async function lifecycle(width) {
	const { project, view, first } = fixtures[width]
	const bucketsPath = `/api/v2/projects/${project}/views/${view}/buckets`
	const boardPath = bucketsPath + '/tasks'
	const a = await actor(width, 'reader')
	const { context, page, phone, api, get, press, shot, lane, lanes, cards, options, jump } = a
	const writes = []
	let denied = false
	let failures = 0
	let sixth
	await page.route((url) => url.pathname === boardPath, async (route) => {
		if (!denied || route.request().method() !== 'GET') return route.continue()
		failures++
		return route.fulfill({ status: 403, json: { detail: 'Column refresh denied once for this routine' } })
	})
	await page.route((url) => url.pathname === bucketsPath || url.pathname === `${bucketsPath}/${sixth}`, (route) => {
		const method = route.request().method()
		if (method !== 'GET') writes.push(method === 'DELETE' ? { method } : { method, body: route.request().postDataJSON() })
		return route.continue()
	})
	try {
		await a.go()
		await expect(lanes).toHaveCount(5)
		if (phone) {
			if (legacy) {
				await expect(cards(first)).toHaveCount(25)
				await lane(first).locator('.tasks').evaluate((node) => (node.scrollTop = node.scrollHeight))
				await expect(cards(first)).toHaveCount(31)
			} else {
				await expect(lane(first).getByText(/25\/31/)).toBeVisible()
				await press(lane(first).getByRole('button', { name: 'Load more', exact: true }))
				await expect(lane(first).locator('[aria-setsize="31"]').first()).toBeVisible()
				await lane(first).locator('[data-viewport]').evaluate((node) => (node.scrollTop = node.scrollHeight))
			}
			await expect(lane(first).getByText('First lane entry 31', { exact: true })).toBeVisible()
			await shot('first-column-loaded')
		}
		const title = `Sixth column ${width}`
		const renamed = `Renamed sixth column ${width}`
		const create = legacy
			? phone ? page.locator('.kanban-column-navigation').getByRole('button', { name: 'Create a bucket', exact: true }) : page.locator('.kanban .bucket.new-bucket .button')
			: page.getByRole('button', { name: 'New column', exact: true }).filter({ visible: true }).first()
		await press(create)
		const createDialog = page.getByRole('dialog', { name: 'New column', exact: true })
		const titleInput = legacy ? page.locator('.new-bucket input.input') : createDialog.getByRole('textbox', { name: 'Column title' })
		await titleInput.fill(title)
		if (legacy && !phone) await titleInput.press('Enter')
		else await press(legacy ? page.locator('.new-bucket form button[type="submit"]') : createDialog.getByRole('button', { name: 'Save', exact: true }))
		await expect(lanes).toHaveCount(6)
		const { items } = await get(bucketsPath)
		assert.equal(items.length, 6)
		sixth = items.find((item) => item.title === title)?.id
		assert(sixth)
		await jump(sixth)
		const edit = page.getByRole('dialog', { name: 'Edit column', exact: true })
		const editTitle = lane(sixth).locator('.bucket-header .title')
		if (legacy) {
			await press(options(sixth))
			const menu = lane(sixth).locator('.dropdown.options .dropdown-menu')
			await press(menu.getByText('Limit: Not Set', { exact: false }))
			await menu.locator('.field input.input').fill('3')
			await press(menu.locator('.field .control .button'))
		} else {
			await press(options(sixth))
			await edit.getByRole('spinbutton', { name: 'Limit', exact: false }).fill('3')
			await press(edit.getByRole('button', { name: 'Save', exact: true }))
		}
		await expect(lane(sixth).locator(legacy ? 'span.limit' : '.count')).toContainText('/3')
		if (legacy) {
			await press(editTitle)
			await editTitle.fill(renamed)
			await editTitle.press('Enter')
		} else {
			await press(options(sixth))
			await edit.getByRole('textbox', { name: 'Column title' }).fill(renamed)
			await press(edit.getByRole('button', { name: 'Save', exact: true }))
		}
		const heading = lane(sixth).locator('h2').getByText(renamed, { exact: true })
		await expect(heading).toBeVisible()
		await expect.poll(async () => {
			const stored = (await get(bucketsPath)).items.find(({ id }) => id === sixth)
			return [stored?.title, stored?.limit]
		}).toEqual([renamed, 3])
		assert.deepEqual(writes.map(({ method }) => method), ['POST', 'PUT', 'PUT'])
		assert.equal(writes[1].body.limit, 3)
		assert.equal(writes[2].body.title, renamed)
		await page.reload()
		await a.ready()
		await expect(lanes).toHaveCount(6)
		await jump(sixth)
		await expect(heading).toBeInViewport()
		await expect(lane(sixth).locator(legacy ? 'span.limit' : '.count')).toContainText('/3')
		await shot('sixth-column-renamed')
		const itemTitle = 'Task stays after column removal ' + width
		const taskCreated = await api(`/api/v2/projects/${project}/tasks`, 'POST', { title: itemTitle, bucket_id: sixth })
		assert.equal(taskCreated.status(), 201)
		const task = await taskCreated.json()
		await page.reload()
		await a.ready()
		await expect(lanes).toHaveCount(6)
		await jump(sixth)
		await expect(lane(sixth).getByText(itemTitle, { exact: true })).toBeVisible()
		await press(options(sixth))
		const remove = legacy ? lane(sixth).getByRole('button', { name: 'Delete', exact: true }) : edit.getByRole('button', { name: 'Delete column', exact: true })
		await press(remove)
		const confirm = legacy ? page.getByRole('dialog').getByRole('button', { name: 'Delete bucket', exact: true }) : edit.getByRole('button', { name: 'Confirm deletion', exact: true })
		await expect(confirm).toBeVisible()
		assert.deepEqual(writes.map(({ method }) => method), ['POST', 'PUT', 'PUT'])
		denied = phone
		await press(confirm)
		if (phone) {
			const error = legacy ? page.locator('.kanban-view > .load-error') : page.getByRole('status').filter({ hasText: 'This account does not have access.' })
			await expect(error).toBeVisible()
			await expect(lanes).toHaveCount(0)
			await expect(page.locator(legacy ? '.kanban .task' : '[data-card]')).toHaveCount(0)
			await shot('denied-refresh-private-cards-hidden')
			assert(failures > 0)
			denied = false
			await press(error.getByRole('button', { name: 'Retry', exact: true }))
			await expect(error).toHaveCount(0)
		}
		await expect(lanes).toHaveCount(5)
		const readback = await get(`/api/v2/tasks/${task.id}?expand=buckets`)
		assert.equal(readback.id, task.id)
		assert.equal(readback.title, itemTitle)
		assert.equal(readback.done, false)
		assert.equal(readback.buckets.find((bucket) => bucket.project_view_id === view)?.id, first)
		assert.deepEqual(writes.map(({ method }) => method), ['POST', 'PUT', 'PUT', 'DELETE'])
		await page.reload()
		await a.ready()
		await expect(lanes).toHaveCount(5)
		await expect(lane(sixth)).toHaveCount(0)
		await shot('after-column-removal')
		console.log(version, width, 'column creation, cap, rename, delete, original task fallback, and fresh readback passed', phone ? `after ${failures} denied board load(s)` : '')
	} finally {
		await context.close()
	}
}

async function distantColumn(width) {
	const { project, view, first, second, third, sixth, title, column, task } = fixtures[width]
	const a = await actor(width, 'reader')
	const { context, page, press, shot, lane, lanes, cards, options, jump, get } = a
	const candidate = !legacy
	const zh = width === 320
	const marker = zh ? '触屏按钮添加的任务' : 'Created with the visible mobile button'
	const heading = lane(first).locator('h2')
	const row = cards(first).filter({ hasText: title })
	const link = row.getByRole(candidate ? 'button' : 'link', { name: title, exact: true })
	const mover = row.locator(legacy ? '.kanban-move select' : '[data-move]')
	const board = base + `/projects/${project}/${view}`
	const taskPath = `/api/v2/projects/${project}/tasks`
	const bucketsPath = `/api/v2/projects/${project}/views/${view}/buckets`
	const writes = []
	page.on('request', (request) => {
		const path = new URL(request.url()).pathname
		if (request.method() === 'POST' && [taskPath, bucketsPath].includes(path)) writes.push(path)
	})
	const selected = (id) => legacy
		? expect(page.getByRole('combobox', { name: /^(Jump to column|跳转到栏目)$/ })).toHaveValue(String(id))
		: expect(page.locator(`[data-station="${id}"]`)).toHaveAttribute('aria-current', 'true')
	const foldControl = () => legacy
		? lane(sixth).getByRole('button', { name: /^(Collapse this bucket|折叠此分组)$/ })
		: lane(sixth).locator('[data-fold]')
	const collapsed = () => legacy
		? expect(lane(sixth)).toHaveClass(/is-collapsed/)
		: expect(lane(sixth).locator('[data-fold]')).toHaveAttribute('aria-expanded', 'false')
	const unfolded = () => legacy
		? expect(lane(sixth)).not.toHaveClass(/is-collapsed/)
		: expect(lane(sixth).locator('[data-fold]')).toHaveAttribute('aria-expanded', 'true')
	async function collapse() {
		await jump(sixth)
		if (legacy) await press(options(sixth))
		await press(foldControl())
		await collapsed()
		await jump(first)
	}
	try {
		await a.go()
		await expect(lanes).toHaveCount(6)
		await selected(first)
		const previous = page.getByRole('button', { name: /^(Previous column|上一栏目|上一栏)$/ })
		const next = page.getByRole('button', { name: /^(Next column|下一栏目|下一栏)$/ })
		await expect(previous).toHaveAttribute('aria-disabled', 'true')
		await expect(heading).toContainText(column)
		await expect(link).toHaveText(title)
		for (const text of [heading, link]) {
			assert(await text.evaluate((node) => {
				const style = getComputedStyle(node)
				return node.scrollHeight <= node.clientHeight + 1 && node.scrollWidth <= node.clientWidth + 1 &&
					Number.parseFloat(style.lineHeight) >= Number.parseFloat(style.fontSize)
			}))
		}
		for (const control of [mover, options(first), previous, ...(legacy ? [row.locator('.kanban-task-drag-handle')] : [])]) {
			const box = await control.boundingBox()
			assert(box && box.width >= 43.5 && box.height >= 43.5)
		}
		assert(await mover.evaluate((node) => {
			const rect = node.getBoundingClientRect()
			return node.contains(document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2))
		}))
		assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
		await shot('mobile-distant-titles')
		await press(link)
		await expect(page.getByRole('dialog')).toBeVisible()
		await expect(page).toHaveURL(new RegExp(`/tasks/${task}\\b|[?&]task=${task}(?:&|$)`))
		await page.keyboard.press('Escape')
		await expect(page.getByRole('dialog')).toHaveCount(0)
		await expect(page).toHaveURL(board)
		if (legacy) {
			await expect(cards(first)).toHaveCount(25)
			await lane(first).locator('.tasks').evaluate((node) => (node.scrollTop = node.scrollHeight))
			await expect(cards(first)).toHaveCount(31)
			await lane(first).getByText('Task 31', { exact: true }).scrollIntoViewIfNeeded()
			await expect(lane(first).getByText('Task 31', { exact: true })).toBeInViewport()
			await lane(first).locator('.tasks').evaluate((node) => (node.scrollTop = 0))
		} else {
			await expect(lane(first).getByText(/25\/31/)).toBeVisible()
			const scroll = lane(first).locator('[data-viewport]')
			const more = lane(first).getByRole('button', { name: /^(Load more|加载更多)$/ })
			await scroll.evaluate((node) => (node.scrollTop = node.scrollHeight))
			await expect(more).toBeInViewport()
			await expect.poll(() => more.evaluate((node) => {
				const rect = node.getBoundingClientRect()
				return node.contains(document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2))
			})).toBe(true)
			const hit = await more.boundingBox()
			assert(hit)
			await page.touchscreen.tap(hit.x + hit.width / 2, hit.y + hit.height / 2)
			await expect(page.getByRole('dialog')).toHaveCount(0)
			await expect(lane(first).locator('[aria-setsize="31"]').first()).toBeVisible()
			await scroll.evaluate((node) => (node.scrollTop = node.scrollHeight))
			await expect(lane(first).getByText('Task 31', { exact: true })).toBeInViewport()
			await scroll.evaluate((node) => (node.scrollTop = 0))
		}
		await collapse()
		await jump(sixth)
		await unfolded()
		await collapse()
		if (legacy) await mover.selectOption(String(sixth))
		else {
			await press(mover)
			const picker = page.getByRole('dialog', { name: /^(Move task|移动任务)$/ })
			await press(picker.getByRole('button', { name: /^Final(?: |$)/ }))
		}
		const moved = cards(sixth).filter({ hasText: title })
		await expect(moved).toBeInViewport()
		await unfolded()
		await selected(sixth)
		await expect(next).toHaveAttribute('aria-disabled', 'true')
		const membership = await get(`/api/v2/tasks/${task}?expand=buckets`)
		assert.equal(membership.buckets.find((item) => item.project_view_id === view)?.id, sixth)
		await jump(third)
		await press(previous)
		await selected(second)
		const entry = lane(second)
		await press(entry.getByRole('button', { name: /^(Add a task|添加任务|New task|新建任务)$/ }))
		const draft = entry.getByRole('textbox', { name: /^(Add a task|添加任务|Task title|任务标题)$/ })
		await draft.fill(marker)
		const submitted = page.waitForResponse((response) =>
			response.request().method() === 'POST' && new URL(response.url()).pathname === taskPath)
		const save = legacy ? entry.locator('form button[type="submit"]') : entry.getByRole('button', { name: /^(Add|添加)$/ })
		await expect(save).toBeInViewport()
		await press(save)
		const response = await submitted
		assert.equal(response.status(), 201)
		const created = await response.json()
		assert.equal(created.title, marker)
		await expect(cards(second).filter({ hasText: marker })).toBeVisible()
		const columnName = zh ? '先定位再保存的第七栏' : 'Seventh column verified from a phone'
		const createColumn = legacy
			? page.locator('.kanban-column-navigation').getByRole('button', { name: /^(Create a bucket|新建分组)$/ })
			: page.getByRole('button', { name: /^(New column|新建栏目)$/ }).filter({ visible: true }).first()
		const newColumn = page.getByRole('dialog', { name: /^(New column|新建栏目)$/ })
		const columnInput = legacy ? page.locator('.new-bucket input.input') : newColumn.getByRole('textbox')
		await press(createColumn)
		await columnInput.fill(columnName)
		if (!legacy) await press(newColumn.getByRole('button', { name: /^(Close|关闭)$/ }))
		await jump(first)
		await press(createColumn)
		await expect(columnInput).toHaveValue(columnName)
		assert.deepEqual(writes, [taskPath])
		const columnSave = legacy
			? page.locator('.new-bucket form button[type="submit"]')
			: newColumn.getByRole('button', { name: /^(Save|保存)$/ })
		await expect(columnSave).toBeInViewport()
		await press(columnSave)
		await expect(lanes).toHaveCount(7)
		const savedColumn = (await get(bucketsPath)).items.find((item) => item.title === columnName)
		assert(savedColumn?.id)
		await jump(savedColumn.id)
		await expect(lane(savedColumn.id).locator('h2')).toHaveText(columnName)
		await page.reload()
		await a.ready()
		await jump(second)
		await expect(cards(second).filter({ hasText: marker })).toBeVisible()
		await jump(sixth)
		await expect(moved).toBeInViewport()
		await expect(cards(first).filter({ hasText: title })).toHaveCount(0)
		assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
		await shot('mobile-distant-moved')
		await jump(savedColumn.id)
		await expect(lane(savedColumn.id).locator('h2')).toHaveText(columnName)
		await shot('mobile-column-draft-saved')
		if (!legacy) {
			await press(createColumn)
			await expect(columnInput).toHaveValue('')
			await columnInput.fill(zh ? '取消后不保留' : 'Discard explicitly')
			await press(newColumn.getByRole('button', { name: /^(Cancel|取消)$/ }))
			await press(createColumn)
			await expect(columnInput).toHaveValue('')
			await columnInput.fill(zh ? '重载后不保留' : 'Keep only in this document')
			await page.keyboard.press('Escape')
			await press(createColumn)
			await expect(columnInput).toHaveValue(zh ? '重载后不保留' : 'Keep only in this document')
			await page.reload()
			await a.ready()
			await press(createColumn)
			await expect(columnInput).toHaveValue('')
		}
		assert.deepEqual(writes, [taskPath, bucketsPath])
		console.log(version, width, 'complete titles, hittable controls, 25 to 31 cards, distant folded lane reopened, visible saves created one task and one retained column draft; all persisted')
	} finally {
		await context.close()
	}
}

async function readonly() {
	const { project, view, first, sixth, title, column } = fixtures[390]
	const count = sixth ? 6 : 5
	const bucketsPath = `/api/v2/projects/${project}/views/${view}/buckets`
	const a = await actor(390, 'editor')
	try {
		await a.go()
		await expect(a.lanes).toHaveCount(count)
		if (sixth) {
			await expect(a.lane(first).locator('h2')).toContainText(column)
			await expect(a.cards(first).getByText(title, { exact: true })).toBeVisible()
		}
		for (const { id } of (await a.get(bucketsPath)).items) {
			await a.jump(id)
			await expect(a.options(id)).toHaveCount(0)
		}
		await expect(a.page.getByRole('button', { name: /^(Create a bucket|新建分组|New column|新建栏目)$/ })).toHaveCount(0)
		await expect(a.page.locator(legacy ? '.kanban-task-drag-handle, .kanban-move, .bucket-footer' : '[data-move], [data-drag]')).toHaveCount(0)
		const denied = await a.api(`${bucketsPath}/${first}`, 'DELETE')
		assert([403, 404].includes(denied.status()))
		assert.equal((await a.get(bucketsPath)).items.length, count)
		assert(await a.page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
		await a.shot('mobile-readonly-last-column')
		console.log(version, 390, `read-only phone navigation through ${count} columns; no editor controls, mutation denied`)
	} finally {
		await a.context.close()
	}
}

try {
	if (scenario === 'lifecycle-readonly' || scenario === 'mobile-readonly') await readonly()
	else if (scenario === 'mobile-390' || scenario === 'mobile-320') await distantColumn(scenario === 'mobile-320' ? 320 : 390)
	else for (const width of [1440, 390]) await lifecycle(width)
} finally {
	await browser.close()
}
