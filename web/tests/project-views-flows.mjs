import assert from 'node:assert/strict'
import { join } from 'node:path'
import { chromium, firefox, webkit, expect as baseExpect } from '@playwright/test'

const {
	LAB_ORIGIN: base, LAB_DATABASE: database, APP_EVIDENCE: folder, APP_VERSION: version,
	APP_VIEWS_CASE: suite, APP_VIEWS_OBSERVE: observe, SYNTHETIC_LAB_LOGIN: password, ENGINE: engine,
} = process.env
assert.match(base, /^http:\/\/127\.0\.0\.1:[1-9]\d+$/)
assert.match(database, /^rehearsal_[0-9a-f]{12}_b$/)
assert(password && !process.env.DATABASE_URL)
const legacy = version === 'legacy'
const api = base + '/api/v2'
const expect = baseExpect.configure({ timeout: 12000 })
const browser = await { chromium, firefox, webkit }[engine].launch({ executablePath: process.env.BROWSER_PATH })
const external = []

async function actor(width, username = 'mapper') {
	const phone = width < 500
	const ctx = await browser.newContext({
		locale: 'en-US', viewport: { width, height: 900 }, timezoneId: 'UTC',
		hasTouch: phone, isMobile: phone && engine !== 'firefox', serviceWorkers: 'block',
	})
	await ctx.route('**/*', (route) => {
		if (new URL(route.request().url()).origin === base) return route.continue()
		external.push('outbound browser request')
		return route.abort()
	})
	const response = await ctx.request.post(api + '/login', { data: { username, password } })
	assert.equal(response.status(), 200)
	const { token } = await response.json()
	const headers = { Authorization: 'Bearer ' + token }
	async function send(path, options = {}) {
		const { status = 200, ...init } = options
		const type = init.method === 'PATCH' ? { 'Content-Type': 'application/json-patch+json' } : {}
		const result = await ctx.request.fetch(api + path, { headers: { ...headers, ...type }, ...init })
		assert.equal(result.status(), status, (init.method ?? 'GET') + ' ' + path)
		return result
	}
	const read = async (path) => (await send(path)).json()
	const create = async (path, data) => (await send(path, { method: 'POST', status: 201, data })).json()
	const { id } = await read('/user')
	const p = await ctx.newPage()
	p.setDefaultTimeout(12000)
	const assetFailures = new Set()
	p.on('requestfailed', (request) => {
		const url = new URL(request.url())
		const error = request.failure()?.errorText
		if (url.origin === base && url.pathname.includes('/assets/') && !assetFailures.has(error)) {
			console.log('Asset load failure', error)
			assetFailures.add(error)
		}
	})
	p.on('pageerror', (error) => {
		console.log('Page error', error.name, /dynamically imported module|module script|stylesheet/i.test(error.message) ? 'asset loader' : '')
	})
	await p.addInitScript(({ base, token, id }) => {
		localStorage.setItem('API_URL', base)
		localStorage.setItem('token', token)
		for (const suffix of ['auto', 'zh-CN', 'en']) {
			localStorage.setItem('astering.ui.person.' + id + '.lang.' + suffix, 'en')
			localStorage.setItem('astering.ui.person.' + id + '.theme.' + suffix, 'stars')
		}
	}, { base, token: legacy ? token : '', id })
	const press = (node) => phone ? node.tap() : node.click()
	const shot = (name) => p.screenshot({ path: join(folder, name + '-' + width + '.png') })
	return { ctx, p, read, send, create, press, shot }
}

async function project(actor, title) {
	const row = await actor.create('/projects', { title, hex_color: '00db60' })
	const path = '/projects/' + row.id
	const live = await actor.read(path)
	return { path, view: (kind) => path + '/' + live.views.find((item) => item.view_kind === kind).id }
}

async function openPage(p, url, ready) {
	await p.goto(url)
	if (!legacy) return
	const reload = p.getByRole('button', { name: /Reload page|重新加载/ })
	await expect(ready.or(reload).first()).toBeVisible()
	if (await reload.isVisible()) {
		console.log('Legacy app showed initial asset recovery, one reload')
		await reload.click()
		await expect(ready).toBeVisible()
	}
}

const range = '?dateFrom=2027-01-03&dateTo=2027-02-25'
const dates = { start_date: '2027-01-05T10:00:00Z', end_date: '2027-01-09T10:00:00Z', due_date: '2027-01-15T10:00:00Z' }
const time = (item, key) => Date.parse(item[key])
const within = (value, min, max) => Math.min(max, Math.max(min, value))

