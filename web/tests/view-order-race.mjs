import assert from 'node:assert/strict'
import { join } from 'node:path'
import { chromium, expect as baseExpect } from '@playwright/test'

const {
	LAB_ORIGIN: base,
	LAB_DATABASE: database,
	APP_EVIDENCE: folder,
	SYNTHETIC_LAB_LOGIN: password,
	VIEW_ORDER_EXPECT: result,
} = process.env
assert.match(base, /^http:\/\/127\.0\.0\.1:[1-9]\d+$/)
assert.match(database, /^rehearsal_[0-9a-f]{12}_b$/)
assert(password && !process.env.DATABASE_URL)
assert(['conflict', 'lost-anchor'].includes(result))
const api = base + '/api/v2'
const expect = baseExpect.configure({ timeout: 8000 })
const browser = await chromium.launch()
const external = []

async function actor(username, width) {
	const phone = width === 390
	const context = await browser.newContext({
		viewport: { width, height: 900 },
		locale: 'en-US',
		reducedMotion: 'reduce',
		hasTouch: phone,
		isMobile: phone,
		serviceWorkers: 'block',
	})
	await context.route('**/*', (route) => {
		if (new URL(route.request().url()).origin === base) return route.continue()
		external.push('outbound browser request')
		return route.abort()
	})
	const login = await context.request.post(api + '/login', { data: { username, password } })
	assert.equal(login.status(), 200)
	const { token } = await login.json()
	async function json(path, method = 'GET', data, status = 200) {
		const response = await context.request.fetch(api + path, {
			headers: { Authorization: 'Bearer ' + token },
			method,
			data,
			maxRedirects: 0,
		})
		assert.equal(response.status(), status, method + ' ' + path)
		return response.json()
	}
	const { id } = await json('/user')
	const page = await context.newPage()
	page.setDefaultTimeout(8000)
	page.setDefaultNavigationTimeout(12000)
	await page.addInitScript(
		({ base, id }) => {
			localStorage.setItem('API_URL', base)
			for (const language of ['auto', 'en', 'zh-CN']) {
				localStorage.setItem('astering.ui.person.' + id + '.lang.' + language, 'en')
			}
		},
		{ base, id },
	)
	const rows = page.locator('.list ol > [data-row]')
	const row = (task) => rows.and(page.locator('[data-row="' + task + '"]'))
	const handles = rows.getByRole('button', { name: 'Reorder', exact: true })
	async function open(url, order) {
		await page.goto(url)
		await expect(rows).toHaveCount(order.length)
		if (!(await handles.first().isVisible())) {
			const flat = page.getByRole('button', { name: 'Group by parent', exact: true })
			if (phone) await flat.tap()
			else await flat.click()
		}
		await expect(handles).toHaveCount(order.length)
	}
	const orderShown = () => rows.evaluateAll((items) => items.map((item) => +item.dataset.row))
	const screenshot = (name) => page.screenshot({ path: join(folder, width + '-' + name + '.png') })
	async function moveBefore(task, neighbour, destination, count) {
		const handle = row(task).getByRole('button', { name: 'Reorder', exact: true })
		await handle.scrollIntoViewIfNeeded()
		const start = await handle.boundingBox()
		const target = await row(neighbour).boundingBox()
		assert(start && target)
		const x = start.x + start.width / 2
		const y = start.y + start.height / 2
		const end = target.y + target.height / 4
		if (phone) {
			const cdp = await context.newCDPSession(page)
			await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] })
			for (let step = 1; step <= 12; step++) {
				await cdp.send('Input.dispatchTouchEvent', {
					type: 'touchMove',
					touchPoints: [{ x, y: y + ((end - y) * step) / 12 }],
				})
			}
			await expect(page.locator('.marker')).toHaveText('Position ' + destination + ' of ' + count)
			await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
			await cdp.detach()
		} else {
			await page.mouse.move(x, y)
			await page.mouse.down()
			await page.mouse.move(x, end, { steps: 12 })
			await expect(page.locator('.marker')).toHaveText('Position ' + destination + ' of ' + count)
			await page.mouse.up()
		}
	}
	return { id, context, page, json, open, moveBefore, orderShown, screenshot }
}

