import assert from 'node:assert/strict'
import { join } from 'node:path'
import { chromium, expect as baseExpect } from '@playwright/test'

const {
	LAB_ORIGIN: base,
	LAB_DATABASE: database,
	APP_EVIDENCE: folder,
	APP_VERSION: version,
	PROJECT_FORM_SUITE: suite,
	SYNTHETIC_LAB_LOGIN: password,
} = process.env
assert.match(base, /^http:\/\/127\.0\.0\.1:[1-9]\d+$/)
assert.match(database, /^rehearsal_[0-9a-f]{12}_b$/)
assert.ok(password && !process.env.DATABASE_URL)
const legacy = version === 'legacy'
const expect = baseExpect.configure({ timeout: 12_000 })
const browser = await chromium.launch()
const origin = base + '/api/v2'
const button = (root, name) => root.getByRole('button', { name, exact: true })
let current

async function actor(username, width, height = 900) {
	const mobile = width < 500
	const context = await browser.newContext({
		viewport: { width, height },
		hasTouch: mobile,
		isMobile: mobile,
		locale: 'en-US',
		reducedMotion: 'reduce',
		serviceWorkers: 'block',
	})
	await context.route('**/*', (route) =>
		new URL(route.request().url()).origin === base ? route.continue() : route.abort(),
	)
	const login = await context.request.post(origin + '/login', { data: { username, password } })
	assert.equal(login.status(), 200)
	const { token } = await login.json()
	const request = async (path, method, data, statuses = [200]) => {
		const response = await context.request.fetch(origin + path, {
			headers: { Authorization: 'Bearer ' + token },
			method,
			data,
			maxRedirects: 0,
		})
		assert.ok(
			statuses.includes(response.status()),
			`${method ?? 'GET'} ${path} returned ${response.status()}`,
		)
		return response
	}
	await request('/user/settings/general', 'PATCH', { language: 'en', timezone: 'UTC' }, [200, 204, 304])
	await context.addInitScript(
		({ base, token }) => {
			if (!token) return
			localStorage.setItem('API_URL', base)
			localStorage.setItem('token', token)
		},
		{ base, token: legacy ? token : '' },
	)
	const page = await context.newPage()
	page.setDefaultTimeout(13_000)
	const api = async (...args) => (await request(...args)).json()
	const watch = { writes: [], errors: [], diagnostics: [] }
	page.on('pageerror', (error) => watch.errors.push(error.name))
	page.on('requestfailed', (request) => {
		const { pathname } = new URL(request.url())
		if (pathname.startsWith('/assets/') && watch.diagnostics.length < 6)
			watch.diagnostics.push(request.failure()?.errorText)
	})
	page.on('request', (request) => {
		const { pathname } = new URL(request.url())
		if (request.method() !== 'GET' && /\/api\/v2\/projects\/\d+\/views(?:\/\d+)?$/.test(pathname))
			watch.writes.push({ method: request.method(), pathname })
	})
	const open = async (path, locator) => {
		current = page
		await page.goto(base + path)
		const retry = button(page, 'Reload page')
		await expect(locator.or(retry).first()).toBeVisible()
		if (await retry.isVisible()) {
			console.log(version, 'initial read displayed a reload prompt', watch.diagnostics)
			await retry.click()
		}
		await expect(locator).toBeVisible()
	}
	const shot = async (name) => {
		await page.evaluate(() => document.fonts.ready)
		await page.screenshot({ path: join(folder, name + '-' + width + '.png'), animations: 'disabled' })
	}
	const press = (node) => (mobile ? node.tap() : node.click())
	return { context, page, request, api, open, shot, press, watch }
}