function queryValues(url, key) {
	const params = new URL(url).searchParams
	return [...params.getAll(key), ...params.getAll(key + '[]')]
}

async function gantt() {
	const writer = await actor(1440)
	const { p, send, read, create, shot } = writer
	const { path, view } = await project(writer, 'Navigation expedition')
	const page = base + view('gantt') + range
	const task = await create(path + '/tasks', { title: 'Measure the ridge', ...dates })
	const endpoint = '/tasks/' + task.id
	await create(path + '/users', { username: 'reader', permission: 0 })
	await p.goto(page)
	const bar = (p) => legacy
		? p.locator('.gantt-row-bars .gantt-bar').first()
		: p.locator('[data-row="' + task.id + '"] .move')
	async function drag(delta = 115) {
		await expect(bar(p)).toBeVisible()
		await bar(p).scrollIntoViewIfNeeded()
		const box = await bar(p).boundingBox()
		const x = box.x + box.width / 2
		const y = box.y + box.height / 2
		await p.mouse.move(x, y)
		await p.mouse.down()
		await p.mouse.move(x + delta, y, { steps: 8 })
	}
	const initial = await read(endpoint)
	const changed = p.waitForResponse((response) => response.url() === api + endpoint && response.request().method() === 'PATCH')
	const report = p.getByRole('status', { name: 'Schedule change' })
	await drag()
	if (!legacy && observe !== '1') await expect(report).toContainText('Start 2027-01-')
	await shot('gantt-dragging')
	await p.mouse.up()
	assert.equal((await changed).status(), 200)
	const saved = await read(endpoint)
	assert(time(saved, 'start_date') > time(initial, 'start_date'))
	assert.equal(time(saved, 'end_date') - time(saved, 'start_date'), time(initial, 'end_date') - time(initial, 'start_date'))
	if (!legacy) assert.equal(time(saved, 'due_date'), time(initial, 'due_date'))
	await p.reload()
	await expect(bar(p)).toBeVisible()
	if (legacy) await bar(p).dblclick()
	else await bar(p).click()
	await expect(p.locator('dialog[open]')).toBeVisible()
	await expect(p.locator('dialog[open]')).toContainText(task.title)
	await p.keyboard.press('Escape')
	await expect.poll(() => new URL(p.url()).searchParams.get('dateFrom')).toBe('2027-01-03')
	await expect.poll(() => new URL(p.url()).searchParams.get('dateTo')).toBe('2027-02-25')
	console.log(version, 'desktop date drag, stored duration, open/close preserves explicit dates')
	if (!legacy && observe !== '1') {
		const writes = []
		p.on('request', (req) => {
			if (req.method() === 'PATCH' && req.url() === api + endpoint) writes.push('schedule')
		})
		await drag(-48)
		await expect(report).toContainText('Start 2027-01-')
		await p.keyboard.press('Escape')
		await p.mouse.up()
		await expect(report).toHaveText('')
		assert.deepEqual(writes, [])
		assert.equal(time(await read(endpoint), 'start_date'), time(saved, 'start_date'))

		await drag(48)
		const newStart = '2027-01-07T10:00:00Z'
		await send(endpoint, { method: 'PATCH', data: [{ op: 'replace', path: '/start_date', value: newStart }] })
		const conflict = p.waitForResponse((r) => r.url() === api + endpoint && r.request().method() === 'PATCH')
		await p.mouse.up()
		assert.equal((await conflict).status(), 409)
		await expect(report).toHaveText('')
		await expect(p.locator('.ba-issue[role="alert"]')).toBeVisible()
		assert.equal(writes.length, 1)
		assert.equal(time(await read(endpoint), 'start_date'), Date.parse(newStart))
		console.log(version, 'Escape writes nothing, real conflict preserves the other writer date')
	}
	if (legacy || observe !== '1') {
		const calendar = await project(writer, 'Calendar months expedition')
		await create(calendar.path + '/tasks', {
			title: 'Month crossing', start_date: '2027-01-25T10:00:00Z', end_date: '2027-02-02T10:00:00Z',
		})
		await p.clock.setFixedTime(new Date('2027-01-25T10:00:00Z'))
		const monthPage = base + calendar.view('gantt')
		const months = p.locator(legacy ? '.gantt-timeline-months' : '.scale.months')
		await openPage(p, monthPage, months)
		const lang = await p.locator('html').getAttribute('lang')
		const format = new Intl.DateTimeFormat(lang || 'en', { month: 'long', year: 'numeric', timeZone: 'UTC' })
		const monthOnly = new Intl.DateTimeFormat(lang || 'en', { month: 'long', timeZone: 'UTC' })
		const name = (date) => legacy && lang?.startsWith('zh')
			? monthOnly.format(new Date(date)) + ' ' + date.slice(0, 4)
			: format.format(new Date(date))
		for (const date of ['2027-01-01', '2027-02-01']) await expect(months).toContainText(name(date))
		await openPage(p, monthPage + '?dateFrom=2026-12-25&dateTo=2027-02-05', months)
		for (const date of ['2026-12-01', '2027-01-01', '2027-02-01']) await expect(months).toContainText(name(date))
		await shot('gantt-month-headings')
		console.log(version, 'default current and following months, three named months on an explicit URL')
	}
	await writer.ctx.close()

	if (engine !== 'chromium') return
	for (const username of ['reader', 'mapper']) {
		const person = await actor(390, username)
		const { p, ctx, shot } = person
		await p.goto(page)
		const target = bar(p)
		await expect(target).toBeVisible()
		await target.scrollIntoViewIfNeeded()
		const chart = legacy ? p.locator('.gantt-container') : p.locator('.chart')
		const position = () => chart.evaluate((node) => node.scrollLeft)
		const before = await position()
		const hit = await target.boundingBox()
		const x = within(hit.x + hit.width / 2, 205, 365)
		const y = hit.y + hit.height / 2
		const writes = []
		p.on('request', (req) => {
			if (req.method() === 'PATCH' && req.url() === api + endpoint) writes.push('schedule')
		})
		const cdp = await ctx.newCDPSession(p)
		await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] })
		for (let offset = 12; offset <= 84; offset += 12)
			await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: x - offset, y }] })
		await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
		const after = await position()
		console.log(version, username, 'phone pan from task bar', before, after, 'schedule writes', writes.length)
		if (!legacy && observe !== '1') {
			assert(after > before)
			assert.deepEqual(writes, [])
			await expect(p.locator('dialog[open]')).toHaveCount(0)
			const schedule = p.getByRole('button', { name: 'Schedule', exact: true })
			if (username === 'reader') {
				await expect(schedule).toHaveCount(0)
				await person.send(endpoint, { method: 'PATCH', status: 403, data: [{ op: 'replace', path: '/start_date', value: dates.start_date }] })
			} else {
				await expect(schedule).toBeVisible()
				assert((await schedule.boundingBox()).width >= 44)
				// Chromium consumes taps that land while the native fling is still moving.
				await chart.evaluate((node) => new Promise((resolve) => {
					let left = node.scrollLeft
					let stable = 0
					function frame() {
						const next = node.scrollLeft
						stable = left === next ? stable + 1 : 0
						left = next
						if (stable >= 8) resolve()
						else requestAnimationFrame(frame)
					}
					requestAnimationFrame(frame)
				}))
				await person.press(schedule)
				const dialog = p.getByRole('dialog', { name: 'Schedule' })
				await expect(dialog).toBeVisible()
				await dialog.getByLabel('Start', { exact: true }).fill('2027-01-08T10:00')
				await person.press(dialog.getByRole('button', { name: 'Save', exact: true }))
				await expect(dialog).toHaveCount(0)
				assert.equal(writes.length, 1)
				assert.equal(time(await person.read(endpoint), 'start_date'), Date.parse('2027-01-08T10:00:00Z'))
				console.log(version, 'phone schedule control sends one explicit edit')
			}
		}
		await shot('gantt-pan-' + username)
		await ctx.close()
	}
}