async function run(width) {
	const first = await actor('reader', width)
	const second = await actor('editor', width)
	assert.notEqual(first.id, second.id)
	const { id } = await first.json('/projects', 'POST', { title: 'Field team priority list' }, 201)
	const project = '/projects/' + id
	await first.json(project + '/users', 'POST', { username: 'editor', permission: 1 }, 201)
	const view = (await first.json(project)).views.find((item) => item.view_kind === 'list').id
	const orderPath = project + '/views/' + view + '/task-order'
	const order = async () => (await second.json(orderPath)).items.map((item) => item.id)
	const starting = []
	for (const [title, position] of [
		['A · Survey', 100],
		['B · Review', 250],
		['C · Approve', 400],
		['D · Publish', 650],
		['X · Label', 900],
	]) {
		const task = await first.json(project + '/tasks', 'POST', { title }, 201)
		await first.json('/tasks/' + task.id + '/position', 'PUT', { project_view_id: view, position })
		starting.push(task.id)
	}
	const [a, b, c, d, x] = starting
	const afterSecond = [b, a, c, d, x]
	const wrong = [b, a, x, c, d]
	const url = base + project + '/' + view + '?sort_by=position&order_by=asc'
	await Promise.all([first.open(url, starting), second.open(url, starting)])
	await Promise.all([
		expect.poll(first.orderShown).toEqual(starting),
		expect.poll(second.orderShown).toEqual(starting),
		expect.poll(order).toEqual(starting),
	])
	const matchMove = (task) => (request) => {
		const { origin, pathname } = new URL(request.url())
		return origin === base && request.method() === 'PUT' && pathname === '/api/v2/tasks/' + task + '/position'
	}
	const started = Promise.withResolvers()
	const release = Promise.withResolvers()
	let attempts = 0
	await first.page.route(api + '/tasks/' + x + '/position', async (route) => {
		if (matchMove(x)(route.request())) {
			attempts++
			started.resolve(route.request())
			await release.promise
		}
		await route.continue()
	})
	const firstResponse = first.page.waitForResponse((response) => matchMove(x)(response.request()))
	void firstResponse.catch(() => {})
	try {
		await first.moveBefore(x, c, 3, 5)
		const pending = await Promise.race([
			started.promise,
			firstResponse.then(() => assert.fail('Move completed before reaching the request gate')),
		])
		assert.equal(pending.postDataJSON().position, 325)
		assert.deepEqual(await order(), starting, 'first write has not reached the server')
		const secondResponse = second.page.waitForResponse((response) => matchMove(b)(response.request()))
		await second.moveBefore(b, a, 1, 5)
		assert((await secondResponse).ok(), 'other writer has committed the move')
		await expect.poll(order).toEqual(afterSecond)
		await expect.poll(second.orderShown).toEqual(afterSecond)
	} finally {
		release.resolve()
	}

	const response = await firstResponse
	const success = first.page.getByText('Moved', { exact: true })
	if (result === 'lost-anchor') {
		assert.equal(response.status(), 200)
		await expect(success).toBeVisible()
		await expect.poll(first.orderShown).toEqual(wrong)
		await expect.poll(order).toEqual(wrong)
		await first.screenshot('incorrect-success')
		console.log(width, 'both accepted, stale drop still third but between A and C, showed Moved')
	} else {
		assert.equal(response.status(), 409)
		await expect(
			first.page.getByRole('alert').filter({
				hasText: /The order changed.*Review the list and choose a position again/,
			}),
		).toBeVisible()
		await expect(success).toHaveCount(0)
		await expect.poll(first.orderShown).toEqual(afterSecond)
		await expect.poll(order).toEqual(afterSecond)
		await first.screenshot('conflict')
		console.log(width, 'stale drop rejected, visible conflict, other writer order preserved')
	}
	assert.equal(attempts, 1, 'user action does not replay the write')
	await second.page.reload()
	await expect.poll(second.orderShown).toEqual(result === 'lost-anchor' ? wrong : afterSecond)
	if (result === 'conflict') {
		const retry = first.page.waitForResponse((response) => matchMove(x)(response.request()))
		await first.moveBefore(x, c, 3, 5)
		assert((await retry).ok(), 'writer can explicitly reorder against the current list')
		await expect(success).toBeVisible()
		await expect.poll(order).toEqual(wrong)
		assert.equal(attempts, 2, 'one additional write follows the explicit second drag')
		await first.screenshot('confirmed-current-order')
	}
	await first.context.close()
	await second.context.close()
}

try {
	for (const width of [1440, 390]) await run(width)
	assert.deepEqual(external, [])
} finally {
	await browser.close()
}
