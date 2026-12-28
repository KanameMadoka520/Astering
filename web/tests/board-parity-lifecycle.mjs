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
	const phone = width === 390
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
	await page.addInitScript(({ base, token, id }) => {
		localStorage.setItem('API_URL', base)
		if (token) localStorage.setItem('token', token)
		for (const hint of ['auto', 'en', 'zh-CN']) localStorage.setItem('astering.ui.person.' + id + '.lang.' + hint, 'en')
	}, { base, token: legacy ? token : '', id })
	const press = (locator) => phone ? locator.tap() : locator.click()
	const shot = (name) => page.screenshot({ path: join(folder, name + '-' + width + '.png') })
	const lane = (id) => legacy
		? page.locator(`.kanban .bucket[data-bucket-id="${id}"]`)
		: page.locator(`[data-lane="${id}"]`)
	const lanes = legacy ? page.locator('.kanban .bucket[data-bucket-id]') : page.locator('[data-lane]')
	const cards = (id) => lane(id).locator(legacy ? '.task' : '[data-card]')
	const options = (id) => lane(id).getByRole('button', { name: legacy ? /^(Bucket options|分组选项)$/ : /^Edit column ·/ })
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

async function readonly() {
	const { project, view, first } = fixtures[390]
	const bucketsPath = `/api/v2/projects/${project}/views/${view}/buckets`
	const a = await actor(390, 'editor')
	try {
		await a.go()
		await expect(a.lanes).toHaveCount(5)
		for (const { id } of (await a.get(bucketsPath)).items) {
			await a.jump(id)
			await expect(a.options(id)).toHaveCount(0)
		}
		await expect(a.page.getByRole('button', { name: /^(Create a bucket|新建分组|New column|新建栏目)$/ })).toHaveCount(0)
		await expect(a.page.locator(legacy ? '.kanban-task-drag-handle, .kanban-move, .bucket-footer' : '[data-move], [data-drag]')).toHaveCount(0)
		const denied = await a.api(`${bucketsPath}/${first}`, 'DELETE')
		assert([403, 404].includes(denied.status()))
		assert.equal((await a.get(bucketsPath)).items.length, 5)
		console.log(version, 390, 'read-only phone navigation across five columns; no editor controls, mutation denied')
	} finally {
		await a.context.close()
	}
}

try {
	if (scenario === 'lifecycle-readonly') await readonly()
	else for (const width of [1440, 390]) await lifecycle(width)
} finally {
	await browser.close()
}