function form(person, project) {
	const { page, press } = person
	const heading = page.getByRole('heading', { name: legacy ? 'Edit views' : /^Manage views/ })
	const name = page.getByLabel(legacy ? 'Title' : 'View name', { exact: true })
	const rule = legacy
		? page.locator('form .filter-input [contenteditable=true]').first()
		: page.getByLabel('View filter', { exact: true })
	const search = legacy ? rule : page.getByLabel('Search task text', { exact: true })
	const include = page.getByRole('checkbox', { name: /include tasks.*(?:have a value|missing values)/i })
	const setInclude = async (value) => {
		if ((await include.isChecked()) === value) return
		await press(legacy ? include.locator('xpath=..') : include)
		if (value) await expect(include).toBeChecked()
		else await expect(include).not.toBeChecked()
	}
	const add = button(page, legacy ? 'Create view' : 'New view')
	const submit = (creating) => button(page, legacy ? (creating ? 'Create view' : 'Save') : 'Save view')
	const select = (kind) =>
		legacy
			? page.getByLabel('Kind', { exact: true }).selectOption(kind)
			: press(button(page.locator('form'), { list: 'List', table: 'Table', gantt: 'Gantt' }[kind]))
	const row = (title) => page.locator(legacy ? 'tbody tr' : '[data-view-id]').filter({ hasText: title })
	const edit = async (title) => {
		const option = legacy ? button(row(title), 'Edit this view') : button(row(title), title)
		await press(option)
		await expect(name).toHaveValue(title)
	}
	const open = () => person.open(`${project}/settings/views`, heading)
	const persist = async (creating, status) => {
		if (creating && legacy) await rule.blur()
		const [response] = await Promise.all([
			page.waitForResponse(
				(response) =>
					(creating
						? response.request().method() === 'POST'
						: ['PUT', 'PATCH'].includes(response.request().method())) &&
					new URL(response.url()).pathname.startsWith('/api/v2' + project + '/views'),
			),
			press(submit(creating)),
		])
		if (status !== undefined) assert.equal(response.status(), status)
		return response
	}
	return { heading, name, rule, search, include, setInclude, add, submit, select, row, edit, open, persist }
}

async function filterForms() {
	const owner = await actor('reader', 1440)
	const mobile = await actor('reader', 320)
	const { id } = await owner.api('/projects', 'POST', { title: 'Shoreline survey' }, [201])
	const space = '/projects/' + id
	const task = (title, fields = {}) => owner.api(space + '/tasks', 'POST', { title, ...fields }, [201])
	const target = await task('Red buoy measurement', { priority: 3, due_date: '2031-02-01T10:00:00Z' })
	const second = await task('Red buoy maintenance', { priority: 1 })
	await task('Weather station result', { priority: 3 })
	const view = form(owner, space)
	await view.open()
	await owner.press(view.add)
	await view.name.fill('Buoy text search')
	await view.select('list')
	if (await view.search.isVisible()) await view.search.fill('Red buoy')
	else {
		await owner.shot('legacy-search-field-missing')
		await view.rule.fill('Red buoy')
	}
	const created = await (await view.persist(true, 201)).json()
	assert.equal(created.view_kind, 'list')
	assert.equal(created.filter?.s, 'Red buoy')
	assert.ok(!created.filter?.filter)
	const path = `${space}/views/${created.id}`
	const list = async () => (await owner.api(path + '/tasks')).items.map((item) => item.id)
	assert.deepEqual(new Set(await list()), new Set([target.id, second.id]))
	await owner.shot('view-list-search-saved')

	const phoneForm = form(mobile, space)
	await phoneForm.open()
	await phoneForm.edit('Buoy text search')
	if (legacy) await expect(phoneForm.search).toHaveText('Red buoy')
	else await expect(phoneForm.search).toHaveValue('Red buoy')
	await phoneForm.name.fill('Dated inspection records')
	await phoneForm.select('table')
	if (!legacy) await phoneForm.search.clear()
	await phoneForm.rule.fill("due_date >= '2031-01-30T00:00:00Z' && priority >= 3")
	await phoneForm.setInclude(false)
	await phoneForm.persist(false, 200)
	const saved = () => owner.api(path)
	assert.equal((await saved()).view_kind, 'table')
	assert.ok(!(await saved()).filter?.s)
	assert.deepEqual(await list(), [target.id])

	await mobile.page.reload()
	await expect(phoneForm.heading).toBeVisible()
	await phoneForm.edit('Dated inspection records')
	await phoneForm.name.fill('Gantt inspection records')
	await phoneForm.select('gantt')
	await phoneForm.setInclude(true)
	await phoneForm.persist(false, 200)
	assert.equal((await saved()).view_kind, 'gantt')
	assert.equal((await saved()).filter.filter_include_nulls, true)
	await mobile.page.reload()
	await expect(phoneForm.heading).toBeVisible()
	await phoneForm.edit('Gantt inspection records')
	await expect(phoneForm.include).toBeChecked()
	await mobile.shot('view-gantt-filter-reloaded')
	assert.equal(await mobile.page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true)
	assert.deepEqual([...owner.watch.errors, ...mobile.watch.errors], [])
	assert.equal(owner.watch.writes.length + mobile.watch.writes.length, 3)
	await owner.context.close()
	await mobile.context.close()
	console.log(version, 'plain search, structured rules, list to table to Gantt, 320, three writes')
}