async function table() {
	const writer = await actor(1440, 'reader')
	const { path, view } = await project(writer, 'Table expedition')
	const route = view('table')
	const initial = legacy ? dates : {
		all_day: true, all_day_start: '2027-01-31', all_day_end: '2027-02-02', due_date: dates.due_date,
	}
	const document = await writer.create(path + '/tasks', { title: 'Alpine paper', priority: 4, ...initial })
	await writer.create(path + '/tasks', { title: 'Zenith song', priority: 4 })
	await writer.create(path + '/tasks', { title: 'Midway echo', priority: 2 })
	await writer.create(path + '/users', { username: 'mapper', permission: 0 })
	const endpoint = '/tasks/' + document.id
	const tasks = '/api/v2' + route.replace(/\/(\d+)$/, '/views/$1/tasks')
	const getGrid = (p) => p.getByRole('table').first()
	const sortButton = (p, label) => getGrid(p).getByRole('button', { name: legacy ? 'Sort by ' + label : label, exact: legacy })
	const columns = (p) => p.getByRole('button', { name: 'Columns', exact: true })
	const sortRequest = (p, keys) => p.waitForResponse((response) => {
		const url = response.url()
		return new URL(url).pathname === tasks && response.ok() && queryValues(url, 'sort_by').join() === keys.join()
	})
	const row = (p) => getGrid(p).getByRole('row').filter({ hasText: document.title })
	const result = (p) => getGrid(p).locator('tbody').getByRole('row')
	async function enableColumns(p, press) {
		await press(columns(p))
		for (const name of ['Priority', legacy ? 'End Date' : 'End']) {
			const option = p.getByRole('checkbox', { name, exact: true })
			if (!(await option.isChecked())) await press(p.locator('label').filter({ has: option }).first())
			await expect(option).toBeChecked()
		}
	}
	const { p } = writer
	await openPage(p, base + route, getGrid(p))
	await expect(getGrid(p)).toBeVisible()
	await enableColumns(p, writer.press)
	const completion = legacy ? 'Done' : 'Status'
	const completedColumn = p.getByRole('checkbox', { name: completion, exact: true })
	await expect(completedColumn).toBeChecked()
	await writer.press(p.locator('label').filter({ has: completedColumn }).first())
	await expect(completedColumn).not.toBeChecked()
	if (legacy) await writer.press(columns(p))
	else await p.keyboard.press('Escape')
	await expect(sortButton(p, completion)).toHaveCount(0)
	await expect(row(p)).toBeVisible()
	const index = await sortButton(p, legacy ? 'End Date' : 'End').evaluate((node) => node.closest('th').cellIndex)
	const endCell = row(p).getByRole('cell').nth(index)
	const shown = (await endCell.textContent()).trim()
	console.log(version, 'table stored end', legacy ? document.end_date : document.all_day_end, 'shown', shown)
	if (!legacy && observe !== '1') await expect(endCell).toHaveText('2027-02-01')
	let saved = sortRequest(p, ['priority'])
	await sortButton(p, 'Priority').click()
	await saved
	saved = sortRequest(p, ['priority', 'title'])
	await sortButton(p, 'Title').click({ modifiers: ['Control'] })
	await saved
	await expect(result(p).nth(0)).toContainText('Zenith song')
	await expect(result(p).nth(1)).toContainText('Alpine paper')
	await expect(result(p).nth(2)).toContainText('Midway echo')
	await writer.shot('table-combined')
	const title = row(p).getByRole(legacy ? 'link' : 'button', { name: document.title, exact: true })
	await title.click()
	if (legacy) {
		await expect(p).toHaveURL(base + endpoint)
		await expect(p.getByRole('heading', { name: document.title, exact: true })).toBeVisible()
	} else {
		await expect(p.locator('dialog[open]')).toContainText(document.title)
		await p.keyboard.press('Escape')
		await expect(p.locator('dialog[open]')).toHaveCount(0)
	}
	await openPage(p, base + route + '?filter=priority%20%3E%3D%204', getGrid(p))
	await expect(result(p)).toHaveCount(2)
	await expect(getGrid(p)).not.toContainText('Midway echo')
	await openPage(p, base + route + '?s=Alpine', getGrid(p))
	await expect(result(p)).toHaveCount(1)
	await expect(result(p).first()).toContainText(document.title)
	await writer.ctx.close()
	console.log(version, 'desktop toggles Done, saves two fields including equal priority, opens detail, and honors old filter/search links')

	const phone = await actor(390, 'reader')
	const { p: small, press } = phone
	await openPage(small, base + route, getGrid(small))
	await expect(row(small)).toBeVisible()
	await enableColumns(small, press)
	const combine = small.getByRole('checkbox', { name: 'Combine column sorting' })
	console.log(version, 'touch combine switch', await combine.count())
	if (!legacy && observe !== '1') {
		await press(small.getByRole('button', { name: 'Close', exact: true }))
		saved = sortRequest(small, ['priority'])
		await press(sortButton(small, 'Priority'))
		await saved
		await press(columns(small))
		await press(small.locator('label').filter({ has: combine }))
		await expect(combine).toBeChecked()
		await press(small.getByRole('button', { name: 'Close', exact: true }))
		saved = sortRequest(small, ['priority', 'title'])
		await press(sortButton(small, 'Title'))
		await saved
		await expect(result(small).nth(0)).toContainText('Zenith song')
		await expect(result(small).nth(1)).toContainText('Alpine paper')
		await small.goto(base + route)
		await expect(result(small).nth(0)).toContainText('Zenith song')
		await expect(result(small).nth(1)).toContainText('Alpine paper')
		await expect(getGrid(small).getByRole('columnheader').filter({ hasText: /Priority/ })).toHaveAttribute('aria-sort', 'descending')
		const scroll = small.getByRole('region', { name: 'Scrollable task table' })
		const getLeft = () => scroll.evaluate((node) => node.scrollLeft)
		await scroll.focus()
		await expect(scroll).toBeFocused()
		await small.keyboard.press('ArrowRight')
		await expect.poll(getLeft).toBeGreaterThan(0)
		await expect(small.getByRole('button', { name: 'Scroll right' })).toBeVisible()
		assert((await small.getByRole('button', { name: 'Scroll right' }).boundingBox()).height >= 44)
		await phone.shot('table-scroll')
		console.log(version, 'phone combines without modifiers, preferences survive reload, and keyboard scrolls')
	}
	await phone.ctx.close()

	const reader = await actor(390, 'mapper')
	await openPage(reader.p, base + route, getGrid(reader.p))
	await expect(row(reader.p)).toBeVisible()
	assert.equal((await reader.read(endpoint)).done, false)
	await reader.send(endpoint, { method: 'PATCH', status: 403, data: [{ op: 'replace', path: '/done', value: true }] })
	if (!legacy && observe !== '1') {
		await expect(getGrid(reader.p).getByRole('columnheader', { name: 'Priority' })).toHaveCount(0)
		await expect(row(reader.p).getByRole('button', { name: 'Complete task' })).toHaveCount(0)
		await expect(reader.p.getByRole('button', { name: 'New task' })).toHaveCount(0)
	}
	console.log(version, 'phone reader opens shared table data but task write is refused')
	await reader.ctx.close()
}

