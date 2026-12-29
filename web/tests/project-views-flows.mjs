import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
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
		const { status = 200, headers: extraHeaders, ...init } = options
		const type = init.method === 'PATCH' ? { 'Content-Type': 'application/json-patch+json' } : {}
		const result = await ctx.request.fetch(api + path, { headers: { ...headers, ...type, ...extraHeaders }, ...init })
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

async function tableLinks() {
	const owner = await actor(1440, 'editor')
	const reader = await actor(1440, 'reader')
	const sourceTitle = 'Shared source for table navigation'
	const title = 'Table navigation task'
	const sourcePath = (await project(owner, sourceTitle)).path
	const sourceId = Number(sourcePath.split('/').at(-1))
	const task = await owner.create(sourcePath + '/tasks', { title })
	const taskPath = '/tasks/' + task.id
	await owner.create(sourcePath + '/users', { username: 'reader', permission: 0 })
	const rule = await reader.create('/filters', {
		title: 'Tasks from my shared project', filters: { filter: 'project = ' + sourceId },
	})
	const filterPath = '/projects/' + (-rule.id - 1)
	const filter = await reader.read(filterPath)
	const tablePath = filterPath + '/' + filter.views.find((item) => item.view_kind === 'table').id
	const { p, ctx } = reader
	const row = p.getByRole('row').filter({ hasText: title })
	const columnButton = p.getByRole('button', { name: 'Columns', exact: true })
	const sourceLink = row.getByRole('link', { name: sourceTitle, exact: true })
	const taskLink = row.getByRole('link', { name: title, exact: true })
	const taskButton = row.getByRole('button', { name: title, exact: true })
	const writes = []
	p.on('request', (request) => {
		const url = new URL(request.url())
		if (/^\/api\/v2\/(?:projects|tasks|filters)(?:\/|$)/.test(url.pathname) && request.method() !== 'GET')
			writes.push(`${request.method()} ${url.pathname}`)
	})
	await openPage(p, base + tablePath, row)
	await expect(row).toBeVisible()
	await columnButton.click()
	const projectColumn = p.getByRole('checkbox', { name: 'Project', exact: true })
	if (!(await projectColumn.isChecked())) await p.locator('label').filter({ has: projectColumn }).first().click()
	await expect(projectColumn).toBeChecked()
	if (legacy) await columnButton.click()
	else await p.keyboard.press('Escape')
	await expect(projectColumn).toBeHidden()
	await expect(row.getByText(sourceTitle, { exact: true })).toBeVisible()
	if (!legacy && observe === '1') {
		await expect(taskButton).toBeVisible()
		await expect(sourceLink).toHaveCount(0)
		await expect(taskLink).toHaveCount(0)
		await reader.shot('table-links-plain-title-and-source')
		await taskButton.click()
		const dialog = p.locator('dialog[open]')
		await expect(dialog.getByText('Source project · ' + sourceTitle, { exact: false })).toBeVisible()
		await expect(dialog.getByRole('link', { name: sourceTitle, exact: true })).toHaveCount(0)
		assert.deepEqual(writes, [])
		console.log(version, 'table task is a button, source project is plain text in table and detail')
		return
	}
	await expect(sourceLink).toHaveAttribute('href', new RegExp('^' + sourcePath + '(?:/\\d+)?$'))
	await expect(taskLink).toHaveAttribute('href', taskPath)
	await expect(row.locator(`a[href="${taskPath}"]`)).toHaveCount(2)
	for (const options of [{ modifiers: ['Control'] }, { button: 'middle' }]) {
		await p.bringToFront()
		await expect.poll(() => p.evaluate(() => document.hasFocus())).toBe(true)
		const [tab] = await Promise.all([
			ctx.waitForEvent('page', { timeout: 8000 }),
			(legacy ? taskLink : taskLink.getByText(title, { exact: true })).click(options),
		]).catch(async (error) => {
			console.log(version, 'task link activation failed', options, new URL(p.url()).pathname)
			await reader.shot('table-links-activation-failure')
			throw error
		})
		await expect(tab.getByRole('heading', { name: title, exact: true })).toBeVisible()
		assert.equal(new URL(tab.url()).origin, base)
		await expect(p).toHaveURL(base + tablePath)
		await expect(p.locator('dialog[open]')).toHaveCount(0)
		await tab.close()
	}
	await reader.shot('table-links-before-click')
	await p.evaluate(() => (window.tableLinksDocument = true))
	await taskLink.press('Enter')
	if (legacy) {
		await expect(p).toHaveURL(base + taskPath)
		await expect(p.getByRole('heading', { name: title, exact: true })).toBeVisible()
		await p.goBack()
	} else {
		const dialog = p.locator('dialog[open]')
		await expect(dialog.getByRole('heading', { name: title, exact: true })).toBeVisible()
		assert(await p.evaluate(() => window.tableLinksDocument))
		await expect(dialog.getByRole('link', { name: sourceTitle, exact: true })).toBeVisible()
		await p.keyboard.press('Escape')
		await expect(dialog).toHaveCount(0)
		await expect(taskLink).toBeFocused()
		const mask = p.getByRole('button', { name: 'Mask for screenshot', exact: true })
		if (!(await mask.isVisible())) await p.getByRole('button', { name: 'Display settings' }).press('Enter')
		await mask.press('Enter')
		await expect(p.locator('main')).not.toContainText(new RegExp(`${sourceTitle}|${title}`))
		await expect(p.locator(`main a[href^="${sourcePath}"], main a[href="${taskPath}"]`)).toHaveCount(0)
		await p.getByRole('button', { name: 'Exit privacy mode', exact: true }).press('Enter')
	}
	await sourceLink.click()
	await expect(p).toHaveURL(new RegExp('^' + base + sourcePath + '(?:/\\d+)?$'))
	await expect(p.getByText(sourceTitle, { exact: true }).first()).toBeVisible()
	assert(await p.evaluate(() => window.tableLinksDocument))
	if (!legacy) {
		const phone = await actor(390, 'reader')
		const mobileTable = phone.p.getByRole('table').first()
		await openPage(phone.p, base + tablePath, mobileTable)
		const titleLink = mobileTable.getByRole('link', { name: title, exact: true })
		await titleLink.tap()
		const heading = phone.p.locator('dialog[open]').getByRole('heading', { name: title, exact: true })
		await expect(heading).toBeVisible()
		const detailSource = phone.p.locator('dialog[open]').getByRole('link', { name: sourceTitle, exact: true })
		await expect(detailSource).toBeVisible()
		await phone.shot('table-links-touch-detail')
		await detailSource.tap()
		await expect(phone.p).toHaveURL(new RegExp('^' + base + sourcePath + '(?:/\\d+)?$'))
		await phone.ctx.close()
	}
	await owner.send(sourcePath + '/users/reader', { method: 'DELETE', status: 204 })
	await reader.send(taskPath, { status: 403 })
	await p.goto(base + tablePath)
	await expect(p.getByRole('table').or(p.getByText(/No tasks|No matching tasks|There are no tasks/i)).first()).toBeVisible()
	await expect(row).toHaveCount(0)
	await expect(sourceLink).toHaveCount(0)
	assert.deepEqual(writes, [])
	await reader.ctx.close()
	await owner.ctx.close()
	console.log(version, 'project links, Ctrl/middle new tabs, keyboard default action, and access revocation passed')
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
	const title = row(p).getByRole('link', { name: document.title, exact: true })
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

async function catalogue() {
	const owner = await actor(1440, 'catalogue-owner')
	const visitor = await actor(320, 'catalogue-viewer')
	const { p, press, shot, create, send, read } = owner
	const catalog = p.locator(legacy ? '.project-overview' : 'main')
	const statusFilter = catalog.getByRole('group', { name: 'Project status', exact: true })
	const option = (name) => statusFilter.getByRole('button', { name: new RegExp('^' + name) })
	const cards = catalog.locator(legacy ? '.project-grid .project-card' : 'article[data-row]')
	const card = ({ id }) => cards.filter({
		has: p.locator('a[href="/projects/' + id + '"], a[href^="/projects/' + id + '/"]'),
	})
	const empty = catalog.locator('[data-empty="no-projects"]')
	await openPage(p, base + '/projects', p.getByRole('heading', { name: /^Projects/ }))
	const emptyState = await empty.waitFor({ state: 'visible', timeout: 2200 }).then(() => true, () => false)
	if (emptyState) {
		await expect(empty).toContainText('No projects yet')
		await expect(statusFilter).toHaveCount(0)
		await expect(catalog.getByText('No projects match the current search and status.')).toHaveCount(0)
		const newProject = catalog.getByRole(legacy ? 'link' : 'button', { name: 'New project', exact: true }).last()
		await press(newProject)
		if (legacy) await expect(p).toHaveURL(/\/projects\/new/)
		else await expect(p.getByRole('dialog', { name: 'Create project', exact: true })).toBeVisible()
	} else {
		await shot('catalogue-without-empty-state')
		console.log(version, 'empty directory lacks the distinct welcome state')
	}
	const active = await create('/projects', { title: 'Catalog active parent' })
	const child = await create('/projects', { title: 'Catalog active child', parent_project_id: active.id })
	const finished = await create('/projects', { title: 'Catalog garden plan', identifier: 'GRDN' })
	const archived = await create('/projects', { title: 'Catalog tax archive' })
	const both = await create('/projects', { title: 'Catalog finished and archived' })
	for (const row of [finished, both]) {
		await create('/projects/' + row.id + '/completion', { completed: true })
		assert.equal((await read('/projects/' + row.id)).is_completed, true)
	}
	for (const row of [archived, both]) {
		await send('/projects/' + row.id, {
			method: 'PATCH', data: [{ op: 'replace', path: '/is_archived', value: true }],
		})
		assert.equal((await read('/projects/' + row.id)).is_archived, true)
	}
	await openPage(p, base + '/projects', card(active))
	await expect(card(active)).toBeVisible()
	if (!legacy && !(await statusFilter.isVisible())) {
		await shot('catalogue-without-status')
		console.log(version, 'archive toggle only; finished project visible under initial filter', await card(finished).isVisible())
	}
	await expect(option('Active')).toHaveAttribute('aria-pressed', 'true')
	await expect(cards).toHaveCount(2)
	await expect(card(child)).toContainText('Catalog active parent')
	for (const [label, count] of [['Active', '2'], ['Completed', '2'], ['Archived', '2'], ['All', '5']]) {
		await expect(option(label).locator(legacy ? '.segment-count' : '.status-count')).toHaveText(count)
	}
	await expect(catalog.getByText(/both completed and archived/)).toBeVisible()
	await press(option('Completed'))
	await expect(cards).toHaveCount(2)
	await expect(card(finished).getByText('Completed', { exact: true })).toBeVisible()
	await expect(card(both)).toBeVisible()
	await press(option('Archived'))
	await expect(cards).toHaveCount(2)
	await expect(card(archived).getByText('Archived', { exact: true })).toBeVisible()
	await expect(card(both)).toBeVisible()
	await press(option('All'))
	await expect(cards).toHaveCount(5)
	const search = catalog.getByRole('searchbox', { name: 'Search projects' })
	await search.fill('grdn')
	await expect(cards).toHaveCount(1)
	await expect(card(finished)).toBeVisible()
	await press(option('Active'))
	await search.fill('tax')
	await expect(catalog.getByText('No projects match the current search and status.')).toBeVisible()
	await press(catalog.getByRole('button', { name: 'Clear Filters', exact: true }))
	await expect(search).toHaveValue('')
	await expect(option('All')).toHaveAttribute('aria-pressed', 'true')
	await expect(cards).toHaveCount(5)
	await p.setViewportSize({ width: 320, height: 800 })
	await p.reload()
	await expect(option('All')).toHaveAttribute('aria-pressed', 'true')
	await expect(cards).toHaveCount(5)
	const cardLefts = await cards.evaluateAll((elements) =>
		elements.map((element) => Math.round(element.getBoundingClientRect().left)))
	assert.equal(new Set(cardLefts).size, 1)
	assert.ok(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
	if (!legacy) {
		for (const label of ['Active', 'Completed', 'Archived', 'All'])
			assert.ok((await option(label).boundingBox()).height >= 44)
	}
	await shot('catalogue-narrow')
	await press(option('Active'))
	await p.reload()
	await expect(option('Active')).toHaveAttribute('aria-pressed', 'true')
	await expect(cards).toHaveCount(2)
	assert.ok(emptyState)
	const activePath = '/projects/' + active.id
	await create(activePath + '/users', { username: 'catalogue-viewer', permission: 0 })
	const shared = visitor.p.locator(legacy ? '.project-grid .project-card' : 'main article[data-row]')
	await openPage(visitor.p, base + '/projects', shared.first())
	await expect(shared).toHaveCount(2)
	await expect(shared.filter({ hasText: 'Catalog active child' })).toBeVisible()
	await expect(visitor.p.locator('main')).not.toContainText('Catalog garden plan')
	await visitor.send(activePath, {
		method: 'PATCH', status: 403,
		data: [{ op: 'replace', path: '/title', value: 'Forbidden title' }],
	})
	await send(activePath + '/users/catalogue-viewer', { method: 'DELETE', status: 204 })
	await visitor.p.reload()
	await expect(visitor.p.locator('[data-empty="no-projects"]')).toBeVisible()
	await expect(shared).toHaveCount(0)
	await expect(visitor.p.locator('main')).not.toContainText('Catalog active parent')
	await visitor.shot('catalogue-revoked')
	await owner.ctx.close()
	await visitor.ctx.close()
	console.log(version, 'catalogue empty, four statuses and counts, overlap, identifier, persistent clear, 320 layout and real reader revocation PASS')
}

async function background() {
	for (const width of [1440, 390]) {
		const owner = await actor(width, 'reader')
		const { p, press, shot, send, read } = owner
		const name = 'Catalog background ' + width
		const { path, view } = await project(owner, name)
		const record = p.locator(legacy ? '.project-grid .project-card' : 'main article[data-row]')
			.filter({ has: p.getByRole('link', { name: new RegExp(name) }) })
		const live = legacy ? p.locator('.app-container-background') : p.locator('.backdrop-picture img')
		const title = legacy
			? p.getByRole('heading', { name, exact: true })
			: p.locator('main .ba-project').filter({ hasText: name })
		const settings = legacy ? p.locator('.project-background-setting') : p.getByRole('heading', { name: 'Project background', exact: true })
		const showSettings = async () => {
			if (legacy) {
				await press(p.locator('.project-title-dropdown .project-title-button'))
			} else await press(p.getByRole('button', { name: 'Project actions', exact: true }))
			await press(p.locator('a[href="' + path + '/settings/background"]'))
			await expect(settings).toBeVisible()
		}
		const openCatalog = async () => {
			await p.goto(base + '/projects')
			await expect(record).toBeVisible()
		}
		const isImage = async (target) => {
			await expect(target).toBeVisible()
			await expect.poll(() => target.evaluate((img) => img.complete && img.naturalWidth > 0)).toBe(true)
		}
		const imageFixture = await readFile(new URL('../../frontend/tests/fixtures/image-blue.png', import.meta.url))
		const file = { name: 'image-blue.png', mimeType: 'image/png', buffer: imageFixture }
		await openPage(p, base + view('list'), title)
		await showSettings()
		const uploaded = p.waitForResponse((response) =>
			response.request().method() === 'PUT' &&
			new URL(response.url()).pathname === '/api/v2' + path + '/backgrounds/upload')
		if (legacy) {
			await settings.locator('input[type="file"]').setInputFiles(file)
			await press(p.getByRole('dialog', { name: 'Choose how to upload images' }).getByRole('button', { name: 'Upload images', exact: true }))
		} else {
			await p.getByLabel('Image file').setInputFiles(file)
			await expect(p.getByRole('img', { name: 'Selected image' })).toBeVisible()
			await press(p.getByRole('button', { name: 'Apply background', exact: true }))
		}
		assert.ok((await uploaded).ok(), 'background upload')
		const fetched = await send(path + '/background')
		assert.deepEqual(await fetched.body(), imageFixture)
		if (legacy) {
			await expect(live).toHaveClass(/is-visible/)
			await expect(live).toHaveCSS('background-image', /url\(/)
			await press(settings.locator('footer.card-footer').getByRole('button', { name: 'Close', exact: true }))
			await expect(settings).toBeHidden()
		} else {
			await expect(p.getByText('Background updated.', { exact: true })).toBeVisible()
			await press(p.getByRole('button', { name: 'Back to project', exact: true }))
		}
		const matchingView = new RegExp(path + '/[0-9]+$')
		await expect(p).toHaveURL(matchingView)
		await p.reload()
		await expect(title).toBeVisible()
		if (legacy) await expect(live).toHaveCSS('background-image', /url\(/)
		else await isImage(live)
		await openCatalog()
		const preview = p.locator('main .cover img')
		const expand = record.getByRole('button', { name: 'Preview ' + name, exact: true })
		if (legacy) await expect(record.locator('.project-background')).toHaveCSS('background-image', /url\(/)
		else {
			await press(expand)
			await isImage(preview)
		}
		await shot('background-before-removal')
		await press(record.getByRole('link', { name: new RegExp(name) }))
		await expect(title).toBeVisible()
		await showSettings()
		const removed = p.waitForResponse((response) =>
			response.request().method() === 'DELETE' &&
			new URL(response.url()).pathname === '/api/v2' + path + '/background')
		if (legacy) await press(p.getByRole('button', { name: 'Remove Background', exact: true }))
		else {
			await press(p.getByRole('button', { name: 'Remove background', exact: true }))
			const question = p.getByRole('dialog', { name: 'Remove this background?' })
			await press(question.getByRole('button', { name: 'Cancel', exact: true }))
			await expect(question).toHaveCount(0)
			await isImage(p.getByRole('img', { name: 'Project background', exact: true }))
			await press(p.getByRole('button', { name: 'Remove background', exact: true }))
			await press(question.getByRole('button', { name: 'Confirm removal', exact: true }))
		}
		assert.ok((await removed).ok(), 'background removal')
		if (legacy) await expect(live).toHaveCSS('background-image', 'none')
		else {
			await expect(p.getByText('Background removed.', { exact: true })).toBeVisible()
			await expect(p.getByRole('img', { name: 'Project background', exact: true })).toHaveCount(0)
			await press(p.getByRole('button', { name: 'Back to project', exact: true }))
		}
		await expect(p).toHaveURL(matchingView)
		await p.reload()
		await expect(title).toBeVisible()
		if (legacy) await expect(live).toHaveCSS('background-image', 'none')
		else await expect(live).toHaveCount(0)
		await openCatalog()
		if (legacy) await expect(record.locator('.project-background')).toHaveCSS('background-image', 'none')
		else {
			await press(expand)
			await expect(p.locator('main .preview')).toBeVisible()
			await expect(preview).toHaveCount(0)
		}
		assert.ok(!(await read(path)).background_information)
		await shot('background-after-removal')
		console.log(version, width, 'original background bytes, project and directory previews after upload and remove, reload PASS')
		await owner.ctx.close()
	}
}

async function layouts() {
	const owner = await actor(1440, 'reader')
	const viewer = await actor(390)
	const { p, press, shot, create, send, read } = owner
	const { path } = await project(owner, 'Lab view management')
	const settings = base + path + '/settings/views'
	const task = await create(path + '/tasks', { title: 'Task survives view removal' })
	const alt = await create(path + '/views', { title: 'Survey view', view_kind: 'list' })
	const update = path + '/views/' + alt.id
	const order = async () => (await read(path)).views.map(({ id }) => id)
	const starting = await order()
	const altIndex = starting.indexOf(alt.id)
	assert.ok(altIndex > 0)
	const heading = p.getByRole('heading', { name: legacy ? 'Edit views' : /^Manage views/ })
	await openPage(p, settings, heading)
	await expect(heading).toBeVisible()
	const up = p.getByRole('button', { name: 'Move Survey view up', exact: true })
	const down = p.getByRole('button', { name: 'Move Survey view down', exact: true })
	if (!legacy && !(await up.isVisible())) {
		await shot('layouts-without-adjacent-move')
		console.log(version, 'view list offers no adjacent move control; raw Position input', await p.getByLabel('Position', { exact: true }).isVisible())
	}
	await expect(up).toBeVisible()
	const moves = []
	p.on('request', (request) => {
		if (new URL(request.url()).pathname === '/api/v2' + update &&
			['PATCH', 'PUT', 'DELETE'].includes(request.method())) moves.push(request.method())
	})
	await up.focus()
	await p.keyboard.press('Enter')
	await expect.poll(order).toEqual(starting.toSpliced(altIndex - 1, 2, starting[altIndex], starting[altIndex - 1]))
	const rows = p.locator(legacy ? '.table .view-title' : '[data-view-id] .entry')
	await expect(rows.nth(altIndex - 1)).toContainText('Survey view')
	assert.equal(moves.length, 1)
	await p.setViewportSize({ width: 390, height: 800 })
	await p.reload()
	await expect(rows.nth(altIndex - 1)).toContainText('Survey view')
	if (!legacy) {
		assert.ok((await down.boundingBox()).height >= 44)
		const onlyWrite = 'PATCH'
		let realStatus
		let obscure = true
		await p.route('**/api/v2' + update, async (route) => {
			if (!obscure || route.request().method() !== onlyWrite) return route.continue()
			obscure = false
			realStatus = (await route.fetch()).status()
			await route.fulfill({ status: 503, json: { message: 'Lab gateway failed to return the response' } })
		})
		await press(down)
		const alert = p.getByRole('alert').filter({ hasText: 'Could not confirm the change' })
		await expect(alert).toBeVisible()
		assert.equal(realStatus, 200)
		await expect(down).toHaveAttribute('aria-disabled', 'true')
		assert.equal(moves.length, 2)
		await down.evaluate((button) => button.click())
		assert.equal(moves.length, 2)
		assert.deepEqual(await order(), starting)
		await shot('layouts-unknown-receipt')
		const refresh = p.waitForResponse((response) =>
			response.request().method() === 'GET' &&
			new URL(response.url()).pathname === '/api/v2/projects' && response.status() === 200)
		await press(alert.getByRole('button', { name: 'Reload', exact: true }))
		await refresh
		await expect(alert).toHaveCount(0)
		await expect(rows.nth(altIndex)).toContainText('Survey view')
		await expect(down).toHaveAttribute('aria-disabled', 'true')
	} else {
		await press(down)
		await expect.poll(order).toEqual(starting)
		await expect(rows.nth(altIndex)).toContainText('Survey view')
	}
	const other = legacy
		? viewer.p.locator('.table .view-title').filter({ hasText: 'Survey view' })
		: viewer.p.getByRole('link', { name: 'Survey view', exact: true })
	await create(path + '/users', { username: 'mapper', permission: 0 })
	await openPage(viewer.p, settings, other)
	await expect(other).toBeVisible()
	await expect(viewer.p.getByRole('button', { name: 'Move Survey view up', exact: true })).toHaveCount(0)
	await expect(viewer.p.getByRole('button', { name: legacy ? 'Create view' : 'New view', exact: true })).toHaveCount(0)
	await viewer.send(update, {
		method: 'PATCH', status: 403,
		data: [{ op: 'replace', path: '/title', value: 'Forbidden view' }],
	})
	await viewer.shot('layouts-read-only')
	if (legacy) {
		await press(p.locator('.table tbody tr').filter({ hasText: 'Survey view' }).getByRole('button', { name: 'Delete this view', exact: true }))
		const dialog = p.getByRole('dialog').filter({ hasText: 'Delete this view' })
		await press(dialog.getByRole('button', { name: 'Do it!', exact: true }))
	} else {
		await press(p.locator('[data-view-id="' + alt.id + '"]').getByRole('button', { name: 'Survey view', exact: true }))
		await press(p.getByRole('button', { name: 'Delete view', exact: true }))
		const dialog = p.getByRole('dialog', { name: 'Delete view', exact: true })
		await press(dialog.getByRole('button', { name: 'Delete permanently', exact: true }))
		await expect(p.getByText('View removed. Project tasks are intact.', { exact: true })).toBeVisible()
	}
	await expect.poll(order).toEqual(starting.filter((id) => id !== alt.id))
	assert.equal((await read('/tasks/' + task.id)).title, task.title)
	await owner.ctx.close()
	await viewer.ctx.close()
	console.log(version, 'keyboard move, persistent order, 390 reader and denied direct edit, confirmed delete retains project task PASS')
}

async function filterRail() {
	const owner = await actor(1440, 'reader')
	const { p, press, shot, create, send, read } = owner
	const source = await project(owner, 'Sidebar filter source')
	const title = 'Rail filter sentinel'
	const rule = { filter: 'project = ' + source.path.split('/').at(-1) + ' && done = false' }
	const filter = await create('/filters', { title, filters: rule })
	const id = -filter.id - 1
	const path = '/filters/' + filter.id
	const projects = await read('/projects?per_page=50')
	assert.ok(projects.items.some((project) => project.id === id && project.title === title))
	const sidebar = p.getByRole('button', { name: 'Toggle sidebar', exact: true })
	const rail = p.getByRole('region', { name: 'Saved filters', exact: true })
	const legacyItems = p.locator('.list-menu .navigation-item').filter({ hasText: title })
	const star = rail.getByRole('button', { name: 'Favorite filter · ' + title, exact: true })
	const ensureRail = async () => {
		if (legacy) {
			await expect(legacyItems.first()).toBeVisible()
			return
		}
		await expect(sidebar).toBeVisible()
		if ((await sidebar.getAttribute('aria-expanded')) !== 'true') await press(sidebar)
	}
	let reads = 0
	const writes = []
	p.on('request', (request) => {
		if (new URL(request.url()).pathname !== '/api/v2' + path) return
		if (request.method() === 'GET') reads++
		if (request.method() === 'PATCH') writes.push(request.method())
	})
	await openPage(p, base + '/projects', p.getByRole('heading', { name: /^Projects/ }))
	await ensureRail()
	let oldStar = legacyItems.first().locator('.favorite')
	if (legacy) await legacyItems.first().hover()
	else {
		try {
			await expect(star).toBeVisible()
		} catch (error) {
			await shot('filters-rail-missing')
			console.log(version, 'private filter exists in authorized catalog response but has no sidebar item')
			throw error
		}
		assert.equal(reads, 0)
		await star.focus()
	}
	const saved = p.waitForResponse((response) =>
		response.request().method() === 'PATCH' && new URL(response.url()).pathname === '/api/v2' + path)
	if (legacy) await press(oldStar)
	else await p.keyboard.press('Enter')
	assert.ok((await saved).ok())
	await expect.poll(async () => (await read(path)).is_favorite).toBe(true)
	if (legacy) await expect(legacyItems.locator('.favorite.is-favorite')).toHaveCount(2)
	else {
		await expect(star).toHaveAttribute('aria-pressed', 'true')
		await expect(star).toBeFocused()
		assert.equal(writes.length, 1)
	}
	await p.reload()
	await ensureRail()
	if (legacy) {
		await expect(legacyItems.locator('.favorite.is-favorite')).toHaveCount(2)
		await legacyItems.first().hover()
		oldStar = legacyItems.first().locator('.favorite.is-favorite')
		await press(oldStar)
		await expect(legacyItems.locator('.favorite:not(.is-favorite)')).toHaveCount(1)
	} else {
		await expect(star).toHaveAttribute('aria-pressed', 'true')
		await press(rail.getByRole('link', { name: title, exact: true }))
		await expect(p).toHaveURL(new RegExp('/projects/' + id + '(?:/[0-9]+)?$'))
		await expect(rail.getByRole('link', { name: title, exact: true })).toHaveAttribute('aria-current', 'page')
		await expect(p.locator('main .ba-project').filter({ hasText: title })).toBeVisible()
		await press(p.getByRole('button', { name: 'Mask for screenshot', exact: true }))
		await expect(p.getByRole('dialog', { name: 'Private screenshot preview' })).toBeVisible()
		await expect(rail).toHaveCount(0)
		await p.keyboard.press('Escape')
		await expect(rail.getByRole('link', { name: title, exact: true })).toBeVisible()
		await p.goBack()
		await expect(p).toHaveURL(base + '/projects')
		let realStatus
		await p.route('**/api/v2' + path, async (route) => {
			if (route.request().method() !== 'PATCH' || realStatus !== undefined) return route.continue()
			realStatus = (await route.fetch()).status()
			await route.abort('failed')
		})
		await press(star)
		const feedback = rail.getByRole('alert').filter({ hasText: 'Could not confirm the favorite' })
		await expect(feedback).toBeVisible()
		assert.equal(realStatus, 200)
		await expect(star).toHaveAttribute('aria-disabled', 'true')
		assert.equal(writes.length, 2)
		await star.evaluate((node) => node.click())
		assert.equal(writes.length, 2)
		await press(feedback.getByRole('button', { name: 'Refresh filters', exact: true }))
		await expect(feedback).toHaveCount(0)
		await expect(star).toHaveAttribute('aria-pressed', 'false')
	}
	await expect.poll(async () => !!(await read(path)).is_favorite).toBe(false)
	if (!legacy) {
		const other = await actor(320, 'mapper')
		await other.send(path, { status: 403 })
		await other.p.goto(base + '/projects')
		await other.press(other.p.locator('[data-open-navigation]'))
		await expect(other.p.getByRole('dialog', { name: 'Navigation' })).not.toContainText(title)
		await other.ctx.close()
		const stored = await read(path)
		await send(path, {
			method: 'DELETE', status: 204, headers: { 'X-Astering-Filter-Updated': stored.updated },
		})
		await press(star)
		await expect(rail.getByRole('alert')).toContainText('This filter is unavailable')
		await expect(rail.getByRole('link', { name: title, exact: true })).toHaveCount(0)
		assert.equal(writes.length, 2)
	}
	await shot('filters-sidebar-desktop')
	await owner.ctx.close()
	console.log(version, 'sidebar real favorite and unfavorite, reload, private scope PASS')

	if (legacy) return
	const mobile = await actor(320, 'reader')
	const min = await mobile.create('/filters', { title: 'Second page filter', filters: rule })
	for (let i = 0; i !== 7; i++) await mobile.create('/filters', { title: 'Nearby rule ' + i, filters: rule })
	await mobile.p.goto(base + '/projects')
	const open = mobile.p.locator('[data-open-navigation]')
	const nav = mobile.p.getByRole('dialog', { name: /^(Navigation|导航)$/ })
	const filters = nav.getByRole('region', { name: 'Saved filters', exact: true })
	await mobile.press(open)
	await expect(filters.locator('[data-filter-star]')).toHaveCount(6)
	await mobile.press(filters.getByRole('button', { name: 'Next filters', exact: true }))
	const mobileStar = filters.getByRole('button', { name: 'Favorite filter · Second page filter', exact: true })
	await expect(mobileStar).toBeVisible()
	await mobile.press(nav.getByRole('button', { name: 'Close', exact: true }))
	await mobile.press(open)
	await expect(mobileStar).toBeVisible()
	assert.ok((await mobileStar.boundingBox()).height >= 44)
	await mobile.press(mobileStar)
	await expect(mobileStar).toHaveAttribute('aria-pressed', 'true')
	await expect(filters.locator('[data-filter-star]')).toHaveCount(6)
	assert.equal((await mobile.read('/filters/' + min.id)).is_favorite, true)
	await mobile.shot('filters-sidebar-mobile')
	await mobile.press(nav.getByRole('button', { name: 'Close', exact: true }))
	await mobile.p.evaluate(() => (globalThis.initialDocument = true))
	await mobile.press(mobile.p.locator('.identity'))
	await mobile.press(mobile.p.getByRole('button', { name: 'Remember and switch', exact: true }))
	await expect(mobile.p.locator('#password')).toBeVisible()
	await expect(filters).toHaveCount(0)
	await mobile.p.locator('input[autocomplete=username]').fill('mapper')
	await mobile.p.locator('#password').fill(password)
	await mobile.press(mobile.p.getByRole('button', { name: 'Sign in', exact: true }))
	await expect(open).toBeVisible()
	assert.ok(await mobile.p.evaluate(() => globalThis.initialDocument))
	await mobile.press(open)
	await expect(nav).not.toContainText('Second page filter')
	await expect(nav).not.toContainText('Nearby rule')
	await mobile.ctx.close()
	console.log(version, '320 real tap and saved page, six rows mounted, favorite returns to first page, same-document account switch PASS')
}

async function savedHierarchy() {
	for (const [width, parentPriority, childPriority] of [[1440, 5, 1], [320, 1, 5]]) {
		const owner = await actor(width, 'reader')
		const { p, read, send, create, shot } = owner
		const source = await project(owner, 'Hierarchy source ' + width)
		const parent = await create(source.path + '/tasks', { title: 'Priority parent ' + width, priority: parentPriority })
		const child = await create(source.path + '/tasks', { title: 'Priority child ' + width, priority: childPriority })
		await send('/tasks/' + parent.id + '/relations', {
			method: 'POST', status: 201,
			data: { relation_kind: 'subtask', other_task_id: child.id },
		})
		const rule = 'project = ' + source.path.split('/').at(-1) + ' && done = false && priority = 5'
		const filter = await create('/filters', {
			title: 'Priority filter ' + width,
			filters: { filter: rule, filter_include_nulls: false, s: '' },
		})
		const projection = '/projects/' + (-filter.id - 1)
		const virtual = await read(projection)
		const list = virtual.views.find((item) => item.view_kind === 'list')
		assert.ok(list)
		const parentLink = legacy
			? p.locator('.tasks .task-link').filter({ hasText: parent.title })
			: p.locator('[data-open="' + parent.id + '"]')
		const childLink = legacy
			? p.locator('.tasks .task-link').filter({ hasText: child.title })
			: p.locator('[data-open="' + child.id + '"]')
		await openPage(p, base + projection + '/' + list.id, childLink)
		await expect(childLink).toBeVisible()
		await expect(childLink).toHaveCount(1)
		await expect(parentLink).toHaveCount(parentPriority === 5 ? 1 : 0)
		if (legacy) {
			await expect(p.locator('.subtask-nested .task-link').filter({ hasText: child.title }))
				.toHaveCount(parentPriority === 5 ? 1 : 0)
		} else {
			const childRow = p.locator('[data-row="' + child.id + '"]')
			const depth = await childRow.evaluate((node) => node.style.getPropertyValue('--depth'))
			assert.equal(depth, parentPriority === 5 ? '1' : '0')
		}
		await shot('saved-hierarchy')
		await p.reload()
		await expect(childLink).toHaveCount(1)
		await expect(parentLink).toHaveCount(parentPriority === 5 ? 1 : 0)
		const viewer = await actor(width, 'mapper')
		await viewer.send('/filters/' + filter.id, { status: 403 })
		await viewer.ctx.close()
		await owner.ctx.close()
		console.log(version, width, parentPriority === 5 ? 'non-matching child nested once' : 'matching child at root, parent hidden', 'PASS')
	}
}

async function savedProjection() {
	const { source, target, task, virtual, fakeBoard } = JSON.parse(process.env.APP_PROJECTION_FIXTURE)
	for (const value of [source, target, task, virtual, fakeBoard]) assert.ok(Number.isSafeInteger(value))
	const owner = await actor(1440, 'reader')
	const { p, read, send, press, shot } = owner
	const sourcePath = '/projects/' + source
	const filterPath = '/projects/' + virtual
	const favoritePath = '/projects/-1/-1'
	const sourceView = (await read(sourcePath)).views.find((view) => view.view_kind === 'kanban')
	const filterView = (await read(filterPath)).views.find((view) => view.view_kind === 'kanban')
	assert.ok(sourceView && filterView)
	const sourceBoard = sourcePath + '/' + sourceView.id
	const filterBoard = filterPath + '/' + filterView.id
	const sourceApi = sourcePath + '/views/' + sourceView.id + '/buckets/tasks'
	const filterApi = filterPath + '/views/' + filterView.id + '/buckets/tasks'
	const favoriteBoard = '/projects/-1/views/' + fakeBoard + '/buckets/tasks'
	const bucketItem = async (path) => (await read(path)).items.flatMap((bucket) => bucket.tasks ?? []).find((item) => item.id === task)
	const favoriteTitle = async () => {
		const title = (await bucketItem(favoriteBoard))?.title
		if (!legacy) {
			const favorites = await read('/projects/-1/views/-1/tasks')
			assert.equal(favorites.items.find((item) => item.id === task)?.title, title)
		}
		return title
	}
	const detail = p.getByRole('dialog', { name: 'Task details', exact: true })
	const record = (title, board = false) => legacy
		? p.locator(board ? '.kanban .bucket .tasks .task' : '.tasks .task').filter({ hasText: title })
		: p.locator('[data-open="' + task + '"]').filter({ hasText: title })
	const oldTitle = 'Before projection edit'
	const favoriteEdit = 'Edited from Favorites'
	const filteredEdit = 'Edited from saved Kanban'
	async function rename(old, next, board = false) {
		const tile = record(old, board)
		await expect(tile).toBeVisible()
		await press(legacy ? tile.getByText(old, { exact: true }) : tile)
		if (legacy) {
			const heading = p.locator('.task-view h1[contenteditable]')
			await heading.fill(next)
			await heading.press('Enter')
		} else {
			await press(detail.getByRole('button', { name: 'Rename', exact: true }))
			const heading = detail.getByLabel('Task title')
			await heading.fill(next)
			await heading.press('Enter')
			await expect(detail.getByRole('heading', { name: next, exact: true })).toBeVisible()
			await press(detail.getByRole('button', { name: 'Close', exact: true }).first())
		}
		await expect.poll(async () => (await read('/tasks/' + task)).title).toBe(next)
	}

	assert.equal(await favoriteTitle(), oldTitle)
	await openPage(p, base + favoritePath, record(oldTitle))
	await rename(oldTitle, favoriteEdit)
	assert.equal(await favoriteTitle(), favoriteEdit)
	if (legacy) await openPage(p, base + favoritePath, record(favoriteEdit))
	await expect(record(favoriteEdit)).toBeVisible()
	await p.reload()
	await expect(record(favoriteEdit)).toBeVisible()
	await expect(record(oldTitle)).toHaveCount(0)
	await shot('favorite-edit')

	await openPage(p, base + filterBoard, record(favoriteEdit, true))
	await rename(favoriteEdit, filteredEdit, true)
	assert.equal((await bucketItem(filterApi))?.title, filteredEdit)
	assert.equal(await favoriteTitle(), filteredEdit)
	assert.equal((await bucketItem(sourceApi))?.title, filteredEdit)
	if (legacy) await openPage(p, base + filterBoard, record(filteredEdit, true))
	await expect(record(filteredEdit, true)).toBeVisible()
	await p.reload()
	await expect(record(filteredEdit, true)).toBeVisible()
	await expect(record(favoriteEdit, true)).toHaveCount(0)
	await shot('saved-board-edit')

	await openPage(p, base + sourceBoard, record(filteredEdit, true))
	await press(record(filteredEdit, true))
	if (legacy) {
		await press(p.locator('.task-view .action-buttons .button').filter({ hasText: /^Move$/ }))
		const targetInput = p.locator('.task-view .content.details .field .multiselect.control .input-wrapper input')
		await targetInput.click()
		await targetInput.pressSequentially('Projection destination', { delay: 20 })
		await press(p.locator('.task-view .content.details .field .multiselect.control .search-results > *').first())
		await expect(p.locator('.global-notification')).toContainText('Success')
		await p.goBack()
	} else {
		await press(detail.getByRole('button', { name: 'Move to project', exact: true }))
		const move = p.getByRole('dialog', { name: 'Move to project', exact: true })
		await move.getByRole('searchbox', { name: 'Find destination' }).fill('Projection destination')
		await move.getByRole('radio', { name: /Projection destination/ }).check()
		await press(move.getByRole('button', { name: 'Move task', exact: true }))
	}
	await expect(p).toHaveURL(base + sourceBoard)
	await expect(p.locator(legacy ? '.kanban .bucket' : '.ba-board').first()).toBeVisible()
	await expect(record(filteredEdit, true)).toHaveCount(0)
	assert.equal(await bucketItem(sourceApi), undefined)
	const stored = await read('/tasks/' + task)
	assert.equal(stored.project_id, target)
	assert.equal(stored.is_favorite, true)
	if (!legacy) {
		const sidebar = p.getByRole('button', { name: 'Toggle sidebar', exact: true })
		if ((await sidebar.getAttribute('aria-expanded')) !== 'true') await press(sidebar)
	}
	const favoriteLink = legacy
		? p.locator('li[data-project-id="-1"] .list-menu-link').first()
		: p.locator('#rail a[href="/projects/-1"]').first()
	await press(favoriteLink)
	await expect(record(filteredEdit)).toBeVisible()
	await p.reload()
	await expect(record(filteredEdit)).toBeVisible()
	await shot('favorite-after-move')
	await p.goto(base + sourceBoard)
	await expect(p.locator(legacy ? '.kanban .bucket' : '.ba-board').first()).toBeVisible()
	await expect(record(filteredEdit, true)).toHaveCount(0)
	await owner.ctx.close()
	console.log(version, 'favorite list and saved Kanban editing, raw stored responses, real move and refresh PASS')
}

async function virtualCatalogue() {
	const owner = await actor(1440, 'reader')
	const { p, create, read, press, shot } = owner
	const source = await project(owner, 'Union directory project')
	const task = await create(source.path + '/tasks', { title: 'Starred directory task', is_favorite: true })
	assert.equal((await read('/tasks/' + task.id)).is_favorite, true)
	const filters = []
	for (let index = 0; index < 8; index++) {
		filters.push(await create('/filters', {
			title: index === 0 ? 'Union directory only filter' : 'Nearby directory rule ' + index,
			filters: { filter: 'project = ' + source.path.split('/').at(-1) + ' && done = false' },
		}))
	}
	const catalog = p.locator(legacy ? '.project-overview' : 'main')
	const section = catalog.getByRole('region', { name: 'Favorites and saved filters', exact: true })
	const search = catalog.getByRole('searchbox', { name: 'Search projects', exact: true })
	const group = catalog.getByRole('group', { name: 'Project status', exact: true })
	const status = (name) => group.getByRole('button', { name: new RegExp('^' + name) })
	const title = 'Union directory only filter'
	const row = section.getByRole('link', { name: title, exact: true })
	const filterApi = '/api/v2/filters/' + filters[0].id
	let details = 0
	p.on('request', (request) => {
		if (new URL(request.url()).pathname === filterApi && request.method() === 'GET') details++
	})
	await openPage(p, base + '/projects', search)
	try {
		await expect(section).toBeVisible()
	} catch (error) {
		await shot('catalogue-no-virtual-section')
		throw error
	}
	const basic = (await read('/projects?per_page=50')).items
	const count = basic.filter((item) => item.id > 0).length
	await expect(status('All').locator(legacy ? '.segment-count' : '.status-count')).toHaveText(String(count))
	await press(status('Completed'))
	await expect(section).toHaveCount(0)
	await press(status('Archived'))
	await expect(section).toHaveCount(0)
	await press(status('All'))
	await expect(section).toBeVisible()
	await search.fill('union directory')
	await expect(row).toBeVisible()
	await expect(section.getByText('Nearby directory rule 1', { exact: true })).toHaveCount(0)
	await expect(catalog.getByRole('link', { name: /Union directory project/ })).toBeVisible()
	await search.fill('Favorites')
	await expect(section.getByRole('link', { name: /Favorites|Starred tasks/ })).toBeVisible()
	await expect(row).toHaveCount(0)
	await search.fill('')
	assert.equal(details, 0)
	if (!legacy) {
		await p.setViewportSize({ width: 320, height: 900 })
		await expect(section.getByRole('link')).toHaveCount(6)
		await press(section.getByRole('button', { name: 'Next filters', exact: true }))
		await expect(section.getByRole('link')).toHaveCount(Math.min(basic.filter((item) => item.id < 0).length - 6, 6))
		const last = section.getByRole('link').last()
		const href = await last.getAttribute('href')
		assert.ok((await last.boundingBox()).height >= 44)
		assert.ok(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
		await shot('catalogue-virtual-second-page')
		await press(last)
		await expect(p).toHaveURL(base + href)
		await p.goBack()
		await expect(section.getByRole('link').last()).toHaveAttribute('href', href)
		await expect(section.getByRole('link').last()).toBeFocused()
	}
	await shot('catalogue-virtual-projects')
	const other = await actor(390, 'mapper')
	await other.send('/filters/' + filters[0].id, { status: 403 })
	await other.p.goto(base + '/projects')
	await expect(other.p.locator('main')).not.toContainText(title)
	await other.ctx.close()
	await owner.ctx.close()
	console.log(version, 'directory separated virtual projects, active/all status, shared search, zero detail GET and private permission PASS')
}

async function mobilePages() {
	const owner = await actor(360, 'reader')
	const { p, read, create, press, shot } = owner
	await p.setViewportSize({ width: 360, height: 800 })
	const name = 'Mobile project with four views'
	const { path, view } = await project(owner, name)
	const date = new Date().toISOString().slice(0, 10)
	const task = await create(path + '/tasks', {
		title: 'Mobile task with a useful title',
		start_date: date + 'T09:00:00Z',
		end_date: date + 'T10:00:00Z',
	})
	const writes = []
	p.on('request', (request) => {
		const endpoint = new URL(request.url()).pathname
		if (!['GET', 'HEAD'].includes(request.method()) && /^\/api\/v2\/(projects|tasks|ai|user\/settings)(\/|$)/.test(endpoint))
			writes.push(request.method())
	})
	const widths = {}
	async function fits(name, ready) {
		await expect(ready).toBeVisible()
		await p.evaluate(async () => {
			await document.fonts.ready
			await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))
		})
		const size = await p.evaluate(() => [innerWidth, document.documentElement.scrollWidth])
		assert.equal(size[0], 360)
		assert.ok(size[1] <= size[0] + 1, name + ' overflow ' + size.join('/'))
		widths[name] = size[1]
		await shot('mobile-pages-' + name)
	}
	const menu = p.locator(legacy ? '.menu-show-button:visible' : '[data-open-navigation]:visible').first()
	await openPage(p, base + '/', menu)
	await fits('home', menu)
	await p.evaluate(() => (document.documentElement.dataset.mobileJourney = 'open'))
	await press(menu)
	const drawer = p.locator(legacy ? '#app-sidebar.is-active' : '#mobile-menu[open]')
	const arona = drawer.getByRole('link', { name: /^(Arona|阿罗娜)$/ })
	await fits('navigation', arona)
	await press(arona)
	await expect(p).toHaveURL(base + '/ai')
	await fits('assistant', legacy ? p.locator('[data-tour="ai-prompt"]') : p.getByRole('textbox', { name: 'Message Arona' }))
	assert.equal(await p.evaluate(() => document.documentElement.dataset.mobileJourney), 'open')

	const directory = p.locator(legacy ? '.project-overview' : 'main').getByRole('link', { name: new RegExp(name) }).first()
	await openPage(p, base + '/projects', directory)
	await fits('directory', directory)
	for (const kind of ['list', 'gantt', 'table', 'kanban']) {
		const selector = legacy ? '.project-' + kind : kind === 'kanban' ? '[data-board]' : '[data-view="' + kind + '"]'
		const item = p.locator(selector).getByText(task.title, { exact: true }).first()
		await openPage(p, base + view(kind), item)
		await fits(kind, item)
	}
	const details = '/tasks/' + task.id
	const title = p.locator(legacy ? '.task-view' : 'dialog.detail').getByRole('heading', { name: task.title, exact: true })
	await openPage(p, base + details, title)
	await fits('task', title)
	const profile = p.locator(legacy ? '.general-settings-form input[type="text"]' : '.account-general input[autocomplete="name"]').first()
	await openPage(p, base + '/user/settings/general', profile)
	await fits('settings', profile)
	await openPage(p, base + details, title)
	await expect(title).toHaveText(task.title)
	assert.equal((await read(details)).title, task.title)
	assert.deepEqual(writes, [])
	await owner.ctx.close()
	console.log(version, '360 mobile pages PASS', widths)
}

try {
	await {
		gantt, table, 'table-links': tableLinks, list, listperf, privacy, catalogue, background, layouts, virtualcatalogue: virtualCatalogue,
		filterrail: filterRail, hierarchy: savedHierarchy, projection: savedProjection, 'mobile-pages': mobilePages,
	}[suite]()
	assert.deepEqual(external, [])
} finally {
	await browser.close()
}