async function recoveryForms() {
	const owner = await actor('reader', 1440)
	const colleague = await actor('mapper', 320)
	const { id } = await owner.api('/projects', 'POST', { title: 'Private marine schedules' }, [201])
	const space = '/projects/' + id
	const { views } = await owner.api(space)
	const path = space + '/views/' + views.find((v) => v.view_kind === 'list').id
	const shared = space + '/users'
	await owner.request(shared, 'POST', { username: 'mapper', permission: 2 }, [201])
	const edit = form(colleague, space)
	await edit.open()
	await edit.edit('List')
	await edit.name.fill('Operations log pending')
	await edit.rule.fill('due_date > > now')
	const invalid = await edit.persist(false, legacy ? 400 : 422)
	await expect(edit.name).toHaveValue('Operations log pending')
	assert.equal((await owner.api(path)).title, 'List')
	await edit.rule.clear()

	const mode = legacy ? 'PUT' : 'PATCH'
	let pristineAttempts = 0
	const intercept = async (route) => {
		if (route.request().method() !== mode) return route.fallback()
		if (++pristineAttempts === 1) return route.fulfill({ status: 503, body: 'Temporary failure' })
		return route.continue()
	}
	await colleague.page.route('**/api/v2' + path, intercept)
	await edit.persist(false, 503)
	assert.equal((await owner.api(path)).title, 'List')
	await expect(edit.name).toHaveValue('Operations log pending')
	await colleague.shot('view-before-retry')
	if (!legacy) {
		await expect(edit.submit(false)).toBeDisabled()
		await colleague.press(button(colleague.page, 'Reload'))
		await expect(colleague.page.locator('form').getByRole('status')).toContainText('You can retry saving')
		await expect(edit.name).toHaveValue('Operations log pending')
	}
	assert.equal(pristineAttempts, 1)
	await edit.persist(false, 200)
	assert.equal(pristineAttempts, 2)
	await colleague.page.unroute('**/api/v2' + path, intercept)
	assert.equal((await owner.api(path)).title, 'Operations log pending')
	if (legacy) await edit.edit('Operations log pending')
	else await expect(colleague.page.locator('form').getByRole('status')).toHaveText('View saved')
	await edit.name.fill('Operations log committed')
	await edit.rule.fill('priority >= 3')

	let sent = 0
	const lost = async (route) => {
		if (route.request().method() !== mode) return route.fallback()
		sent++
		const result = await route.fetch({ maxRetries: 0 })
		assert.equal(result.status(), 200)
		return route.abort()
	}
	await colleague.page.route('**/api/v2' + path, lost)
	await colleague.press(edit.submit(false))
	if (!legacy) {
		await expect(colleague.page.getByRole('alert')).toContainText('Reload before retrying')
		await colleague.press(button(colleague.page, 'Reload'))
		await expect(colleague.page.locator('form').getByRole('status')).toHaveText(
			'Confirmed that the view was saved.',
		)
		await expect(edit.submit(false)).toBeDisabled()
	} else {
		await expect(edit.name).toHaveValue('Operations log committed')
		await expect.poll(async () => (await owner.api(path)).title).toBe('Operations log committed')
		await colleague.page.reload()
		await edit.edit('Operations log committed')
	}
	await expect(edit.name).toHaveValue('Operations log committed')
	assert.equal((await owner.api(path)).title, 'Operations log committed')
	assert.equal((await owner.api(path)).filter?.filter, 'priority >= 3')
	assert.equal(sent, 1)
	await colleague.page.unroute('**/api/v2' + path, lost)
	await colleague.shot('view-after-confirmed-read')
	await edit.name.fill('Private draft must disappear')
	await owner.request(shared + '/mapper', 'DELETE', undefined, [200, 204])
	const access =
		!legacy &&
		colleague.page.waitForResponse(
			(response) =>
				response.request().method() === 'GET' && new URL(response.url()).pathname === '/api/v2' + space,
		)
	const response = await edit.persist(false)
	assert.ok([403, 404].includes(response.status()))
	if (legacy) {
		await expect(edit.name).toHaveValue('Private draft must disappear')
		await colleague.page.reload()
	} else {
		assert.ok([403, 404].includes((await access).status()))
		await expect(edit.name).toHaveCount(0)
	}
	await expect(colleague.page.getByText('Operations log committed', { exact: true })).toHaveCount(0)
	assert.equal((await owner.api(path)).title, 'Operations log committed')
	assert.equal(colleague.watch.writes.length, 5)
	await colleague.shot('view-after-revocation')
	await owner.context.close()
	await colleague.context.close()
	console.log(
		version,
		'invalid filter',
		invalid.status(),
		'503 before commit, lost 200 after commit, explicit read and retry, revoked editor',
		response.status(),
		'five write attempts',
	)
}