async function list() {
	const writer = await actor(390, 'reader')
	const { p, ctx, press, shot } = writer
	const { path, view } = await project(writer, 'Dense list expedition')
	const route = view('list')
	const transient = await project(writer, 'Initially empty expedition')
	const badRoute = transient.view('list')
	const bad = (url) => new URL(url).pathname === '/api/v2' + badRoute.replace(/\/(\d+)$/, '/views/$1/tasks')
	const reject = (route) => route.fulfill({ status: 503, json: { message: 'Test availability failure' } })
	await p.route(bad, reject)
	const failed = p.getByText(legacy ? /The tasks couldn't be loaded/ : /Could not load. Check your connection/)
	const empty = p.getByText(legacy ? /This project is currently empty/ : /^No tasks yet$/)
	await openPage(p, base + badRoute, failed)
	await expect(failed).toBeVisible()
	await expect(empty).toHaveCount(0)
	await p.unroute(bad, reject)
	const retry = p.waitForResponse((response) => bad(response.url()) && response.ok())
	await press(p.getByRole('button', { name: /retry/i }))
	await retry
	await expect(empty).toBeVisible()
	await expect(failed).toHaveCount(0)
	console.log(version, 'phone load failure is distinct from an empty project, explicit retry succeeds')
	await writer.create(path + '/users', { username: 'mapper', permission: 0 })
	const created = []
	for (let i = 1; i <= 55; i++) created.push(await writer.create(path + '/tasks', { title: `List record ${String(i).padStart(2, '0')}` }))
	const grid = p.locator(legacy ? 'ul.tasks' : '.list ol')
	await openPage(p, base + route, grid)
	const rows = grid.locator(legacy ? ':scope > [data-task-id]' : ':scope > [data-row]')
	await expect(rows).toHaveCount(50)
	if (legacy) {
		const previous = p.locator('.pagination-previous')
		await expect(previous).toHaveAttribute('aria-disabled', 'true')
		const next = p.locator('.pagination-next')
		await press(next)
	} else {
		await expect(p.getByRole('button', { name: 'Previous page' })).toBeDisabled()
		await press(p.getByRole('button', { name: 'Next page' }))
	}
	await expect(rows).toHaveCount(5)
	await expect.poll(() => new URL(p.url()).searchParams.get('page')).toBe('2')
	await p.goBack()
	await expect(rows).toHaveCount(50)
	console.log(version, 'phone has 50 + 5 task pages, guarded previous and history')

	const moving = p.getByRole('button', { name: 'Reorder', exact: true })
	if (!legacy) {
		await press(p.getByRole('button', { name: 'Group by parent', exact: true }))
		await expect(moving).toHaveCount(50)
		const scroller = p.locator('main .list')
		await expect(grid).toHaveCount(1)
		const getTop = () => scroller.evaluate((node) => node.scrollTop)
		const beforeIds = await rows.evaluateAll((items) => items.map((item) => +item.dataset.row))
		const first = created.find(({ id }) => id === beforeIds[0])
		assert(first)
		const row = rows.filter({ has: p.getByRole('button', { name: first.title, exact: true }) })
		const grip = row.getByRole('button', { name: 'Reorder', exact: true })
		const endpoint = '/api/v2/tasks/' + first.id + '/position'
		const writes = []
		p.on('request', (request) => {
			if (new URL(request.url()).pathname === endpoint) writes.push(request.method())
		})
		if (engine === 'chromium') {
			const touch = await ctx.newCDPSession(p)
			async function stroke(box, offset, beforeRelease) {
				const x = box.x + box.width / 2
				const y = box.y + box.height / 2
				await touch.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] })
				for (let i = 1; i <= 10; i++) {
					await touch.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x, y: y + i * offset / 10 }] })
				}
				if (beforeRelease) await beforeRelease()
				await touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
			}
			const title = row.getByRole('button', { name: first.title, exact: true })
			await stroke(await title.boundingBox(), -94)
			await expect.poll(getTop).toBeGreaterThan(15)
			assert.deepEqual(writes, [])
			await scroller.evaluate((node) => { node.scrollTop = 0 })
			await row.scrollIntoViewIfNeeded()
			await p.evaluate(() => {
				const native = HTMLElement.prototype.getBoundingClientRect
				window.reads = { rows: 0, frames: 0 }
				HTMLElement.prototype.getBoundingClientRect = function () {
					if (this.matches('.list li[data-row]')) window.reads.rows++
					if (this.matches('.list')) window.reads.frames++
					return native.call(this)
				}
			})
			const target = await rows.nth(6).boundingBox()
			const box = await grip.boundingBox()
			assert(box && target && target.y + target.height < 870)
			if (observe !== '1') assert(box.width >= 44 && box.height >= 44)
			const request = p.waitForResponse((response) => new URL(response.url()).pathname === endpoint)
			await stroke(box, target.y + target.height * 0.75 - (box.y + box.height / 2), async () => {
				await expect(p.locator('.marker')).toBeVisible()
				if (observe !== '1') await expect(p.locator('.marker')).toContainText('Position 7 of 50')
				await shot('list-dragging')
			})
			assert.equal((await request).status(), 200)
			await expect(rows.nth(6)).toHaveAttribute('data-row', String(first.id))
			assert.deepEqual(writes, ['PUT'])
			const reads = await p.evaluate(() => window.reads)
			console.log(version, 'touch title scrolls, grip saves once, row layout reads', reads.rows, 'scroller reads', reads.frames)
		}
		await p.reload()
		await expect(moving).toHaveCount(50)
		if (engine === 'chromium') await expect(rows.nth(6)).toHaveAttribute('data-row', String(first.id))
		await grip.focus()
		await p.keyboard.press('Enter')
		const dialog = p.getByRole('dialog', { name: 'Reorder this page' })
		await expect(dialog).toBeVisible()
		const down = dialog.getByRole('button', { name: 'Move down', exact: true })
		const original = await rows.getByRole('button', { name: first.title, exact: true }).evaluate((node) => node.closest('li').dataset.index)
		const targeted = (url) => new URL(url).pathname === endpoint
		await p.route(targeted, reject)
		const unavailable = p.waitForResponse((response) => targeted(response.url()))
		const n = writes.length
		await down.focus()
		await p.keyboard.press('Enter')
		assert.equal((await unavailable).status(), 503)
		await expect(dialog.getByRole('alert')).toBeVisible()
		await expect(rows.nth(Number(original))).toHaveAttribute('data-row', String(first.id))
		assert.equal(writes.length, n + 1)
		await p.unroute(targeted, reject)
		const restored = p.waitForResponse((response) => targeted(response.url()))
		await down.focus()
		await p.keyboard.press('Enter')
		assert.equal((await restored).status(), 200)
		await expect(dialog).toHaveCount(0)
		await expect(rows.nth(Number(original) + 1)).toHaveAttribute('data-row', String(first.id))
		assert.equal(writes.length, n + 2)
		console.log(version, 'keyboard reordering keeps position on 503, explicit second write succeeds')
	}
	await ctx.close()

	const reader = await actor(390, 'mapper')
	const asReader = reader.p.locator(legacy ? 'ul.tasks > [data-task-id]' : '.list ol > [data-row]')
	await openPage(reader.p, base + route, asReader.first())
	await expect(asReader).toHaveCount(50)
	await expect(reader.p.locator(legacy ? '.list-view__add-task' : 'button[aria-label="New task"]')).toHaveCount(0)
	await expect(reader.p.locator('.list .handle,ul.tasks .handle')).toHaveCount(0)
	await reader.send('/tasks/' + created[0].id + '/position', {
		method: 'PUT', status: 403, data: { position: 100, project_view_id: +route.split('/').at(-1) },
	})
	await reader.ctx.close()
	console.log(version, 'phone reader sees tasks without add or reorder controls and cannot write order')
}

