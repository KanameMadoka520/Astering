import assert from 'node:assert/strict'
import { join } from 'node:path'
import { chromium, firefox, webkit, expect } from '@playwright/test'

const {
	LAB_ORIGIN: base, LAB_DATABASE: database, APP_EVIDENCE: folder,
	APP_VERSION: version, SYNTHETIC_LAB_LOGIN: password, ENGINE = 'chromium', BROWSER_PATH,
} = process.env
assert.match(base, /^http:\/\/127\.0\.0\.1:[1-9]\d+$/)
assert.match(database, /^rehearsal_[0-9a-f]{12}_b$/)
assert(password && !process.env.DATABASE_URL)
const legacy = version === 'legacy'
const api = base + '/api/v2'
const browser = await { chromium, firefox, webkit }[ENGINE].launch({ executablePath: BROWSER_PATH })
const outside = []

async function actor(username, width = 1440) {
	const ctx = await browser.newContext({
		viewport: { width, height: 900 }, hasTouch: width < 500, isMobile: width < 500, locale: 'en-US',
		reducedMotion: 'reduce', serviceWorkers: 'block',
	})
	await ctx.route('**/*', (route) => {
		if (new URL(route.request().url()).origin === base) return route.continue()
		outside.push('outbound browser request')
		return route.abort()
	})
	const login = await ctx.request.post(api + '/login', { data: { username, password } })
	assert.equal(login.status(), 200)
	const { token } = await login.json()
	const headers = { Authorization: 'Bearer ' + token }
	async function request(path, options = {}, expected = 200) {
		const response = await ctx.request.fetch(api + path, { ...options, headers: { ...headers, ...options.headers } })
		assert.equal(response.status(), expected, path)
		return response
	}
	const read = async (path) => (await request(path)).json()
	const create = async (path, data) => (await request(path, { method: 'POST', data }, 201)).json()
	const { id } = await read('/user')
	const page = await ctx.newPage()
	page.setDefaultTimeout(10000)
	await page.addInitScript(({ base, token, id }) => {
		localStorage.setItem('API_URL', base)
		if (token) localStorage.setItem('token', token)
		for (const hint of ['auto', 'en', 'zh-CN']) localStorage.setItem('astering.ui.person.' + id + '.lang.' + hint, 'en')
	}, { base, token: legacy ? token : '', id })
	return { ctx, page, read, request, create }
}

const visibleRows = (page) => page.locator(legacy ? '.table tbody tr:has(.view-title)' : '.view-row')
const rowText = (row) => row.locator(legacy ? '.view-title' : '.entry')
const grip = (row) => row.locator(legacy ? '.handle' : '.view-grip')
async function open(page, url, anchor) {
	await page.goto(url)
	const retry = page.getByRole('button', { name: /^(Retry|Reload (this )?page)$/ })
	await expect(anchor.or(retry).filter({ visible: true }).first()).toBeVisible({ timeout: 10000 })
	if (await retry.isVisible()) {
		console.log(version, 'initial view load failed, used the visible recovery action once')
		await retry.click()
	}
	await expect(anchor).toBeVisible()
}
async function drag(page, from, to, { after = false, finish = true } = {}) {
	await from.scrollIntoViewIfNeeded()
	const source = await from.boundingBox()
	const target = await to.boundingBox()
	assert(source && target)
	const x = source.x + source.width / 2
	const y = source.y + source.height / 2
	const destination = target.y + target.height * (after ? 0.8 : 0.2)
	await page.mouse.move(x, y)
	await page.mouse.down()
	await page.mouse.move(x + 5, y + Math.sign(destination - y) * 8, { steps: 4 })
	await page.mouse.move(target.x + target.width / 2, destination, { steps: 20 })
	await page.mouse.move(target.x + target.width / 2 + 1, destination)
	if (finish) await page.mouse.up()
}