async function uncovered(control) {
	await expect(control).toBeInViewport({ ratio: 0.9 })
	assert.equal(
		await control.evaluate((element) => {
			const bounds = element.getBoundingClientRect()
			return element.contains(
				document.elementFromPoint(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2),
			)
		}),
		true,
	)
}

async function creationReceipt(width, height, enlarged) {
	const owner = await actor('reader', 1440)
	const editor = await actor('mapper', width, height)
	const { id } = await owner.api('/projects', 'POST', { title: 'Field survey project views' }, [201])
	const space = '/projects/' + id
	await owner.request(space + '/users', 'POST', { username: 'mapper', permission: 2 }, [201])
	const view = form(editor, space)
	const title = 'Weather station observations'
	const query = 'priority >= 3'
	const matches = async () => (await owner.api(space)).views.filter((item) => item.title === title)
	let committed
	await view.open()
	if (enlarged) {
		const size = () =>
			editor.page.locator('html').evaluate((root) => parseFloat(getComputedStyle(root).fontSize))
		const before = await size()
		await editor.page.addStyleTag({ content: 'html { font-size: 200% !important; }' })
		assert.ok((await size()) >= before * 1.99)
	}
	await editor.press(view.add)
	await view.name.fill(title)
	await view.select('list')
	await view.rule.fill(query)
	await editor.page.route('**/api/v2' + space + '/views', async (route) => {
		if (route.request().method() !== 'POST') return route.continue()
		const result = await route.fetch({ maxRedirects: 0, maxRetries: 0 })
		if (result.status() !== 201) {
			const failure = await result.json().catch(() => undefined)
			console.log(version, 'view creation upstream response', result.status(), Number(failure?.code) || 0)
			return route.fulfill({ response: result })
		}
		committed = (await result.json()).id
		await route.fulfill({
			status: 503,
			contentType: 'text/html',
			body: 'Lab gateway lost the creation reply',
		})
	})
	await view.persist(true, 503)
	assert.ok(committed > 0)
	await expect(view.name).toHaveValue(title)
	assert.deepEqual(
		(await matches()).map((item) => item.id),
		[committed],
	)
	if (legacy) await editor.page.reload()
	else {
		const reload = button(editor.page, 'Reload')
		const alert = editor.page.getByRole('alert').filter({ has: reload })
		await expect(alert).toContainText('Reload before retrying')
		await expect(view.submit(true)).toBeDisabled()
		await expect(reload).toBeFocused()
		await uncovered(reload)
		await expect(alert).toBeInViewport({ ratio: 0.9 })
		await editor.shot('view-first-create-missing-receipt')
		editor.page.once('dialog', (dialog) => dialog.dismiss())
		await editor.press(reload)
		await expect(view.name).toHaveValue(title)
		await expect(view.submit(true)).toBeDisabled()
		if (width === 320) {
			let failedReads = 0
			const details = (url) => url.pathname === '/api/v2' + space
			const once = (route) => {
				if (route.request().method() !== 'GET' || failedReads++) return route.continue()
				return route.fulfill({ status: 503, contentType: 'text/html', body: 'Lab view read unavailable' })
			}
			await editor.page.route(details, once)
			editor.page.once('dialog', (dialog) => dialog.accept())
			await editor.press(reload)
			await expect(alert).toContainText('Could not reload the views')
			await expect(reload).toBeFocused()
			await uncovered(reload)
			await expect(view.name).toHaveValue(title)
			await expect(view.submit(true)).toBeDisabled()
			assert.equal(failedReads, 1)
			await editor.shot('view-first-create-reload-failure')
			await editor.page.unroute(details, once)
		}
		editor.page.once('dialog', (dialog) => dialog.accept())
		await editor.press(reload)
	}
	await expect(view.row(title)).toHaveCount(1)
	await view.edit(title)
	if (legacy) await expect(view.rule).toHaveText(query)
	else {
		await expect(view.rule).toHaveValue(query)
		const position = editor.page.getByRole('spinbutton', { name: 'Position', exact: true })
		await position.evaluate((node) => node.scrollIntoView({ block: 'end' }))
		await uncovered(position)
		const footer = editor.page.locator('form footer')
		assert.equal(await footer.evaluate((node) => getComputedStyle(node).position), 'static')
		assert.equal(await editor.page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true)
	}
	const [readback] = await matches()
	assert.equal(readback.id, committed)
	assert.equal(readback.filter.filter, query)
	assert.deepEqual(editor.watch.writes, [{ method: 'POST', pathname: '/api/v2' + space + '/views' }])
	await editor.shot('view-first-create-confirmed-after-read')
	console.log(
		version,
		width + '×' + height,
		enlarged ? '200% text' : '100% text',
		'view creation wrote once despite a lost 201, and both accounts read the same view',
	)
	await editor.context.close()
	await owner.context.close()
}