async function listperf() {
	assert(!legacy && engine === 'chromium')
	const person = await actor(390)
	const { p, ctx, press, shot } = person
	const { path, view } = await project(person, 'Measured flat list')
	for (let i = 1; i <= 50; i++) {
		await person.create(path + '/tasks', { title: `Sample ${i}` })
	}
	const cdp = await ctx.newCDPSession(p)
	await cdp.send('Emulation.setCPUThrottlingRate', { rate: 4 })
	await p.goto(base + view('list'))
	const rows = p.locator('.list ol > [data-row]')
	await expect(rows).toHaveCount(50)
	await press(p.getByRole('button', { name: 'Group by parent', exact: true }))
	const item = rows.nth(38)
	const grip = item.getByRole('button', { name: 'Reorder', exact: true })
	await expect(grip).toBeVisible()
	await item.evaluate((node) => node.scrollIntoView({ block: 'center' }))
	const box = await grip.boundingBox()
	assert(box && box.y > 340 && box.y < 680)
	const x = box.x + box.width / 2
	const y = box.y + box.height / 2
	const writes = []
	p.on('request', (request) => {
		if (new URL(request.url()).pathname.endsWith('/position')) writes.push(request.method())
	})
	await p.evaluate(() => {
		const native = HTMLElement.prototype.getBoundingClientRect
		window.resetMeasure = () => { window.dragMeasure = { rows: 0, frames: 0, elapsed: 0 } }
		HTMLElement.prototype.getBoundingClientRect = function () {
			const row = this.matches('.list li[data-row]')
			const start = row ? performance.now() : 0
			const result = native.call(this)
			if (row) {
				window.dragMeasure.rows++
				window.dragMeasure.elapsed += performance.now() - start
			}
			if (this.matches('.list')) window.dragMeasure.frames++
			return result
		}
		window.resetMeasure()
	})
	const samples = []
	for (let round = 0; round < 6; round++) {
		await p.mouse.move(x, y)
		await p.evaluate(() => window.resetMeasure())
		const start = performance.now()
		await p.mouse.down()
		await p.mouse.move(x, y + 120, { steps: 12 })
		await expect(p.locator('.marker')).toBeVisible()
		const run = await p.evaluate(() => ({ ...window.dragMeasure }))
		const wall = Math.round(performance.now() - start)
		if (round === 1) await shot('list-density')
		await p.keyboard.press('Escape')
		await p.mouse.up()
		await expect(p.locator('.marker')).toHaveCount(0)
		if (round > 0) samples.push({ ...run, wall })
	}
	assert.deepEqual(writes, [])
	for (const sample of samples) {
		assert(sample.frames > 0 && sample.rows > 0)
		if (observe !== '1') assert(sample.rows / sample.frames <= 8)
	}
	console.log(version, '390 Chromium CPU 4x, 50 real rows, row 39 dragged down 120px in 12 moves, Escape, zero writes')
	console.log('Measured samples', JSON.stringify(samples))
	await ctx.close()
}