async function run() {
	const owner = await actor('reader')
	const { page, read, create } = owner
	const { id } = await create('/projects', { title: 'Manage view ordering' })
	const path = `/projects/${id}`
	const url = base + path + '/settings/views'
	await create(path + '/users', { username: 'editor', permission: 0 })
	for (const title of ['Field summary', 'Inspection queue', 'Staging ledger'])
		await create(path + '/views', { title, view_kind: 'list' })
	const order = async () => (await read(path)).views.map(({ id }) => id)
	const starting = await order()
	const picked = starting.at(-1)
	assert.equal(starting.length, 7)
	const rows = visibleRows(page)
	await open(page, url, rows.last())
	await expect(rowText(rows.last())).toContainText('Staging ledger')
	const handle = grip(rows.last())
	if (!await handle.isVisible()) {
		await page.screenshot({ path: join(folder, 'view-order-no-drag.png') })
		console.log(version, 'view management has no pointer drag handle')
	}
	await expect(handle).toBeVisible({ timeout: 2500 })
	const writes = []
	const update = api + path + '/views/' + picked
	page.on('request', (request) => {
		if (request.url() === update && ['PATCH', 'PUT'].includes(request.method()))
			writes.push({ method: request.method(), body: request.postDataJSON() })
	})
	if (!legacy) {
		const field = page.getByLabel('View name', { exact: true })
		const saved = await field.inputValue()
		await field.fill('Unsaved view name')
		await expect(handle).toHaveAttribute('draggable', 'false')
		await drag(page, handle, rows.first())
		await expect(field).toHaveValue('Unsaved view name')
		assert.deepEqual(await order(), starting)
		assert.equal(writes.length, 0)
		await field.fill(saved)
	}
	await page.evaluate(() => (window.viewOrderDocument = true))
	await drag(page, handle, rows.first(), { finish: false })
	if (!legacy) await expect(rows.first()).toHaveAttribute('data-insert', 'before')
	await page.screenshot({ path: join(folder, 'view-order-drag.png') })
	await page.mouse.up()
	const reordered = [picked, ...starting.slice(0, -1)]
	await expect.poll(order).toEqual(reordered)
	await expect(rowText(rows.first())).toContainText('Staging ledger')
	assert.equal(writes.length, 1)
	assert.equal(await page.evaluate(() => window.viewOrderDocument), true)
	await page.reload()
	await expect(rowText(rows.first())).toContainText('Staging ledger')
	await page.screenshot({ path: join(folder, 'view-order-saved.png') })
	console.log(version, 'drag last of seven to first, one actual write, reload PASS')

	if (!legacy) {
		assert.deepEqual(writes[0].body.map(({ op, path }) => [op, path]), [['test', '/updated'], ['replace', '/position']])
		await drag(page, grip(rows.first()), rows.last(), { after: true, finish: false })
		await expect(rows.last()).toHaveAttribute('data-insert', 'after')
		await page.keyboard.press('Escape')
		await page.mouse.up()
		await expect(rows.last()).not.toHaveAttribute('data-insert', 'after')
		assert.equal(writes.length, 1)
		assert.deepEqual(await order(), reordered)

		let accepted
		await page.route(update, async (route) => {
			if (route.request().method() !== 'PATCH' || accepted) return route.continue()
			accepted = (await route.fetch()).status()
			await route.fulfill({ status: 503, json: { message: 'Lab return path failed' } })
		})
		await drag(page, grip(rows.first()), rows.last(), { after: true })
		const warning = page.getByRole('alert').filter({ hasText: 'Could not confirm the change' })
		await expect(warning).toBeVisible()
		assert.equal(accepted, 200)
		assert.deepEqual(await order(), starting)
		await expect(grip(rows.first())).toHaveAttribute('draggable', 'false')
		await drag(page, grip(rows.first()), rows.last(), { after: true })
		assert.equal(writes.length, 2)
		await page.screenshot({ path: join(folder, 'view-order-receipt-lost.png') })
		await warning.getByRole('button', { name: 'Reload', exact: true }).click()
		await expect(warning).toHaveCount(0)
		await expect(rowText(rows.last())).toContainText('Staging ledger')
		const up = page.getByRole('button', { name: 'Move Staging ledger up', exact: true })
		await up.press('Enter')
		await expect.poll(order).toEqual(starting.toSpliced(-2, 2, picked, starting.at(-2)))
		await expect(up).toBeFocused()
		assert.equal(writes.length, 3)

		const reader = await actor('editor', 390)
		const link = reader.page.getByRole('link', { name: 'Staging ledger', exact: true })
		await open(reader.page, url, link)
		await expect(reader.page.locator('.view-grip')).toHaveCount(0)
		await expect(reader.page.getByRole('button', { name: 'Move Staging ledger up', exact: true })).toHaveCount(0)
		await reader.request(path + '/views/' + picked, {
			method: 'PATCH', headers: { 'Content-Type': 'application/json-patch+json' },
			data: [{ op: 'replace', path: '/position', value: -100 }],
		}, 403)
		await reader.page.screenshot({ path: join(folder, 'view-order-reader-390.png') })
		await reader.ctx.close()
		const phone = await actor('reader', 390)
		const phoneDown = phone.page.getByRole('button', { name: 'Move Staging ledger down', exact: true })
		await open(phone.page, url, phoneDown)
		await expect(phone.page.locator('.view-grip').filter({ visible: true })).toHaveCount(0)
		assert.ok((await phoneDown.boundingBox()).height >= 44)
		await phoneDown.tap()
		await expect.poll(order).toEqual(starting)
		await phone.ctx.close()
		console.log(version, 'cancel zero writes, response lost blocks replay, keyboard and read-only PASS')
	}
	await owner.ctx.close()
	assert.deepEqual(outside, [])
}

try {
	await run()
} finally {
	await browser.close()
}