async function concurrentFilters() {
	const owner = await actor('reader', 1440)
	const colleague = await actor('mapper', 320)
	const { id } = await owner.api('/projects', 'POST', { title: 'Concurrent navigation records' }, [201])
	const space = '/projects/' + id
	await owner.request(space + '/users', 'POST', { username: 'mapper', permission: 2 }, [201])
	const title = 'Empty filter to start'
	const { id: view } = await owner.api(space + '/views', 'POST', { title, view_kind: 'list' }, [201])
	const path = space + '/views/' + view
	const before = await owner.api(path)
	assert.ok(before.filter == null)
	const forms = [form(owner, space), form(colleague, space)]
	await Promise.all(forms.map((edit) => edit.open()))
	await Promise.all(forms.map((edit) => edit.edit(title)))
	const rules = ['priority >= 3', 'priority <= 1']
	await Promise.all(forms.map((edit, index) => edit.rule.fill(rules[index])))

	const method = legacy ? 'PUT' : 'PATCH'
	const pending = []
	let release
	const start = new Promise((resolve) => (release = resolve))
	const together = async (route) => {
		if (route.request().method() !== method) return route.fallback()
		if (!legacy) {
			const operations = route.request().postDataJSON()
			assert.ok(
				operations.some((op) => op.op === 'test' && op.path === '/updated' && op.value === before.updated),
			)
			assert.ok(operations.some((op) => op.op === 'test' && op.path === '/filter' && op.value === null))
		}
		pending.push(process.hrtime.bigint())
		if (pending.length === 2) release()
		await start
		await route.continue()
	}
	for (const person of [owner, colleague]) await person.page.route('**/api/v2' + path, together)
	const deadline = setTimeout(release, 3000)
	const responses = await Promise.all(forms.map((edit) => edit.persist(false))).finally(() =>
		clearTimeout(deadline),
	)
	assert.equal(pending.length, 2)
	const interval = Number(pending[1] - pending[0]) / 1e6
	assert.ok(interval < 1000, 'both first edits must reach the gate within one second')
	const statuses = responses.map((response) => response.status())
	const stored = await owner.api(path)
	if (legacy) {
		assert.deepEqual(statuses, [200, 200])
		assert.ok(rules.includes(stored.filter.filter))
	} else {
		assert.deepEqual([...statuses].sort(), [200, 409])
		assert.match(stored.updated, /\.\d{3,6}Z$/)
		assert.notEqual(stored.updated, before.updated)
		assert.equal(stored.filter.filter, rules[statuses.indexOf(200)])
		const loser = statuses[0] === 409 ? owner : colleague
		const losingForm = forms[statuses.indexOf(409)]
		const alert = loser.page.locator('form').getByRole('alert')
		await expect(alert).toContainText('Reload first')
		await expect(losingForm.rule).toHaveValue(rules[statuses.indexOf(409)])
		await expect(losingForm.submit(false)).toBeDisabled()
		await alert.scrollIntoViewIfNeeded()
		await loser.shot('same-second-view-conflict')
	}
	assert.equal(owner.watch.writes.length + colleague.watch.writes.length, 2)
	await owner.context.close()
	await colleague.context.close()
	console.log(
		version,
		'empty filter, two real first edits',
		statuses.join('/'),
		'arrival gap ms',
		interval.toFixed(1),
		'one final stored rule',
	)
}

try {
	if (suite === 'search') await filterForms()
	else if (suite === 'recovery') await recoveryForms()
	else if (suite === 'creation-receipt') {
		await creationReceipt(390, 900, false)
		if (!legacy) {
			await creationReceipt(320, 740, true)
			await creationReceipt(768, 360, true)
		}
	} else await concurrentFilters()
} catch (error) {
	console.error(version, 'FAIL', error.message)
	await current?.screenshot({ path: join(folder, 'failure.png'), timeout: 2000 }).catch(() => undefined)
	process.exitCode = 1
} finally {
	await browser.close()
}