async function privacy() {
	for (const width of [1440, 390]) {
		const owner = await actor(width, 'reader')
		const { p, press, shot, create, read } = owner
		const name = 'Lab private project sentinel'
		const content = 'Lab private description sentinel'
		const text = 'Lab private task sentinel'
		const draft = 'Lab private draft sentinel'
		const { path, view } = await project(owner, name)
		const row = await create(path + '/tasks', { title: text, description: content })
		const live = legacy
			? p.locator('.tasktext').filter({ hasText: text })
			: p.locator('[data-open="' + row.id + '"]')
		await openPage(p, base + view('list'), live)
		await expect(live).toHaveText(text)
		const newTask = p.getByRole('dialog', { name: 'New task' })
		const draftField = legacy ? p.locator('.add-task-textarea') : newTask.getByLabel('Task title')
		const reopenDraft = async () => {
			if (!legacy) await press(p.getByRole('button', { name: 'New task', exact: true }).first())
		}
		const closeDraft = async () => {
			if (!legacy) await press(newTask.getByRole('button', { name: 'Close', exact: true }))
		}
		await reopenDraft()
		await draftField.fill(draft)
		await closeDraft()
		const writes = []
		p.on('request', (req) => {
			const path = new URL(req.url()).pathname
			if (req.method() !== 'GET' && path.includes('/api/v2/') && !path.includes('/refresh'))
				writes.push(req.method() + ' ' + path)
		})
		let downloads = 0
		p.on('download', () => downloads++)
		const trigger = p.getByRole('button', {
			name: legacy ? 'One-click screenshot privacy' : 'Mask for screenshot', exact: true,
		})
		const preview = p.getByRole('dialog', { name: 'Private screenshot preview', exact: true })
		const url = p.url()
		const originalDocument = await p.evaluate(() => performance.timeOrigin)
		await press(trigger)
		if (!legacy) await expect(preview.or(p.getByRole('button', { name: 'Exit privacy mode', exact: true })).first()).toBeVisible()
		if (!legacy && !(await preview.isVisible())) {
			await shot('privacy-without-preview')
			console.log(version, width, 'live privacy mode only, account menu visible', await p.getByRole('button', { name: 'Account and display' }).isVisible())
		}
		await expect(preview).toBeVisible()
		await expect(preview).toHaveCSS('opacity', '1')
		await expect(preview).toHaveCSS('animation-name', 'none')
		await expect(live).not.toBeVisible()
		for (const value of [name, content, text, draft]) await expect(preview).not.toContainText(value)
		await expect(preview).toContainText('Example project')
		await expect(preview).toContainText('Example task')
		await expect(preview).toContainText('Sort')
		assert.ok(await preview.evaluate((el) => el.scrollWidth <= innerWidth))
		if (legacy) await expect(p.locator('#app')).not.toBeVisible()
		else {
			await expect(preview.locator('a, img, iframe, canvas, video, audio, input, textarea')).toHaveCount(0)
			assert.ok(await preview.evaluate((dialog) =>
				[[1, 1], [innerWidth - 1, 1], [1, innerHeight - 1], [innerWidth - 1, innerHeight - 1]]
					.every(([x, y]) => dialog.contains(document.elementFromPoint(x, y)))))
			await p.keyboard.press('Control+k')
			await p.keyboard.press('Alt+n')
			await expect(p.locator('dialog[open]')).toHaveCount(1)
		}
		await shot('privacy-preview')
		await press(preview.getByRole('button', { name: 'Restore real content', exact: true }))
		await expect(live).toBeVisible()
		if (!legacy) await expect(trigger).toBeFocused()
		await press(trigger)
		await expect(preview).toBeVisible()
		await p.keyboard.press('Escape')
		await expect(preview).toHaveCount(0)
		await expect(live).toHaveText(text)
		if (!legacy) await expect(trigger).toBeFocused()
		await reopenDraft()
		await expect(draftField).toHaveValue(draft)
		await closeDraft()
		await expect(p).toHaveURL(url)
		assert.equal(await p.evaluate(() => performance.timeOrigin), originalDocument)
		assert.equal((await read('/tasks/' + row.id)).description, content)
		assert.deepEqual(writes, [])
		assert.equal(downloads, 0)
		await owner.ctx.close()
		console.log(version, width, 'private preview keeps only sample content, blocks writes and restores the original view and draft')
	}
}

try {
	await { gantt, table, list, listperf, privacy }[suite]()
	assert.deepEqual(external, [])
} finally {
	await browser.close()
}
