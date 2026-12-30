import assert from 'node:assert/strict'
import { join } from 'node:path'
import { chromium, firefox, webkit, expect as baseExpect } from '@playwright/test'
import { descriptionFlows } from './task-description-flows.mjs'
import { assigneePersistence, legacyChecklist, leaveDeletedDraft } from './task-follow-integrity.mjs'

const {
	LAB_ORIGIN: base,
	LAB_DATABASE: database,
	APP_EVIDENCE: folder,
	APP_VERSION: version,
	APP_FOLLOW_CASE: suite,
	APP_FOLLOW_OBSERVE: observe,
	SYNTHETIC_LAB_LOGIN: password,
	ENGINE: engine,
} = process.env
assert.match(base, /^http:\/\/127\.0\.0\.1:[1-9]\d+$/)
assert.match(database, /^rehearsal_[0-9a-f]{12}_b$/)
assert(password && !process.env.DATABASE_URL)
const legacy = version === 'legacy'
const api = base + '/api/v2'
const expect = baseExpect.configure({ timeout: 12000 })
const browser = await { chromium, firefox, webkit }[engine].launch({
	executablePath: process.env.BROWSER_PATH,
})
const external = []

async function actor(width, username = 'mapper', timezoneId = 'UTC', storageState, language = 'en') {
	const phone = width < 500
	const ctx = await browser.newContext({
		locale: language === 'zh-CN' ? 'zh-CN' : 'en-US',
		viewport: { width, height: 900 },
		timezoneId,
		hasTouch: phone,
		isMobile: phone && engine !== 'firefox',
		serviceWorkers: 'block',
		storageState,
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
		const { status = 200, patchType = 'application/json-patch+json', ...init } = options
		const type = init.method === 'PATCH' ? { 'Content-Type': patchType } : {}
		const result = await ctx.request.fetch(api + path, { headers: { ...headers, ...type }, ...init })
		assert(
			[status].flat().includes(result.status()),
			`${init.method ?? 'GET'} ${path} returned ${result.status()}, expected ${status}`,
		)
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
		console.log(
			'Page error',
			error.name,
			/dynamically imported module|module script|stylesheet/i.test(error.message) ? 'asset loader' : '',
		)
	})
	await p.addInitScript(
		({ base, token, id, language }) => {
			if (location.origin !== base) return
			localStorage.setItem('API_URL', base)
			localStorage.setItem('token', token)
			for (const suffix of ['auto', 'zh-CN', 'en']) {
				localStorage.setItem('astering.ui.person.' + id + '.lang.' + suffix, language)
				localStorage.setItem('astering.ui.person.' + id + '.theme.' + suffix, 'stars')
			}
		},
		{ base, token: legacy ? token : '', id, language },
	)
	const press = (node) => (phone ? node.tap() : node.click())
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

const taskPath = (task) => '/tasks/' + task.id
const button = (p, label) => p.getByRole('button', { name: label, exact: true })
const match = (path) => (url) => new URL(url).pathname === '/api/v2' + path
const taskTitle = (p, task) => p.getByRole('heading', { name: task.title, exact: true })
const taskChange = (p, path, method = 'PATCH') => {
	const matches = match(path)
	return p.waitForResponse((response) => matches(response.url()) && response.request().method() === method)
}

async function enableTaskKeys(page) {
	const trigger = button(page, 'Task shortcuts')
	await trigger.click()
	const shortcuts = page.getByRole('dialog', { name: 'Task shortcuts', exact: true })
	await shortcuts.getByRole('checkbox', { name: 'Enable single-key actions on this board' }).check()
	await button(shortcuts, 'Back to task').click()
	await expect(trigger).toBeFocused()
}

async function subscription() {
	const owner = await actor(390, 'reader')
	const { p, press, shot, send, read, create } = owner
	const { path } = await project(owner, 'Subscription grouping')
	const item = await create(path + '/tasks', { title: 'Consent for launch' })
	const neighbor = await create(path + '/tasks', { title: 'Independent consent' })
	const endpoint = taskPath(item)
	const sub = '/subscriptions/task/' + item.id
	const subscriptionRoute = match(sub)
	const taskRoute = match(endpoint)
	const follow = () => button(p, legacy ? 'Subscribe' : 'Subscribe to this task')
	const unfollow = () => button(p, legacy ? 'Unsubscribe' : 'Unsubscribe from this task')
	const looks = async (target, wanted) =>
		expect.poll(async () => !!(await read(taskPath(target))).subscription).toBe(wanted)
	const writes = []
	p.on('request', (request) => {
		if (match(sub)(request.url())) writes.push(request.method())
	})
	if ((await read(endpoint)).subscription) await send(sub, { method: 'DELETE', status: 204 })
	await openPage(p, base + endpoint, follow())
	await expect(follow()).toBeVisible()
	let saved = taskChange(p, sub, 'POST')
	await press(follow())
	assert((await saved).ok())
	await expect(unfollow()).toBeVisible()
	await looks(item, true)
	await p.reload()
	await expect(unfollow()).toBeVisible()
	saved = taskChange(p, sub, 'DELETE')
	await press(unfollow())
	assert((await saved).ok())
	await expect(follow()).toBeVisible()
	await p.reload()
	await expect(follow()).toBeVisible()
	await looks(item, false)
	assert.deepEqual(writes, ['POST', 'DELETE'])
	console.log(version, '390 owner subscribes, reloads, unsubscribes, reloads, server follows both changes')
	if (!legacy && observe !== '1') {
		const hideReceipt = async (route) => {
			if (route.request().method() !== 'POST') return route.fallback()
			const response = await route.fetch()
			assert(response.ok())
			return route.fulfill({ status: 503, json: { message: 'Test concealed receipt' } })
		}
		await p.route(subscriptionRoute, hideReceipt)
		saved = taskChange(p, sub, 'POST')
		await press(follow())
		assert.equal((await saved).status(), 503)
		await expect(unfollow()).toBeVisible()
		await expect(p.getByText('Subscription confirmed from the server.', { exact: true })).toBeVisible()
		assert((await unfollow().boundingBox()).height >= 44)
		await looks(item, true)
		assert.deepEqual(writes, ['POST', 'DELETE', 'POST'])
		await shot('subscription-confirmed-by-reread')
		await p.unroute(subscriptionRoute, hideReceipt)
		await press(unfollow())
		await looks(item, false)
		await p.route(subscriptionRoute, async (route) =>
			route.fulfill({ status: 503, json: { message: 'Test rejected write' } }),
		)
		saved = taskChange(p, sub, 'POST')
		await press(follow())
		assert.equal((await saved).status(), 503)
		await expect(p.getByText('Checked with the server. Subscription is unchanged.')).toBeVisible()
		await looks(item, false)
		await p.unroute(subscriptionRoute)
		const unavailable = (route) =>
			route.fulfill({ status: 503, json: { message: 'Test temporarily unavailable' } })
		await p.route(subscriptionRoute, unavailable)
		await p.route(taskRoute, unavailable)
		saved = taskChange(p, sub, 'POST')
		await press(follow())
		assert.equal((await saved).status(), 503)
		await expect(p.getByText('Subscription status is unconfirmed.', { exact: true })).toBeVisible()
		await expect(follow()).toBeDisabled()
		await p.unroute(subscriptionRoute, unavailable)
		await p.unroute(taskRoute, unavailable)
		const checked = taskChange(p, endpoint, 'GET')
		await press(button(p, 'Check subscription status'))
		assert.equal((await checked).status(), 200)
		await expect(p.getByText('Checked with the server. Subscription is unchanged.')).toBeVisible()
		await expect(follow()).toBeEnabled()
		assert.deepEqual(writes, ['POST', 'DELETE', 'POST', 'DELETE', 'POST', 'POST'])
		console.log(version, 'one lost acknowledgement after actual save, refreshed state, no replay')
		console.log(
			version,
			'failed write and read keep subscription unconfirmed and block repeats; manual reread only',
		)
	}

	await create(path + '/users', { username: 'mapper', permission: 0 })
	const reader = await actor(390, 'mapper')
	const accessible = legacy ? '订阅' : 'Subscribe to this task'
	await openPage(reader.p, base + endpoint, legacy ? taskTitle(reader.p, item) : button(reader.p, accessible))
	if (legacy) {
		await expect(button(reader.p, accessible)).toHaveCount(0)
		await reader.send(sub, { method: 'POST', status: [200, 201] })
	} else {
		await expect(button(reader.p, accessible)).toBeVisible()
		saved = taskChange(reader.p, sub, 'POST')
		await reader.press(button(reader.p, accessible))
		assert((await saved).ok())
	}
	assert((await reader.read(endpoint)).subscription)
	await looks(item, false)
	assert(!(await reader.read(taskPath(neighbor))).subscription)
	assert.equal((await reader.read(endpoint)).done, false)
	console.log(
		version,
		'read-only member personal subscription does not alter owner, peer task, or task state',
	)
	if (!legacy && observe !== '1') {
		const count = async () => {
			const notices = await reader.read('/notifications')
			return notices.items.filter((row) => row.notification?.task?.id === item.id).length
		}
		const previous = await count()
		await create(endpoint + '/comments', { comment: '<p>Positive subscription delivery</p>' })
		await expect.poll(count).toBe(previous + 1)
		await send(path + '/users/mapper', { method: 'DELETE', status: 204 })
		await reader.send(endpoint, { status: [403, 404] })
		await reader.send(sub, { method: 'POST', status: [403, 404] })
		await create(endpoint + '/comments', { comment: '<p>Private after access was removed</p>' })
		const remaining = await reader.read('/notifications')
		assert(!JSON.stringify(remaining).includes('Private after access was removed'))
		assert(remaining.items.filter((row) => row.notification?.task?.id === item.id).length <= previous + 1)
		await reader.p.reload()
		await expect(button(reader.p, accessible)).toHaveCount(0)
		await expect(taskTitle(reader.p, item)).toHaveCount(0)
		console.log(
			version,
			'real comment reaches the subscriber before revoke, task reads and subscription denied after revoke, no further private comment',
		)
	}
	await reader.ctx.close()
	await owner.ctx.close()
}

async function recurrence() {
	const owner = await actor(390, 'reader')
	const { p, press, shot, read, create } = owner
	const { path } = await project(owner, 'Repeat planning')
	const due = new Date(Date.now() + 2 * 86400 * 1000).toISOString()
	const item = await create(path + '/tasks', { title: 'Review the readings', due_date: due })
	const endpoint = taskPath(item)
	const edit = () => button(p, legacy ? 'Set Repeating Interval' : 'Edit task')
	const properties = () => p.getByRole('dialog', { name: 'Edit task', exact: true })
	const save = () => button(properties(), 'Save')
	const preset = () => button(p, legacy ? 'Every Day' : 'Every day')
	await openPage(p, base + endpoint, edit())
	await press(edit())
	if (!legacy && observe === '1') {
		await expect(properties().getByRole('combobox', { name: /^Recurrence/ })).toBeVisible()
		console.log(version, 'existing interval form, daily preset buttons', await preset().count())
		await owner.ctx.close()
		return
	}
	if (!legacy) {
		assert((await preset().boundingBox()).height >= 44)
		await press(preset())
		await expect(preset()).toHaveAttribute('aria-pressed', 'true')
		assert.equal((await read(endpoint)).repeat_after, 0)
	}
	let saved = taskChange(p, endpoint)
	await press(legacy ? preset() : save())
	assert((await saved).ok())
	await expect.poll(async () => (await read(endpoint)).repeat_after).toBe(86400)
	await p.reload()
	if (!legacy) await expect(properties()).toHaveCount(0)
	const complete = legacy ? p.locator('.task-primary-actions .button--mark-done') : button(p, 'Mark complete')
	saved = taskChange(p, endpoint)
	await press(complete)
	assert((await saved).ok())
	const reopened = await read(endpoint)
	assert.equal(reopened.done, false)
	assert(Math.abs(Date.parse(reopened.due_date) - Date.parse(due) - 86400000) < 5000)
	assert(!reopened.routine?.enabled)
	await expect(complete).toBeVisible()
	await press(edit())
	const mode = legacy ? p.locator('#repeatMode') : properties().getByRole('combobox', { name: /^Recurrence/ })
	const amount = legacy
		? p.locator('input[placeholder*="amount" i]')
		: properties().getByLabel('Interval', { exact: true })
	await expect(amount).toBeVisible()
	if (legacy) saved = taskChange(p, endpoint)
	await mode.selectOption({ label: legacy ? 'Monthly' : 'Monthly, clamped to month end' })
	await expect(amount).toHaveCount(0)
	await shot('recurrence-monthly')
	if (!legacy) {
		assert.equal((await read(endpoint)).repeat_mode, 0)
		saved = taskChange(p, endpoint)
		await press(save())
	}
	assert((await saved).ok())
	const monthly = await read(endpoint)
	assert.equal(monthly.repeat_mode, 1)
	await p.reload()
	if (!legacy) await press(edit())
	await expect(mode).toHaveValue('1')
	await expect(amount).toHaveCount(0)
	console.log(
		version,
		'390 daily preset stores 86400, one true completion advances due and reopens, monthly hides interval and survives reload',
	)
	await owner.ctx.close()
}

async function deletion(viewKind = 'kanban', stayOnNeighbor = false) {
	const owner = await actor(1440, 'reader')
	const { p, press, shot, send, create } = owner
	const { path, view } = await project(owner, 'Arrival while deleting')
	const item = await create(path + '/tasks', { title: 'Return while removal waits' })
	const neighbor = await create(path + '/tasks', { title: 'Keep this independent task' })
	const endpoint = taskPath(item)
	const list = view(viewKind)
	const card = (target) => p.locator('[data-open="' + target.id + '"]')
	if (legacy) {
		await openPage(p, base + endpoint, taskTitle(p, item))
		await press(p.locator('.task-view .back-button'))
		await expect.poll(() => new URL(p.url()).pathname.startsWith(path + '/')).toBe(true)
		await p.goBack()
	} else {
		await p.goto(base + list)
		await press(card(item))
	}
	await expect(taskTitle(p, item)).toBeVisible()
	const origin = await p.evaluate(() => performance.timeOrigin)
	const taskHref = p.url()
	const remove = legacy ? button(p.locator('.task-view .action-buttons'), 'Delete') : button(p, 'Delete task')
	await press(remove)
	const dialog = p.getByRole('dialog', {
		name: legacy ? 'Delete this task' : 'Delete this task?',
		exact: true,
	})
	const confirm = button(dialog, 'Delete task')
	await expect(confirm).toBeVisible()
	const sent = Promise.withResolvers()
	const release = Promise.withResolvers()
	const hold = async (route) => {
		if (route.request().method() !== 'DELETE') return route.fallback()
		sent.resolve()
		await release.promise
		await route.continue()
	}
	const routePattern = match(endpoint)
	await p.route(routePattern, hold)
	const deleted = taskChange(p, endpoint, 'DELETE').catch((error) => ({ error }))
	try {
		await press(confirm)
		await Promise.race([
			sent.promise,
			deleted.then(({ error }) => assert(!error, 'the delete request did not reach the route')),
		])
		await p.evaluate((direction) => history.go(direction), legacy ? 1 : -1)
		if (!legacy && observe === '1') {
			const blocked = await taskTitle(p, item)
				.waitFor({ state: 'hidden', timeout: 1800 })
				.then(
					() => false,
					() => true,
				)
			console.log(version, 'same-document exit while real DELETE pending was blocked', blocked)
			return
		}
		await expect(taskTitle(p, item)).toHaveCount(0)
		if (stayOnNeighbor) {
			await press(legacy ? p.getByText(neighbor.title, { exact: true }).first() : card(neighbor))
			await expect(taskTitle(p, neighbor)).toBeVisible()
			const laterHref = p.url()
			release.resolve()
			const receipt = await deleted
			assert(!receipt.error, 'expected a deletion response')
			assert(receipt.ok())
			await send(endpoint, { status: 404 })
			assert.equal((await owner.read(taskPath(neighbor))).title, neighbor.title)
			await expect(taskTitle(p, neighbor)).toBeVisible()
			await expect(p).toHaveURL(laterHref)
			await expect(p.getByText('This task was deleted.', { exact: true })).toHaveCount(0)
			assert.equal(await p.evaluate(() => performance.timeOrigin), origin)
			await shot('deletion-during-another-task')
			console.log(version, 'late actual deletion preserves the already open neighbor and its address')
			return
		}
		if (!legacy) {
			await press(card(neighbor))
			await expect(taskTitle(p, neighbor)).toBeVisible()
			await p.evaluate(() => history.back())
			await expect(taskTitle(p, neighbor)).toHaveCount(0)
			await press(card(item))
		} else await p.evaluate(() => history.back())
		await expect(taskTitle(p, item)).toBeVisible()
		await expect(p).toHaveURL(taskHref)
		release.resolve()
		const receipt = await deleted
		assert(!receipt.error, 'expected a deletion response')
		assert(receipt.ok())
		await expect(p.getByText('This task was deleted.', { exact: true })).toBeVisible()
		await expect(taskTitle(p, item)).toHaveCount(0)
		await expect(p).toHaveURL(taskHref)
		assert.equal(await p.evaluate(() => performance.timeOrigin), origin)
		await send(endpoint, { status: 404 })
		assert.equal((await owner.read(taskPath(neighbor))).title, neighbor.title)
		await shot('deletion-late-return-' + viewKind)
		if (!legacy) {
			const missing = 1000000000
			await send('/tasks/' + missing, { status: 404 })
			const url = new URL(taskHref)
			url.searchParams.set('task', String(missing))
			await p.evaluate((href) => {
				history.pushState(history.state, '', href)
				window.dispatchEvent(new PopStateEvent('popstate', { state: history.state }))
			}, url.href)
			const failure = viewKind === 'list' ? /Could not load/i : /Check your access and connection/
			await expect(p.getByText(failure).first()).toBeVisible()
			await expect(p.getByText('This task was deleted.', { exact: true })).toHaveCount(0)
			assert.equal(await p.evaluate(() => performance.timeOrigin), origin)
		}
		console.log(
			version,
			'late actual deletion removes returned view data while retaining the later visit address and document, neighbor survives',
		)
	} finally {
		release.resolve()
		await deleted
		await p.unroute(routePattern, hold)
		await owner.ctx.close()
	}
}

async function deletionFromHome(width) {
	const owner = await actor(width, 'taskdepart')
	const { p, press, shot, send, read, create } = owner
	try {
		const { path } = await project(owner, 'Temporary worktable tasks ' + width)
		const today = new Date(Date.now() - 3 * 60 * 60 * 1000).toISOString()
		const item = await create(path + '/tasks', {
			title: 'Remove from worktable ' + width, due_date: today, description: '<p>Initial description</p>',
		})
		const neighbor = await create(path + '/tasks', { title: 'Keep on worktable ' + width, due_date: today })
		const entry = (task) => legacy
			? p.getByRole('link', { name: task.title, exact: true })
			: p.locator('[data-agenda-id="' + task.id + '"]')
		const endpoint = taskPath(item)
		const writes = []
		p.on('request', (request) => {
			if (match(endpoint)(request.url()) && request.method() !== 'GET') writes.push(request.method())
		})
		const home = base + (legacy ? '/' : '/?view=overdue&station=' + item.project_id)
		await openPage(p, home, entry(item))
		await expect(entry(item)).toBeVisible()
		await expect(entry(neighbor)).toBeVisible()
		const started = await p.evaluate(() => performance.timeOrigin)
		await press(entry(item))
		await expect(taskTitle(p, item)).toBeVisible()
		const description = legacy
			? p.locator('.task-view .details.content.description')
			: p.getByRole('region', { name: 'Description', exact: true })
		await press(legacy ? description.locator('.tiptap button.done-edit') : button(description, 'Edit description'))
		const editor = legacy
			? description.locator('.tiptap__editor .tiptap.ProseMirror')
			: description.getByRole('textbox', { name: 'Task description', exact: true })
		await editor.fill('Edited explicitly before removing the task')
		const saved = p.waitForResponse((response) => match(endpoint)(response.url()) && ['PATCH', 'POST'].includes(response.request().method()))
		await press(button(description, legacy ? 'Save' : 'Save description'))
		assert((await saved).ok())
		assert.match((await read(endpoint)).description, /Edited explicitly before removing the task/)
		if (!legacy) {
			await press(button(description, 'Done'))
			await expect(editor).toHaveCount(0)
		}
		const saveMethod = (await saved).request().method()
		const remove = legacy ? button(p.locator('.task-view .action-buttons'), 'Delete') : button(p, 'Delete task')
		const dialog = p.getByRole('dialog', { name: legacy ? 'Delete this task' : 'Delete this task?', exact: true })
		await press(remove)
		await expect(dialog).toContainText(item.title)
		await press(button(dialog, 'Cancel'))
		assert.deepEqual(writes, [saveMethod])
		await press(remove)
		const deleted = taskChange(p, endpoint, 'DELETE')
		await press(button(dialog, 'Delete task'))
		assert.equal((await deleted).status(), 204)
		await send(endpoint, { status: 404 })
		assert.equal((await read(taskPath(neighbor))).id, neighbor.id)
		try {
			await expect(p).toHaveURL(home, { timeout: 3500 })
		} catch (error) {
			await shot('task-deleted-away-from-worktable')
			console.log(version, width, 'retains a project URL after successful deletion', /^\/projects\//.test(new URL(p.url()).pathname))
			throw error
		}
		await expect(entry(item)).toHaveCount(0)
		await expect(entry(neighbor)).toBeVisible()
		if (!legacy) await expect(p.locator('main h2[tabindex="-1"]')).toBeFocused()
		assert.deepEqual(writes, [saveMethod, 'DELETE'])
		assert.equal(await p.evaluate(() => performance.timeOrigin), started)
		await shot('task-deleted-returned-to-worktable')
		console.log(version, width, 'one saved edit, cancel made no write, one true deletion returned to same-document worktable and kept the neighbor PASS')
	} finally {
		await owner.ctx.close()
	}
}

async function deletionFromHomeSafety() {
	assert(!legacy)
	const owner = await actor(390, 'taskdepart')
	const { p, press, shot, send, read, create } = owner
	try {
		const { path } = await project(owner, 'Worktable history boundaries')
		const due_date = new Date(Date.now() - 3 * 60 * 60 * 1000).toISOString()
		const task = (title) => create(path + '/tasks', { title, due_date })
		const source = await task('Worktable relation source')
		const related = await task('Linked to another task')
		const delayed = await task('Deletion response delayed')
		const lost = await task('Deletion response lost')
		const failed = await task('Failed before deletion')
		const direct = await task('Task opened from outside')
		await send(taskPath(source) + '/relations', { method: 'POST', status: 201,
			data: { relation_kind: 'related', other_task_id: related.id },
		})
		const home = base + '/?view=overdue&station=' + source.project_id
		const entry = (item) => p.locator('[data-agenda-id="' + item.id + '"]')
		const open = async (item) => {
			await press(entry(item))
			await expect(taskTitle(p, item)).toBeVisible()
		}
		const confirm = async () => {
			await press(button(p, 'Delete task'))
			return button(p.getByRole('dialog', { name: 'Delete this task?', exact: true }), 'Delete task')
		}
		const remove = async (item, status = 204) => {
			const answer = taskChange(p, taskPath(item), 'DELETE')
			await press(await confirm())
			assert.equal((await answer).status(), status)
		}
		const closedInProject = async () => {
			await expect(p).toHaveURL((url) => url.pathname.startsWith(path + '/') && !url.searchParams.has('task'))
		}
		const writes = []
		p.on('request', (request) => {
			const url = new URL(request.url())
			if (request.method() === 'DELETE' && url.pathname.startsWith('/api/v2/tasks/')) writes.push(url.pathname)
		})

		await p.goto(home)
		await open(source)
		await press(p.locator('.links').getByRole('button', { name: new RegExp(related.title) }).first())
		await expect(taskTitle(p, related)).toBeVisible()
		await remove(related)
		await closedInProject()
		await send(taskPath(related), { status: 404 })
		assert.equal((await read(taskPath(source))).id, source.id)
		await shot('related-deletion-remains-in-project')

		await p.evaluate(() => history.back())
		await expect(p).toHaveURL(home)
		await open(delayed)
		const accepted = Promise.withResolvers()
		const release = Promise.withResolvers()
		const delivered = Promise.withResolvers()
		const hold = async (route) => {
			if (route.request().method() !== 'DELETE') return route.fallback()
			const response = await route.fetch()
			assert.equal(response.status(), 204)
			accepted.resolve()
			await release.promise
			await route.fulfill({ response })
			delivered.resolve()
		}
		await p.route(match(taskPath(delayed)), hold)
		const late = taskChange(p, taskPath(delayed), 'DELETE')
		try {
			await press(await confirm())
			await accepted.promise
			await p.evaluate(() => history.back())
			await expect(p).toHaveURL(home)
			await open(source)
			const later = p.url()
			release.resolve()
			await delivered.promise
			assert.equal((await late).status(), 204)
			await send(taskPath(delayed), { status: 404 })
			await expect(taskTitle(p, source)).toBeVisible()
			await expect(p).toHaveURL(later)
			await shot('late-deletion-preserves-later-task')
		} finally {
			release.resolve()
			await p.unroute(match(taskPath(delayed)), hold)
		}

		for (const item of [failed, lost]) {
			await p.evaluate(() => history.back())
			await expect(p).toHaveURL(home)
			await open(item)
			const href = p.url()
			await p.route(match(taskPath(item)), async (route) => {
				if (route.request().method() !== 'DELETE') return route.fallback()
				if (item === lost) assert.equal((await route.fetch()).status(), 204)
				await route.fulfill({ status: 503, json: { message: 'Synthetic response interruption' } })
			})
			await remove(item, 503)
			if (item === failed) {
				await expect(p.getByText('The task is still there. You can retry deleting it.')).toBeVisible()
				assert.equal((await read(taskPath(item))).id, item.id)
			} else {
				await expect(p.getByRole('alert')).toContainText('Task removed or not loaded. Return to the board.')
				await expect(p.getByText('This task was deleted.', { exact: true })).toHaveCount(0)
				await send(taskPath(item), { status: 404 })
			}
			await expect(p).toHaveURL(href)
			await shot(item === failed ? 'failed-deletion-keeps-task-address' : 'lost-delete-receipt-keeps-task-address')
		}

		await p.goto('data:text/html,<title>Unrelated prior document</title>')
		assert.equal(await p.evaluate(() => location.origin), 'null')
		await p.goto(base + taskPath(direct))
		await expect(taskTitle(p, direct)).toBeVisible()
		const origin = await p.evaluate(() => performance.timeOrigin)
		await remove(direct)
		await closedInProject()
		await send(taskPath(direct), { status: 404 })
		assert.equal(await p.evaluate(() => performance.timeOrigin), origin)
		assert.deepEqual(writes, [related, delayed, failed, lost, direct].map((item) => '/api/v2' + taskPath(item)))
		await shot('direct-deletion-keeps-project-and-document')
		console.log(version, '390 related/direct deletion, true delayed and missing receipts, rejected write and safe history PASS')
	} finally {
		await owner.ctx.close()
	}
}

async function routine() {
	const owner = await actor(390, 'reader')
	const { p, press, shot, create, send, read } = owner
	const { path } = await project(owner, 'Routine permissions and retained records')
	const item = await create(path + '/tasks', { title: 'Read one paper each day' })
	const endpoint = taskPath(item)
	const routinePath = endpoint + '/routine'
	const timeZone = 'Asia/Kathmandu'
	const settings = await (
		await send(routinePath, {
			method: 'PUT',
			data: { enabled: true, timezone: timeZone, revision: 0 },
		})
	).json()
	const date = settings.routine.date
	const historyPath =
		routinePath + '/history?year=' + Number(date.slice(0, 4)) + '&month=' + Number(date.slice(5, 7))
	const openHistory = async (target, enabled, localized = false) => {
		const { p, press } = target
		const panel = legacy ? p.locator('.task-routine') : p.getByRole('dialog', { name: 'Periodic check-ins' })
		if (!legacy) await press(button(p, enabled ? 'History & settings' : 'Periodic check-ins'))
		const switchHistory = legacy
			? panel.locator('[aria-controls*="history"]').first().or(button(panel, 'View routine history')).first()
			: button(panel, 'History')
		if (legacy && localized) {
			await press(panel.getByRole('button', { name: /查看.*(历史|记录)|历史记录|打卡记录/ }).first())
		} else await press(switchHistory)
		return legacy ? panel.locator('.routine-history') : panel
	}
	await openPage(p, base + endpoint, taskTitle(p, item))
	const checkIn = legacy ? p.locator('.button--routine-check-in') : button(p, 'Check in for this period')
	const recorded = taskChange(p, routinePath + '/check-in', 'POST')
	await press(checkIn)
	assert((await recorded).ok())
	const { items } = await read(historyPath)
	assert.equal(items.length, 1)
	const [record] = items
	assert.equal(record.date, date)
	assert.equal(record.timezone, timeZone)
	const formatted = new Intl.DateTimeFormat('en', {
		timeZone,
		hour: '2-digit',
		minute: '2-digit',
		hourCycle: 'h23',
	}).format(new Date(record.completed_at))
	const history = await openHistory(owner, true)
	const next = button(history, 'Next month')
	if (observe === '1' && !legacy) {
		console.log(
			version,
			'daily history calendar count',
			await history.getByRole('table').count(),
			'next button disabled',
			await next.getAttribute('aria-disabled'),
		)
		await owner.ctx.close()
		return
	}
	const calendar = history.getByRole('table')
	await expect(calendar).toBeVisible()
	await expect(calendar.getByRole('columnheader')).toHaveCount(7)
	const day = legacy
		? calendar.locator('[data-date="' + date + '"]')
		: calendar.locator('time[datetime="' + date + '"]')
	await expect(day).toContainText('today, checked in')
	const cell = legacy ? day : day.locator('..')
	assert((await cell.boundingBox()).height >= 36)
	const row = history.locator((legacy ? '.routine-record' : '.line') + '[data-date="' + date + '"]')
	await expect(row).toContainText(formatted)
	await expect(row).toContainText(timeZone)
	await expect(row).toContainText(/by you/i)
	await expect(next).toHaveAttribute('aria-disabled', 'true')
	assert(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
	assert(await calendar.evaluate((el) => el.getBoundingClientRect().right <= innerWidth))
	await shot('routine-daily-history')
	await press(button(history, 'Previous month'))
	await expect(day).toHaveCount(0)
	await press(next)
	await expect(day).toContainText('today, checked in')
	const settingsPanel = legacy ? p.locator('.task-routine') : history
	await press(button(settingsPanel, legacy ? 'Change time zone' : 'Settings'))
	await expect(settingsPanel.getByRole('combobox', { name: 'Time zone' })).toBeVisible()
	assert(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
	await shot('routine-time-zone-settings')
	if (legacy) await press(button(settingsPanel, 'Cancel'))
	else await press(button(history, 'History'))

	await create(path + '/users', { username: 'mapper', permission: 0 })
	const viewer = await actor(320, 'mapper')
	await openPage(viewer.p, base + endpoint, taskTitle(viewer.p, item))
	const allowed = await openHistory(viewer, true, true)
	const viewerRow = allowed.locator((legacy ? '.routine-record' : '.line') + '[data-date="' + date + '"]')
	await expect(viewerRow).toContainText(timeZone)
	await expect(viewerRow).toContainText('#' + record.completed_by_id)
	if (legacy) await expect(viewer.p.locator('.button--routine-check-in, .button--mark-done')).toHaveCount(0)
	else {
		await expect(button(allowed, 'Settings')).toHaveCount(0)
		await expect(button(allowed, 'Save changes')).toHaveCount(0)
	}
	await viewer.send(routinePath, {
		method: 'PUT',
		status: [403, 404],
		data: { enabled: false, timezone: timeZone, revision: settings.routine.revision },
	})
	await viewer.shot('routine-read-only-history')

	const setPaused = async (paused) => {
		if (!legacy) {
			await press(button(history, 'Settings'))
			await press(history.getByRole('checkbox', { name: 'Pause', exact: true }))
		}
		const changed = taskChange(p, routinePath, 'PUT')
		await press(
			legacy
				? button(p.locator('.task-routine'), paused ? 'Pause' : 'Resume')
				: button(history, 'Save changes'),
		)
		assert((await changed).ok())
		assert.equal((await read(routinePath)).paused, paused)
	}
	let attemptsWhilePaused = 0
	const checkPath = match(routinePath + '/check-in')
	const watchPaused = (request) => {
		if (checkPath(request.url()) && request.method() !== 'GET') attemptsWhilePaused++
	}
	p.on('request', watchPaused)
	await setPaused(true)
	if (legacy) {
		await expect(checkIn).toHaveAttribute('aria-disabled', 'true')
		await checkIn.dispatchEvent('click')
		await p.evaluate(() => document.activeElement?.blur())
		await p.keyboard.press('t')
	} else {
		await expect(button(p, 'Undo check-in')).toHaveCount(0)
		await press(button(history, 'Close panel'))
		await enableTaskKeys(p)
		await p.keyboard.press('t')
		await press(button(p, 'History & settings'))
	}
	await setPaused(false)
	p.off('request', watchPaused)
	assert.equal(attemptsWhilePaused, 0)
	assert.equal((await read(historyPath)).items[0].completed_at, record.completed_at)

	if (legacy) {
		await press(button(p.locator('.task-routine'), 'Turn off'))
	} else {
		await press(button(history, 'Settings'))
		await press(history.getByRole('checkbox', { name: 'Enable check-ins' }))
	}
	const disabled = taskChange(p, routinePath, 'PUT')
	await press(legacy ? button(p.getByRole('dialog'), 'Do it!') : button(history, 'Save changes'))
	assert((await disabled).ok())
	await p.reload()
	await expect(legacy ? p.locator('.button--mark-done') : button(p, 'Mark complete')).toBeVisible()
	await expect(checkIn).toHaveCount(0)
	const retained = await openHistory(owner, false)
	await expect(
		retained.locator((legacy ? '.routine-record' : '.line') + '[data-date="' + date + '"]'),
	).toContainText(timeZone)
	assert.equal((await read(historyPath)).items[0].completed_at, record.completed_at)
	const task = await read(endpoint)
	assert.equal(task.done, false)
	assert.equal(task.routine.enabled, false)
	await send(path + '/users/mapper', { method: 'DELETE', status: 204 })
	await viewer.send(historyPath, { status: [403, 404] })
	await viewer.p.reload()
	await expect(taskTitle(viewer.p, item)).toHaveCount(0)
	await viewer.ctx.close()
	await owner.ctx.close()
	console.log(
		version,
		'390 daily history month and recorded local time, 320 read-only history, real disable preserves record, revoked member denied',
	)
}

async function routineDetail() {
	const owner = await actor(1440, 'reader', 'America/Los_Angeles')
	const { p, ctx, read, send, create, shot } = owner
	const zone = 'Asia/Shanghai'
	await send('/user/settings/general', {
		method: 'PATCH', patchType: 'application/merge-patch+json', status: [200, 204, 304],
		data: { timezone: zone, frontend_settings: { time_format: '24h' } },
	})
	const { path } = await project(owner, 'Create a daily routine in the task')
	const task = await create(path + '/tasks', { title: 'Water the plants' })
	const endpoint = taskPath(task)
	const schedule = endpoint + '/routine'
	const checkPath = schedule + '/check-in'
	const panel = legacy ? p.locator('.task-routine') : p.getByRole('dialog', { name: 'Periodic check-ins' })
	const trigger = legacy ? p.locator('.task-routine-action') : button(p, 'Periodic check-ins')
	const complete = legacy ? p.locator('.button--mark-done') : button(p, 'Mark complete')
	const checkIn = legacy ? p.locator('.button--routine-check-in') : button(p, 'Check in for this period')
	const checkedIn = legacy ? p.locator('.button--routine-check-in') : button(p, 'Undo check-in')
	const writes = []
	await p.route('**/api/v2/tasks/' + task.id + '**', async (route) => {
		const request = route.request()
		if (request.method() !== 'GET' && [endpoint, schedule, checkPath].some((path) => match(path)(request.url())))
			writes.push({ method: request.method(), body: request.postDataJSON() })
		await route.fallback()
	})
	try {
		await openPage(p, base + endpoint, complete)
		await expect(complete).toBeVisible()
		await trigger.click()
		if (!legacy) await button(panel, 'Set up').click()
		await expect(panel.getByLabel('Time zone', { exact: true })).toHaveValue(zone)
		const explained = (await panel.innerText()).includes('one check-in a day')
		await shot('daily-routine-setup')
		const configured = taskChange(p, schedule, 'PUT')
		await button(panel, legacy ? 'Turn on daily routine' : 'Save changes').click()
		assert((await configured).ok())
		if (!legacy) await button(panel, 'Close panel').click()
		const initial = await read(schedule)
		const defaults = { period: 'daily', reset_hour: 0, reset_minute: 0, week_start: 0, month_day: 1,
			target: 1, unit: '', enabled: true, paused: false, timezone: zone }
		assert.deepEqual(writes, [{ method: 'PUT', body: { ...defaults, revision: 0 } }])
		await expect(checkIn).toBeVisible()
		await expect(complete).toHaveCount(0)
		if (legacy) await expect(button(p, 'Set Repeating Interval')).toHaveAttribute('aria-disabled', 'true')
		else {
			await button(p, 'Edit task').click()
			const edit = p.getByRole('dialog', { name: 'Edit task', exact: true })
			await expect(edit).toBeVisible()
			await expect(edit.getByLabel('Recurrence', { exact: true })).toHaveCount(0)
			await p.keyboard.press('Escape')
			await expect(edit).toHaveCount(0)
		}
		const checked = taskChange(p, checkPath, 'POST')
		await checkIn.dblclick()
		assert((await checked).ok())
		await expect(checkedIn).toBeVisible()
		const active = await read(endpoint)
		assert.equal(active.done, false)
		assert.equal(active.routine.completed_today, true)
		if (!legacy) {
			await expect(button(p, 'Checked in today')).toBeVisible()
			await expect(p.locator('[data-task-status]')).toHaveText('Open')
			const card = p.locator('[data-card="' + task.id + '"]')
			await expect(card.getByRole('checkbox')).toHaveAttribute('aria-checked', 'true')
			await expect(card.locator('[data-open]')).not.toHaveCSS('text-decoration-line', 'line-through')
		}
		assert.equal(writes.length, 2)
		assert.equal(writes[1].body.date, initial.date)
		assert.equal(writes[1].body.completed, true)
		assert.equal(writes[1].body.revision, initial.revision)
		if (!legacy) {
			await button(p, 'History & settings').click()
			await expect(panel.getByText('Next reset', { exact: false })).toBeVisible()
		}
		const status = legacy ? panel.locator('.task-routine__status') : panel.getByRole('group', { name: 'Current check-in' })
		const shown = legacy ? await status.innerText() : (await status.allTextContents()).join(' ')
		const local = new Intl.DateTimeFormat('en', { timeZone: zone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(new Date(active.routine.completed_at))
		await shot('daily-routine-current')
		if (!legacy) await button(panel, 'Close panel').click()
		const cleared = taskChange(p, checkPath, 'POST')
		await checkedIn.click()
		assert((await cleared).ok())
		const afterUndo = await read(endpoint)
		assert.equal(afterUndo.routine.completed_today, false)
		assert.equal(afterUndo.done, false)
		await expect(checkIn).toBeVisible()
		await expect(checkIn).not.toHaveAttribute('aria-disabled', 'true')
		if (!legacy) await enableTaskKeys(p)
		else {
			await expect(checkIn).toHaveText('Check in today')
			await p.evaluate(() => document.activeElement?.blur())
		}
		const shortcut = taskChange(p, checkPath, 'POST')
		await p.keyboard.press('t')
		assert((await shortcut).ok())
		await openPage(p, base + endpoint, checkedIn)
		await expect(checkedIn).toBeVisible()
		assert.deepEqual(writes.map((entry) => entry.method), ['PUT', 'POST', 'POST', 'POST'])
		assert.equal((await read(endpoint)).done, false)
		console.log(version, 'account-zone setup, double click, undo and keyboard each check in once without completing task')
		const missing = []
		if (!explained) missing.push('one-check-in-per-day setup explanation')
		if (!/by you/i.test(shown)) missing.push('current recorder')
		if (!shown.includes(local)) missing.push('currently recorded local time')
		if (!legacy && !shown.includes(zone)) missing.push('routine zone beside the recorded time')
		assert.deepEqual(missing, [], 'Missing daily routine information')
		console.log(version, 'daily setup explains one check-in, Current shows verified completion time in Asia/Shanghai and the current recorder PASS')
	} finally {
		await ctx.close()
	}
}

async function routineSchedule(width) {
	const owner = await actor(width, 'reader', 'America/Los_Angeles')
	const { p, ctx, read, send, create, press, shot } = owner
	const zone = 'Asia/Shanghai'
	await send('/user/settings/general', {
		method: 'PATCH', patchType: 'application/merge-patch+json', status: [200, 204, 304], data: { timezone: zone },
	})
	const { path } = await project(owner, 'Practice with shared calendar targets')
	const task = await create(path + '/tasks', { title: 'Reading practice' })
	const endpoint = taskPath(task)
	const schedule = endpoint + '/routine'
	const panel = legacy ? p.locator('.task-routine') : p.getByRole('dialog', { name: 'Periodic check-ins' })
	const trigger = (enabled) => legacy
		? p.locator('.task-routine-action')
		: button(p, enabled ? 'History & settings' : 'Periodic check-ins')
	const field = (name, old = name) => legacy
		? panel.getByLabel(old, { exact: true })
		: name === 'Period' || name === 'Start day'
			? panel.getByRole('combobox', { name: new RegExp('^' + name + '\\b') })
			: panel.getByLabel(name, { exact: true })
	const amount = field('Recorded total', 'Total recorded for this period')
	const total = async (value) => {
		if (legacy) await expect(amount).toHaveValue(String(value))
		else await expect(amount).toHaveAttribute('placeholder', String(value))
	}
	const persist = async (label, route = schedule, method = 'PUT') => {
		const response = taskChange(p, route, method)
		await press(button(panel, legacy ? label : 'Save changes'))
		assert((await response).ok())
		return read(schedule)
	}
	const edit = async () => press(button(panel, legacy ? 'Period and target' : 'Settings'))
	const open = async (enabled) => {
		if (!legacy || !enabled) await press(trigger(enabled))
		if (!legacy) await expect(panel).toBeVisible()
	}
	const pause = async (value) => {
		if (!legacy) {
			await edit()
			await press(field('Pause'))
		}
		return persist(value ? 'Pause' : 'Resume')
	}
	const writes = []
	p.on('request', (request) => {
		const pathname = new URL(request.url()).pathname
		if (pathname.startsWith('/api/v2' + schedule) && request.method() !== 'GET') writes.push([request.method(), pathname])
	})
	try {
		await openPage(p, base + endpoint, trigger(false))
		await open(false)
		if (!legacy) await press(button(panel, 'Set up'))
		await field('Period', 'Repeat period').selectOption('weekly')
		await field('Start day', 'Start each week on').selectOption('1')
		await field('Reset at', 'Start time in the selected timezone').fill('06:30')
		await field('Target per period').fill('5')
		await field('Unit', 'Unit (optional)').fill('sessions')
		const weekly = await persist('Turn on routine')
		expect(weekly).toMatchObject({ period: 'weekly', timezone: zone, reset_hour: 6, reset_minute: 30,
			week_start: 1, target: 5, unit: 'sessions', current_amount: 0 })
		await amount.fill('2')
		expect(await persist('Save progress', schedule + '/progress', 'POST')).toMatchObject({ current_amount: 2, completed_period: false })
		await openPage(p, base + endpoint, legacy ? panel : trigger(true))
		await open(true)
		await total(2)
		if (!legacy) await expect(panel.locator('time[datetime="' + weekly.next_reset_at + '"]')).toContainText('06:30')
		await shot('weekly-two-sessions-after-reload')
		expect(await pause(true)).toMatchObject({ paused: true, current_amount: 2 })
		if (legacy) await expect(amount).toHaveAttribute('readonly', '')
		else await expect(amount).toHaveCount(0)
		expect(await pause(false)).toMatchObject({ paused: false, current_amount: 2 })
		await edit()
		await field('Period', 'Repeat period').selectOption('monthly')
		await field('Day of month', 'Start each month on day').fill('31')
		await field('Target per period').fill('10')
		await field('Unit', 'Unit (optional)').fill('pages')
		const monthly = await persist('Save period and target')
		expect(monthly).toMatchObject({ period: 'monthly', month_day: 31, target: 10, unit: 'pages', current_amount: 0 })
		assert.notEqual(monthly.schedule_key, weekly.schedule_key)
		const [year, month] = weekly.date.split('-').map(Number)
		const historyRoute = `${schedule}/history?year=${year}&month=${month}`
		const history = await read(historyRoute)
		expect(history.periods).toContainEqual(expect.objectContaining({ period: 'weekly', amount: 2, target: 5,
			unit: 'sessions', completed_at: null, schedule_key: weekly.schedule_key }))
		await openPage(p, base + endpoint, legacy ? panel : trigger(true))
		await open(true)
		await total(0)
		await press(button(panel, legacy ? 'View routine history' : 'History'))
		if (weekly.date.slice(0, 7) !== monthly.date.slice(0, 7)) {
			await press(button(panel, weekly.date > monthly.date ? 'Next month' : 'Previous month'))
		}
		await expect(panel.getByText('2 / 5 sessions', { exact: true })).toBeVisible()
		await expect(panel.getByText('Below target', { exact: true })).toBeVisible()
		await shot('monthly-keeps-weekly-partial-history')
		if (!legacy) await press(button(panel, 'Close panel'))
		const completed = taskChange(p, schedule + '/check-in', 'POST')
		await press(legacy ? p.locator('.button--routine-check-in') : button(p, 'Check in for this period'))
		assert((await completed).ok())
		expect(await read(schedule)).toMatchObject({ current_amount: 10, completed_period: true })
		await open(true)
		await edit()
		await field('Period', 'Repeat period').selectOption('daily')
		await field('Reset at', 'Start time in the selected timezone').fill('00:00')
		await field('Target per period').fill('1')
		await field('Unit', 'Unit (optional)').fill('')
		const daily = await persist('Save period and target')
		expect(daily).toMatchObject({ period: 'daily', current_amount: 0, target: 1, unit: '' })
		assert.equal((await read(historyRoute)).total_checkins, 1)
		if (!legacy) await press(button(panel, 'History'))
		const count = legacy ? panel.locator('.routine-stat').last().locator('dd') : panel.getByText('Total completed', { exact: false })
		await expect(count).toHaveText(legacy ? '1 check-in' : /Total completed\s*1$/)
		await shot('daily-retains-one-completed-period')
		assert.equal(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true)
		assert.deepEqual(writes.map(([method]) => method), ['PUT', 'POST', 'PUT', 'PUT', 'PUT', 'POST', 'PUT'])
		assert.equal((await read(endpoint)).done, false)
		console.log(version, width, 'weekly partial amount and pause, monthly day 31, daily return, preserved old amounts and total, exactly seven writes PASS')
	} finally {
		await ctx.close()
	}
}

async function routineBoard() {
	const owner = await actor(1440, 'reader')
	const { p, shot, read, create, send } = owner
	const { path, view } = await project(owner, 'Protect routine board columns')
	const boardPath = view('kanban')
	const boardId = Number(boardPath.split('/').pop())
	const board = (await read(path)).views.find(({ id }) => id === boardId)
	assert(board.default_bucket_id && board.done_bucket_id && board.default_bucket_id !== board.done_bucket_id)
	const item = await create(path + '/tasks', {
		title: 'Leave my check-in in its column',
		bucket_id: board.default_bucket_id,
	})
	const endpoint = taskPath(item)
	const route = endpoint + '/routine'
	await send(route, { method: 'PUT', data: { enabled: true, timezone: 'UTC', revision: 0 } })
	const card = legacy
		? p.locator('.kanban .bucket:first-child .task', { hasText: item.title })
		: p.locator('[data-lane="' + board.default_bucket_id + '"] [data-card="' + item.id + '"]')
	const destination = legacy
		? p.locator('.kanban .bucket:last-child .tasks')
		: p.locator('[data-lane="' + board.done_bucket_id + '"] [data-viewport]')
	await openPage(p, base + boardPath, card)
	await expect(card).toBeVisible()
	await expect(destination).toBeVisible()
	const writes = []
	p.on('request', (req) => {
		const path = new URL(req.url()).pathname
		if (req.method() !== 'GET' && /\/buckets\/\d+\/tasks|\/tasks\/\d+\/position/.test(path)) writes.push(path)
	})
	await (legacy ? card : card.locator('[data-open="' + item.id + '"]')).click({
		modifiers: ['ControlOrMeta'],
	})
	await expect.poll(async () => (await read(endpoint)).routine.completed_today).toBe(true)
	let hint
	if (legacy) {
		await card.dragTo(destination)
		hint = p.locator('.global-notification').getByText(/Routines are not moved to the done bucket/)
	} else {
		const handle = card.locator('[data-move="' + item.id + '"]')
		await expect(handle).toBeInViewport()
		const from = await handle.boundingBox()
		const to = await destination.boundingBox()
		await p.mouse.move(from.x + from.width / 2, from.y + from.height / 2)
		await p.mouse.down()
		await p.mouse.move(to.x + to.width / 2, to.y + 35, { steps: 10 })
		hint = p.getByText('Routine tasks cannot enter the done column', { exact: true })
		await expect(hint).toBeVisible()
		await shot('routine-protected-drop')
		await p.mouse.up()
		await expect(hint).toHaveCount(0)
	}
	if (legacy) await expect(hint).toBeVisible()
	await expect(card).toBeVisible()
	await expect(destination).not.toContainText(item.title)
	assert.deepEqual(writes, [])
	const saved = await read(endpoint)
	assert(!saved.done && saved.routine.completed_today)
	await shot('routine-column-kept')
	await owner.ctx.close()
	console.log(version, 'real Ctrl-click checks in; dragging routine to Done is refused without writes')
}

async function routineReset() {
	const owner = await actor(390, 'reader')
	const { p, shot, read, create, send } = owner
	const { path, view } = await project(owner, 'Routine date boundary')
	const task = await create(path + '/tasks', { title: 'Journal across a daily reset' })
	const list = view('list')
	const endpoint = taskPath(task)
	const routine = endpoint + '/routine'
	// Choose the next UTC boundary with time to load the page. Both application
	// processes and both browsers retain their real clocks.
	const reset = new Date(Math.ceil((Date.now() + 40_000) / 60_000) * 60_000)
	const { routine: before } = await (
		await send(routine, {
			method: 'PUT',
			data: {
				enabled: true,
				timezone: 'UTC',
				revision: 0,
				reset_hour: reset.getUTCHours(),
				reset_minute: reset.getUTCMinutes(),
			},
		})
	).json()
	assert.equal(Date.parse(before.next_reset_at), reset.getTime())
	await send(routine + '/check-in', {
		method: 'POST',
		data: { date: before.date, revision: before.revision, completed: true },
	})
	const row = legacy
		? p.locator('.single-task').filter({ hasText: task.title })
		: p.locator('[data-row="' + task.id + '"]')
	const done = legacy ? row.locator('[data-routine-status="done"]') : button(row, 'Undo check-in')
	const pending = legacy
		? row.locator('[data-routine-status="pending"]')
		: button(row, 'Check in for this period')
	await openPage(p, base + list, done)
	await expect(done).toBeVisible()
	await shot('routine-before-reset')
	const originalDocument = await p.evaluate(() => performance.timeOrigin)
	const refreshed = p
		.waitForResponse(
			(response) =>
				response.request().method() === 'GET' &&
				(legacy
					? match(routine)(response.url())
					: match(path + '/views/' + list.split('/').pop() + '/tasks')(response.url())),
			{ timeout: 125_000 },
		)
		.catch(() => undefined)
	await expect(pending).toBeVisible({ timeout: 123_000 })
	assert((await refreshed)?.ok())
	assert.equal(await p.evaluate(() => performance.timeOrigin), originalDocument)
	const current = await read(routine)
	assert.notEqual(current.date, before.date)
	assert.equal(current.current_amount, 0)
	assert(!current.completed_today)
	const old = await owner.read(
		routine +
			'/history?year=' +
			Number(before.date.slice(0, 4)) +
			'&month=' +
			Number(before.date.slice(5, 7)),
	)
	assert(old.periods.some((entry) => entry.date === before.date && entry.amount === 1))
	await shot('routine-after-reset')
	console.log(version, 'real daily reset refreshes open list, keeps previous record, and preserves document')
	if (!legacy) {
		await owner.press(row.locator('[data-open="' + task.id + '"]'))
		await owner.press(button(p, 'History & settings'))
		const panel = p.getByRole('dialog', { name: 'Periodic check-ins' })
		await owner.press(button(panel, 'History'))
		if (before.date.slice(0, 7) !== current.date.slice(0, 7))
			await owner.press(button(panel, 'Previous month'))
		const calendar = panel.getByRole('table')
		await expect(calendar.locator('time[datetime="' + before.date + '"]')).toContainText('checked in')
		await shot('routine-custom-reset-history')
		console.log(version, 'daily progress with a custom reset time is marked on its starting date')
	}
	await owner.ctx.close()
}

async function routineEligibility() {
	const owner = await actor(390, 'reader')
	const { p, press, shot, create, send, read } = owner
	const { path } = await project(owner, 'Start check-ins only after an explicit task change')
	for (const reason of ['repeat', 'done']) {
		const item = await create(path + '/tasks', { title: 'Check-in prerequisite for ' + reason })
		const endpoint = taskPath(item)
		const routinePath = endpoint + '/routine'
		const configuration = { enabled: true, timezone: 'Asia/Kathmandu', revision: 0 }
		const { routine } = await (await send(routinePath, { method: 'PUT', data: configuration })).json()
		await send(routinePath + '/check-in', {
			method: 'POST',
			data: { date: routine.date, revision: routine.revision, completed: true },
		})
		const historyPath =
			routinePath +
			'/history?year=' +
			Number(routine.date.slice(0, 4)) +
			'&month=' +
			Number(routine.date.slice(5, 7))
		const [original] = (await read(historyPath)).items
		await send(routinePath, { method: 'PUT', data: { ...routine, enabled: false } })
		await send(endpoint, {
			method: 'PATCH',
			data: [
				{
					op: 'replace',
					path: reason === 'done' ? '/done' : '/repeat_after',
					value: reason === 'done' ? true : 86400,
				},
			],
		})
		const writes = []
		const isRoutine = match(routinePath)
		const record = (request) => {
			if (isRoutine(request.url()) && request.method() !== 'GET') writes.push(request.method())
		}
		p.on('request', record)
		await openPage(p, base + endpoint, taskTitle(p, item))
		const panel = legacy ? p.locator('.task-routine') : p.getByRole('dialog', { name: 'Periodic check-ins' })
		const launcher = legacy ? p.locator('.task-routine-action') : button(p, 'Periodic check-ins')
		await press(launcher)
		const hint = legacy
			? panel.locator('[data-routine-blocker="' + reason + '"]')
			: panel.getByText(reason === 'done' ? /select Reopen/ : /Set Recurrence to Never/)
		await expect(hint).toBeVisible()
		const blocked = button(panel, legacy ? 'Turn on daily routine' : 'Settings')
		if (legacy) await expect(blocked).toHaveAttribute('aria-disabled', 'true')
		else await expect(blocked).toBeDisabled()
		await blocked.dispatchEvent('click')
		await expect(hint).toBeVisible()
		assert.deepEqual(writes, [])
		const untouched = await read(endpoint)
		assert.strictEqual(untouched.done, reason === 'done')
		assert.equal(untouched.repeat_after, reason === 'repeat' ? 86400 : 0)
		assert(!untouched.routine.enabled)
		await shot('routine-eligibility-' + reason)

		await press(button(panel, legacy ? 'View routine history' : 'History'))
		const savedRecord = panel.locator(
			(legacy ? '.routine-record' : '.line') + '[data-date="' + routine.date + '"]',
		)
		await expect(savedRecord).toContainText('Asia/Kathmandu')
		if (!legacy) await press(button(panel, 'Close panel'))
		let changed
		if (legacy) {
			changed = taskChange(p, endpoint)
			await press(button(hint, reason === 'done' ? 'Reopen task' : 'Remove ordinary repeat'))
		} else if (reason === 'done') {
			changed = taskChange(p, endpoint)
			await press(button(p, 'Reopen'))
		} else {
			await press(button(p, 'Edit task'))
			const properties = p.getByRole('dialog', { name: 'Edit task', exact: true })
			await properties
				.getByRole('combobox', { name: 'Recurrence', exact: true })
				.selectOption({ label: 'Never' })
			changed = taskChange(p, endpoint)
			await press(button(properties, 'Save'))
		}
		assert((await changed).ok())
		assert.deepEqual(writes, [])
		const unblocked = await read(endpoint)
		assert(!unblocked.done)
		assert.equal(unblocked.repeat_after, 0)
		assert(!unblocked.routine.enabled)
		if (!legacy) {
			await press(launcher)
			await press(button(panel, 'Set up'))
			const enable = panel.getByRole('checkbox', { name: 'Enable check-ins' })
			if (!(await enable.isChecked())) await press(enable)
		}
		const enabled = taskChange(p, routinePath, 'PUT')
		await press(button(panel, legacy ? 'Turn on daily routine' : 'Save changes'))
		assert((await enabled).ok())
		assert.deepEqual(writes, ['PUT'])
		assert((await read(routinePath)).enabled)
		assert.equal((await read(historyPath)).items[0].completed_at, original.completed_at)
		p.off('request', record)
	}
	await owner.ctx.close()
	console.log(
		version,
		'completed and repeating tasks require an explicit change and a separate enable, existing history remains readable',
	)
}

async function relatedDescription(recovery = false) {
	for (const width of recovery ? [390] : [1440, 390]) {
		const owner = await actor(width, 'reader')
		const { p, press, shot, create, read, send } = owner
		const source = await project(owner, 'Source of description ' + width)
		const destination = width === 1440 ? source : await project(owner, 'Related task project ' + width)
		const item = await create(source.path + '/tasks', { title: 'Source description task', description: '<p>Original field notes</p>' })
		const target = await create(destination.path + '/tasks', { title: 'Related target task', description: '<p>Separate field notes</p>' })
		const endpoint = taskPath(item)
		await send(endpoint + '/relations', { method: 'POST', status: 201,
			data: { relation_kind: 'related', other_task_id: target.id },
		})

		const description = legacy
			? p.locator('.task-view .details.content.description')
			: p.getByRole('region', { name: 'Description', exact: true })
		const edit = legacy ? description.locator('.tiptap button.done-edit') : button(description, 'Edit description')
		const editor = legacy ? description.locator('.tiptap__editor .tiptap.ProseMirror') : description.getByRole('textbox', { name: 'Task description', exact: true })
		const link = legacy
			? p.locator('.related-tasks a').filter({ hasText: target.title }).first()
			: p.locator('.links').getByRole('button', { name: new RegExp(target.title) }).first()
		await openPage(p, base + endpoint, edit)
		await expect(link).toBeVisible()
		await press(edit)
		let prompts = 0
		p.on('dialog', (dialog) => {
			prompts++
			void dialog.dismiss()
		})
		let writes = 0
		p.on('request', (request) => {
			if (match(endpoint)(request.url()) && request.method() !== 'GET') writes++
		})
		let releaseResponse
		if (recovery) {
			const heldResponse = new Promise((resolve) => (releaseResponse = resolve))
			await p.route(match(endpoint), async (route) => {
				if (route.request().method() === 'GET') return route.continue()
				assert.equal((await route.fetch()).status(), 200)
				await heldResponse
				await route.abort('failed')
			})
		}
		const text = 'Fresh notes before a linked task opens'
		await editor.fill(text)
		const original = p.url()
		await press(link)
		if (recovery) {
			try {
				await expect.poll(() => writes).toBe(1)
				await expect(link).toHaveAttribute('aria-disabled', 'true')
				await link.evaluate((button) => button.click())
				await expect(p).toHaveURL(original)
			} finally {
				releaseResponse()
			}
			await expect(description.getByRole('alert')).toContainText('Save unconfirmed')
			await expect(p).toHaveURL(original)
			await expect(editor).toContainText(text)
			await press(link)
			await expect.poll(() => prompts).toBe(1)
			await expect(p).toHaveURL(original)
			await shot('related-description-unconfirmed')
		} else {
			try {
				await expect(p).toHaveURL((url) => legacy
					? url.pathname === taskPath(target)
					: url.searchParams.get('task') === String(target.id), { timeout: 3000 })
			} catch (error) {
				console.log(version, width, 'related navigation did not complete', { prompts, writes })
				await shot('related-description-stayed')
				throw error
			}
			assert.equal(prompts, 0)
			await expect(description).toContainText('Separate field notes')
			await expect(description).not.toContainText(text)
			await shot('related-description-target')
		}
		await expect.poll(async () => (await read(endpoint)).description).toContain(text)
		assert.equal(writes, 1)
		assert.match((await read(taskPath(target))).description, /Separate field notes/)
		await owner.ctx.close()
		console.log(version, width, recovery ? 'lost description receipt retained source without a second write PASS' : 'related task opened and saved only source description once PASS')
	}
}

async function duplicateRecovery() {
	for (const width of [1440, 390]) {
		const owner = await actor(width, 'reader')
		const { p, press, shot, create, read, send } = owner
		const { path } = await project(owner, 'Duplicate task records ' + width)
		const original = await create(path + '/tasks', { title: 'Calibration tasks', description: '<p>Draft source</p>' })
		const endpoint = taskPath(original)
		const copy = endpoint + '/duplicate'
		const copies = async () => (await read(endpoint)).related_tasks?.copiedto ?? []
		const start = button(p, legacy ? 'Duplicate' : 'Duplicate task')
		const neighbor = legacy ? null : await create(path + '/tasks', { title: 'Independent field notes' })
		if (neighbor) await send(endpoint + '/relations', { method: 'POST', status: 201,
			data: { relation_kind: 'related', other_task_id: neighbor.id } })
		await openPage(p, base + endpoint, taskTitle(p, original))
		await expect(start).toBeVisible()
		if (legacy) {
			const acknowledged = taskChange(p, copy, 'POST')
			await press(start)
			const result = await acknowledged
			assert.equal(result.status(), 201)
			const { duplicated_task: confirmed } = await result.json()
			assert.equal(confirmed.project_id, original.project_id)
			assert.notEqual(confirmed.id, original.id)
			assert.match((await read(taskPath(confirmed))).description, /Draft source/)
			await expect(p).toHaveURL(new RegExp(taskPath(confirmed) + '$'))
			await shot('duplicate-legacy-receipt')
			console.log(version, width, 'explicit task copy, actual 201, new independent record opens PASS')
			await owner.ctx.close()
			continue
		}
		const prior = await send(copy, { method: 'POST', status: 201 })
		const priorId = (await prior.json()).duplicated_task.id
		assert((await copies()).some((row) => row.id === priorId))
		const countReviews = () => p.evaluate(() =>
			Object.keys(sessionStorage).filter((key) => key.startsWith('astering.review.v1.')).length)
		assert.equal(await countReviews(), 0)
		let writes = 0
		let real
		await p.route(match(copy), async (route) => {
			if (route.request().method() !== 'POST' || ++writes !== 1) return route.continue()
			if (observe === '0') assert.equal(await countReviews(), 1)
			const result = await route.fetch()
			assert.equal(result.status(), 201)
			real = (await result.json()).duplicated_task
			return route.fulfill({ status: 503, json: { message: 'Proxy hid the completed response' } })
		})
		const dialog = p.getByRole('dialog', { name: 'Duplicate this task?' })
		const submit = button(dialog, 'Duplicate')
		await press(start)
		const unconfirmed = taskChange(p, copy, 'POST')
		await press(submit)
		assert.equal((await unconfirmed).status(), 503)
		await expect(dialog.getByRole('alert')).toBeVisible()
		await expect(submit).toBeDisabled()
		assert((await copies()).some((row) => row.id === real.id))
		await press(button(dialog, 'Cancel'))
		await p.evaluate(() => { window.copyRecoveryDocument = true })
		await press(p.locator('.links').getByRole('button', { name: new RegExp(neighbor.title) }).first())
		await expect(taskTitle(p, neighbor)).toBeVisible()
		await press(start)
		await expect(submit).toBeEnabled()
		await press(button(dialog, 'Cancel'))
		await press(p.locator('.links').getByRole('button', { name: new RegExp(original.title) }).first())
		await expect(taskTitle(p, original)).toBeVisible()
		assert.equal(await p.evaluate(() => window.copyRecoveryDocument), true)
		await press(start)
		if (observe !== '1') {
			await expect(submit).toBeDisabled()
			await press(button(dialog, 'Cancel'))
			await p.reload()
			await expect(taskTitle(p, original)).toBeVisible()
			assert.equal(await p.evaluate(() => window.copyRecoveryDocument), undefined)
			await press(start)
		}
		if (observe === '1' || observe === 'reload') {
			await expect(submit).toBeEnabled()
			await shot('duplicate-unconfirmed-reopened')
			const repeated = taskChange(p, copy, 'POST')
			await press(submit)
			assert.equal((await repeated).status(), 201)
			assert.equal((await copies()).length, 3)
			assert.equal(writes, 2)
			console.log(version, width, observe, 'after lost reply the same source was duplicated again')
			await owner.ctx.close()
			continue
		}
		await expect(submit).toBeDisabled()
		const check = button(dialog, 'Check for copies')
		const task = match(endpoint)
		let checks = 0
		await p.route(task, (route) => {
			if (route.request().method() === 'GET' && ++checks === 1)
				return route.fulfill({ status: 503, json: { message: 'Read temporarily unavailable' } })
			return route.continue()
		})
		await press(check)
		await expect(dialog.getByRole('alert')).toContainText('Could not check for copies')
		await expect(submit).toBeDisabled()
		await press(check)
		const available = dialog.locator('a[href="' + taskPath(real) + '"]')
		await expect(available).toBeVisible()
		await expect(dialog.locator('a[href="/tasks/' + priorId + '"]')).toBeVisible()
		await expect(submit).toBeDisabled()
		const page = owner.ctx.waitForEvent('page')
		await press(available)
		const opened = await page
		await expect(opened).toHaveURL(new RegExp(taskPath(real) + '$'))
		await opened.close()
		assert.equal((await copies()).length, 2)
		assert.equal(writes, 1)
		await shot('duplicate-checked')
		await press(button(dialog, 'Finish checking'))
		await expect(dialog).toHaveCount(0)
		assert.equal(await countReviews(), 0)
		assert.equal(writes, 1)
		await press(start)
		await expect(submit).toBeEnabled()
		await press(button(dialog, 'Cancel'))
		await owner.ctx.close()
		console.log(version, width, 'unknown copy guarded across reopen and reload, 503 read retried, genuine linked copy opens, zero additional writes PASS')
	}
}

async function dateShortcut() {
	const owner = await actor(1440, 'reader')
	const { p, ctx, create, read, shot } = owner
	const { path } = await project(owner, 'Task deadline keyboard')
	const task = await create(path + '/tasks', { title: 'Choose a deadline with the keyboard' })
	const endpoint = taskPath(task)
	const trigger = button(p, legacy ? 'Set Due Date' : 'Task shortcuts')
	const picker = legacy ? p.locator('.datepicker-popup').filter({ visible: true }) : p.getByRole('dialog', { name: 'Due date', exact: true })
	const writes = []
	p.on('request', (request) => {
		if (match(endpoint)(request.url()) && request.method() === 'PATCH') writes.push(request.method())
	})
	try {
		await openPage(p, base + endpoint, trigger)
		await expect(trigger).toBeVisible()
		if (!legacy) {
			await trigger.click()
			const shortcuts = p.getByRole('dialog', { name: 'Task shortcuts', exact: true })
			await shortcuts.getByRole('checkbox', { name: 'Enable single-key actions on this board' }).check()
			await button(shortcuts, 'Back to task').click()
			await expect(trigger).toBeFocused()
		}
		await trigger.press('d')
		if (!legacy) {
			await expect(picker.or(p.getByRole('dialog', { name: 'Edit task', exact: true })).first()).toBeVisible()
			await shot('keyboard-date-opening')
		}
		await expect(picker).toBeVisible()
		const options = legacy ? picker.locator('.datepicker__quick-select-date') : picker.locator('[data-quick-date]')
		await expect(options.first()).toBeVisible()
		await expect(options.first()).not.toBeFocused()
		await p.keyboard.press('Tab')
		await expect(options.first()).toBeFocused()
		await p.keyboard.press('ArrowUp')
		await expect(options.first()).toBeFocused()
		await p.keyboard.press('ArrowDown')
		await expect(options.nth(1)).toBeFocused()
		assert.deepEqual(writes, [])
		const saved = taskChange(p, endpoint)
		await p.keyboard.press('Enter')
		assert((await saved).ok())
		await expect(picker).toHaveCount(0)
		const stored = (await read(endpoint)).due_date
		assert(stored && !stored.startsWith('0001-01-01'))
		assert.deepEqual(writes, ['PATCH'])
		if (!legacy) await expect(button(p, 'Due date')).toBeFocused()
		await trigger.press('d')
		await expect(picker).toBeVisible()
		const time = legacy ? picker.getByRole('textbox', { name: 'Minutes', exact: true }) : picker.locator('input[type="time"]')
		await time.fill(legacy ? '47' : '11:47')
		assert.deepEqual(writes, ['PATCH'])
		const timeSaved = taskChange(p, endpoint)
		await time.press('Enter')
		assert((await timeSaved).ok())
		await expect(picker).toHaveCount(0)
		const finalDate = (await read(endpoint)).due_date
		assert.equal(new Date(finalDate).getUTCMinutes(), 47)
		assert.deepEqual(writes, ['PATCH', 'PATCH'])
		const reopened = legacy ? button(p, 'Set Due Date') : button(p, 'Due date')
		await openPage(p, base + endpoint, reopened)
		await expect(reopened).toBeVisible()
		await reopened.click()
		await expect(picker).toBeVisible()
		await p.keyboard.press('Escape')
		await expect(picker).toHaveCount(0)
		assert.equal((await read(endpoint)).due_date, finalDate)
		assert.deepEqual(writes, ['PATCH', 'PATCH'])
		console.log(version, 'task deadline shortcut, Tab and arrow traversal, quick choice and exact time each write once, Escape and reload PASS')
	} finally {
		await ctx.close()
	}
}

async function dateTouch() {
	const owner = await actor(390, 'reader')
	const { p, ctx, create, read, send, press, shot } = owner
	await send('/user/settings/general', {
		method: 'PATCH', patchType: 'application/merge-patch+json', status: [200, 204, 304],
		data: { timezone: 'UTC', language: 'en' },
	})
	const { path } = await project(owner, 'Mobile deadline controls')
	const original = '2034-01-19T09:00:00Z'
	const task = await create(path + '/tasks', { title: 'Choose a precise deadline time', due_date: original })
	await create(path + '/users', { username: 'editor', permission: 0 })
	const endpoint = taskPath(task)
	const control = legacy ? 'Set Due Date' : 'Due date'
	const trigger = button(p, control)
	const picker = legacy ? p.locator('.datepicker-popup').filter({ visible: true }) : p.getByRole('dialog', { name: 'Due date', exact: true })
	const time = legacy ? picker.getByRole('textbox', { name: 'Minutes', exact: true }) : picker.locator('input[type="time"]')
	const complete = button(picker, 'Confirm')
	const writes = []
	p.on('request', (request) => {
		if (match(endpoint)(request.url()) && request.method() === 'PATCH') writes.push(request.method())
	})
	async function open() {
		await press(trigger)
		await expect(picker).toBeVisible()
		if (!legacy) {
			await press(button(picker, 'Set time'))
			await expect(time).toBeFocused()
		}
		await expect(time).toBeVisible()
	}
	try {
		await openPage(p, base + endpoint, trigger)
		await open()
		await time.fill(legacy ? '37' : '09:37')
		await shot('mobile-deadline-before-confirm')
		assert.deepEqual(writes, [])
		await p.keyboard.press('Escape')
		await expect(picker).toHaveCount(0)
		assert.equal(Date.parse((await read(endpoint)).due_date), Date.parse(original))
		await open()
		await time.fill(legacy ? '37' : '09:37')
		const saved = taskChange(p, endpoint)
		await press(complete)
		assert((await saved).ok())
		await expect(picker).toHaveCount(0)
		if (!legacy) await expect(trigger).toBeFocused()
		assert.deepEqual(writes, ['PATCH'])
		const stored = (await read(endpoint)).due_date
		assert.equal(Date.parse(stored), Date.parse('2034-01-19T09:37:00Z'))
		await openPage(p, base + endpoint, trigger)
		await open()
		await expect(time).toHaveValue(legacy ? '37' : '09:37')
		assert.equal(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), true)
		await shot('mobile-deadline-readback')
		await p.keyboard.press('Escape')
		await expect(picker).toHaveCount(0)
		if (!legacy) {
			await press(trigger)
			const direct = taskChange(p, endpoint)
			await press(picker.locator('[data-date="2034-01-20"]'))
			assert((await direct).ok())
			await expect(picker.getByRole('status')).toHaveText('Saved')
			assert.equal(Date.parse((await read(endpoint)).due_date), Date.parse('2034-01-20T09:37:00Z'))
			assert.deepEqual(writes, ['PATCH', 'PATCH'])
			await press(button(picker, 'Done'))
			await expect(trigger).toBeFocused()
		}
		const viewer = await actor(390, 'editor')
		try {
			await openPage(viewer.p, base + endpoint, taskTitle(viewer.p, task))
			await expect(taskTitle(viewer.p, task)).toBeVisible()
			await expect(button(viewer.p, control)).toHaveCount(0)
			await viewer.send(endpoint, { method: 'PATCH', status: [403, 404], data: [{ op: 'replace', path: '/due_date', value: original }] })
		} finally {
			await viewer.ctx.close()
		}
		assert.equal(Date.parse((await read(endpoint)).due_date), Date.parse(legacy ? stored : '2034-01-20T09:37:00Z'))
		console.log(version, '390 touch time editing, Escape discards, one confirmed time write, real read-only denial PASS')
	} finally {
		await ctx.close()
	}
}

async function scheduleDates(width) {
	const owner = await actor(width, 'reader', 'America/Los_Angeles')
	const { p, ctx, create, read, send, press, shot } = owner
	await send('/user/settings/general', {
		method: 'PATCH', patchType: 'application/merge-patch+json', status: [200, 204, 304], data: { timezone: 'UTC' },
	})
	const projectTitle = 'Release schedule without an explicit end'
	const { path } = await project(owner, projectTitle)
	const year = 2034
	const startDay = `${year}-03-02`
	const dueDay = `${year}-03-12`
	const endDay = `${year}-03-20`
	const at = (day) => day + 'T12:23:45Z'
	const task = await create(path + '/tasks', { title: 'Plan the release', priority: 1,
		start_date: at(startDay), due_date: at(dueDay), end_date: at(endDay) })
	const endpoint = taskPath(task)
	const oldField = (title) => p.locator('.task-view .columns.details .column').filter({ hasText: title })
	const trigger = (edge) => button(p, legacy ? `Set ${edge} Date` : `${edge} date`)
	const picker = (edge) => legacy
		? (width < 500 ? p : oldField(`${edge} Date`)).locator('.datepicker-popup').filter({ visible: true })
		: p.getByRole('dialog', { name: `${edge} date`, exact: true })
	const writes = []
	await p.route(api + endpoint, (route) => {
		if (route.request().method() === 'PATCH') writes.push(route.request().postDataJSON())
		return route.fallback()
	})
	try {
		await openPage(p, base + endpoint, taskTitle(p, task))
		for (const edge of ['Start', 'End']) {
			const open = trigger(edge)
			await press(open)
			const dialog = picker(edge)
			await expect(dialog).toBeVisible()
			const first = (legacy ? dialog.locator('.datepicker__quick-select-date') : dialog.locator('[data-quick-date]')).first()
			await expect(first).not.toBeFocused()
			if (width === 1440) {
				await p.keyboard.press('Tab')
				await expect(first).toBeFocused()
				await shot(edge.toLowerCase() + '-date-quick-focus')
			}
			await p.keyboard.press('Escape')
			await expect(dialog).toHaveCount(0)
			if (!legacy) await expect(open).toBeFocused()
		}
		assert.deepEqual(writes, [], 'Opening, keyboard selection and Escape must not write')
		if (width === 1440) {
			if (!legacy) {
				await press(trigger('Start'))
				const dialog = picker('Start')
				const movedDay = `${year}-03-04`
				await press(dialog.locator('[data-date="' + movedDay + '"]'))
				assert.equal(Date.parse((await read(endpoint)).start_date), Date.parse(at(startDay)))
				const changed = taskChange(p, endpoint)
				await press(button(dialog, 'Confirm'))
				assert((await changed).ok())
				await expect(trigger('Start')).toBeFocused()
				const stored = await read(endpoint)
				assert.equal(Date.parse(stored.start_date), Date.parse(at(movedDay)))
				assert.equal(Date.parse(stored.due_date), Date.parse(at(dueDay)))
				assert.deepEqual(writes.flatMap((patch) => patch.filter(({ op }) => op !== 'test').map(({ path }) => path)), ['/start_date'])
			}
			console.log(version, width, 'Start and End independent quick pickers, Tab, Escape with zero writes and candidate real exact Start PATCH PASS')
			return
		}
		let changed = taskChange(p, endpoint)
		if (legacy) await press(button(oldField('End Date'), 'Remove end date'))
		else {
			await press(trigger('End'))
			const dialog = picker('End')
			await press(button(dialog, 'Clear date'))
			assert.equal(Date.parse((await read(endpoint)).end_date), Date.parse(at(endDay)))
			await shot('clear-end-before-confirming')
			await press(button(dialog, 'Confirm'))
		}
		assert((await changed).ok())
		if (!legacy) await expect(trigger('End')).toBeFocused()
		await openPage(p, base + endpoint, taskTitle(p, task))
		if (legacy) await expect(oldField('End Date')).toHaveCount(0)
		else await expect(trigger('End')).toHaveText('Set date')
		await shot('end-remains-clear-after-reload')
		if (legacy) {
			changed = taskChange(p, endpoint)
			await oldField('Priority').locator('.select select').selectOption('Urgent')
		} else {
			await press(button(p, 'Edit task'))
			const edit = p.getByRole('dialog', { name: 'Edit task', exact: true })
			await edit.getByRole('combobox', { name: 'Priority', exact: true }).selectOption('4')
			changed = taskChange(p, endpoint)
			await press(button(edit, 'Save'))
		}
		assert((await changed).ok())
		const actual = writes.map((body) => body.filter(({ op }) => op !== 'test').map(({ path }) => path))
		assert.deepEqual(actual, [['/end_date'], ['/priority']])
		assert(writes[0].some(({ op, value }) => op !== 'test' && value === '0001-01-01T00:00:00Z'))
		const stored = await read(endpoint)
		assert.equal(stored.priority, 4)
		assert(!stored.end_date || stored.end_date.startsWith('0001-01-01'))
		assert.equal(Date.parse(stored.start_date), Date.parse(at(startDay)))
		assert.equal(Date.parse(stored.due_date), Date.parse(at(dueDay)))
		const projectId = Number(path.split('/').at(-1))
		const timeline = await read(`/projects/timeline?year=${year}&timezone=UTC&project=${projectId}`)
		expect(timeline.items.find(({ id }) => id === projectId)).toMatchObject({ start_date: startDay, end_date: dueDay, scheduled_days: 11 })
		const lane = legacy ? p.locator('.lane').filter({ hasText: projectTitle })
			: p.locator('.history article').filter({ has: p.getByRole('link', { name: projectTitle, exact: true }) })
		await openPage(p, base + `/projects/history?year=${year}&project=${projectId}`, lane)
		await expect(lane).toContainText(legacy ? 'of 11 scheduled days in ' + year : 'Elapsed / scheduled 0/11 days')
		await shot('history-ends-at-independent-due-date')
		await create(path + '/users', { username: 'editor', permission: 0 })
		const viewer = await actor(390, 'editor')
		try {
			await openPage(viewer.p, base + endpoint, taskTitle(viewer.p, task))
			await expect(button(viewer.p, legacy ? 'Set End Date' : 'End date')).toHaveCount(0)
			await viewer.send(endpoint, { method: 'PATCH', status: [403, 404], data: [{ op: 'replace', path: '/end_date', value: at(endDay) }] })
		} finally {
			await viewer.ctx.close()
		}
		console.log(version, width, 'exact end clearing, unrelated priority write, persisted independent due and Start, actual eleven-day history and viewer denial PASS')
	} finally {
		await ctx.close()
	}
}

async function allDayScheduleDates() {
	const owner = await actor(320, 'reader', 'America/Los_Angeles')
	const { p, ctx, create, read, press, shot } = owner
	const { path } = await project(owner, 'Scope an inclusive all-day range')
	const due = '2034-05-09T15:00:00Z'
	const task = await create(path + '/tasks', { title: 'Three all-day sessions', all_day: true,
		all_day_start: '2034-05-03', all_day_end: '2034-05-06', due_date: due })
	const endpoint = taskPath(task)
	const trigger = button(p, 'End date')
	const dialog = p.getByRole('dialog', { name: 'End date', exact: true })
	const writes = []
	await p.route(api + endpoint, (route) => {
		if (route.request().method() === 'PATCH') writes.push(route.request().postDataJSON())
		return route.fallback()
	})
	try {
		await openPage(p, base + endpoint, trigger)
		await expect(trigger).toHaveText('2034-05-05')
		await press(trigger)
		await expect(dialog.locator('input[type="time"]')).toHaveCount(0)
		await expect(button(dialog, 'Clear date')).toBeDisabled()
		await press(dialog.locator('[data-date="2034-05-02"]'))
		await press(button(dialog, 'Confirm'))
		await expect(dialog.getByRole('alert')).toHaveText('The start must be on or before the end.')
		assert.deepEqual(writes, [])
		await press(dialog.locator('[data-date="2034-05-07"]'))
		const changed = taskChange(p, endpoint)
		await press(button(dialog, 'Confirm'))
		assert((await changed).ok())
		await expect(trigger).toBeFocused()
		await expect(trigger).toHaveText('2034-05-07')
		assert.deepEqual(writes.flatMap((patch) => patch.filter(({ op }) => op !== 'test').map(({ path }) => path)), ['/all_day_end'])
		const stored = await read(endpoint)
		expect(stored).toMatchObject({ all_day: true, all_day_start: '2034-05-03', all_day_end: '2034-05-08' })
		assert.equal(Date.parse(stored.due_date), Date.parse(due))
		assert.equal(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true)
		await shot('all-day-inclusive-end-saved')
		console.log('candidate 320 touch inclusive End, rejects reversed range with zero mutations, one exclusive-boundary PATCH PASS')
	} finally {
		await ctx.close()
	}
}

async function scrollDetails() {
	const owner = await actor(1280)
	const { p, ctx, create, shot } = owner
	const title = 'Task details scrolling'
	const long = (tail) =>
		Array.from({ length: 42 }, (_, index) =>
			`<p>Section ${index + 1} explains delivery, verification and the handover to the next owner.</p>`,
		).join('') + `<p>${tail}</p>`
	const endText = 'Last paragraph before handover'
	const lastComment = 'Last discussion paragraph'
	const watched = new Set()
	const writes = []
	p.on('request', (request) => {
		const url = new URL(request.url())
		if (watched.has(url.pathname) && !['GET', 'HEAD'].includes(request.method())) writes.push(request.method())
	})
	try {
		const { path } = await project(owner, title)
		const tasks = []
		for (const [label, description] of [
			['Long description', long(endText)],
			['Long discussion', '<p>A short description before the discussion.</p>'],
			['Short task', '<p>A single paragraph.</p>'],
		]) {
			const task = await create(path + '/tasks', { title: label, description })
			tasks.push(task)
			watched.add('/api/v2' + taskPath(task))
			watched.add('/api/v2' + taskPath(task) + '/comments')
		}
		await create(taskPath(tasks[1]) + '/comments', { comment: long(lastComment) })
		await p.setViewportSize({ width: 1280, height: 800 })
		const jump = legacy
			? p.locator('.scroll-to-comments-button')
			: button(p, 'Jump to end of task details')
		const marker = legacy
			? p.locator('.content-bottom-marker')
			: p.getByRole('group', { name: 'End of task details', exact: true })
		for (const [index, task] of tasks.entries()) {
			await openPage(p, base + taskPath(task), taskTitle(p, task))
			await expect(taskTitle(p, task)).toBeVisible()
			if (index < 2) {
				await expect(p.getByText(index === 0 ? endText : lastComment, { exact: true })).toBeAttached()
				await expect(jump).toBeVisible({ timeout: 5000 })
				await shot(index === 0 ? 'task-long-description-before' : 'task-long-discussion-before')
				if (index === 0 || legacy) await jump.click()
				else {
					await expect(button(p, 'Close')).toBeFocused()
					await p.keyboard.press('Shift+Tab')
					await expect(jump).toBeFocused()
					await p.keyboard.press('Enter')
				}
			} else {
				await marker.scrollIntoViewIfNeeded()
			}
			await expect.poll(() => marker.evaluate((node) => {
				const rect = node.getBoundingClientRect()
				const viewport = node.closest('.content')
				const bottom = viewport?.closest('dialog.detail')
					? viewport.getBoundingClientRect().bottom
					: innerHeight
				return rect.top >= 0 && rect.bottom <= bottom + 1
			})).toBe(true)
			await expect(jump).toBeHidden()
			if (!legacy && index < 2) await expect(marker).toBeFocused()
			await shot(index < 2 ? `task-long-${index === 0 ? 'description' : 'discussion'}-end` : 'task-short-end')
		}
		const phone = await actor(375)
		try {
			await phone.p.setViewportSize({ width: 375, height: 667 })
			const task = tasks[0]
			await openPage(phone.p, base + taskPath(task), taskTitle(phone.p, task))
			await expect(phone.p.getByText(endText, { exact: true })).toBeAttached()
			await expect(legacy ? phone.p.locator('.scroll-to-comments-button') : button(phone.p, 'Jump to end of task details')).toBeHidden()
			const top = () => phone.p.evaluate((useLegacy) => useLegacy
				? window.scrollY
				: document.querySelector('dialog.detail .content').scrollTop, legacy)
			assert.equal(await top(), 0)
			if (engine === 'chromium') {
				const touch = await phone.ctx.newCDPSession(phone.p)
				await touch.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: 180, y: 545 }] })
				for (const y of [500, 450, 390, 330, 270]) {
					await touch.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: 180, y }] })
				}
				await touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
				await expect.poll(top).toBeGreaterThan(100)
				await touch.detach()
			}
			await phone.shot('task-phone-long-description')
		} finally {
			await phone.ctx.close()
		}
		assert.deepEqual(writes, [])
		console.log(version, '1280 desktop long description, long discussion, short task and 375 touch reading PASS')
	} finally {
		await ctx.close()
	}
}

try {
	await {
		subscription,
		recurrence,
		deletion,
		routine,
		'routine-detail': routineDetail,
		'routine-schedule': async () => { await routineSchedule(1440); await routineSchedule(320) },
		'routine-board': routineBoard,
		'deletion-list': () => deletion('list'),
		'deletion-home': async () => { await deletionFromHome(1440); await deletionFromHome(390) },
		'deletion-home-safety': deletionFromHomeSafety,
		'deletion-neighbor': () => deletion('kanban', true),
		'routine-reset': routineReset,
		'routine-eligibility': routineEligibility,
		'related-description': () => relatedDescription(),
		'related-description-recovery': () => relatedDescription(true),
		'description-transitions': () =>
			descriptionFlows({ actor, project, openPage, taskPath, taskChange, legacy, version, base, api, expect }),
		'scroll-details': scrollDetails,
		'assignee-persistence': () => assigneePersistence({ actor, project, openPage, taskPath, taskChange, legacy, version, base, expect }),
		'legacy-checklist': () => legacyChecklist({ actor, project, openPage, taskPath, taskChange, legacy, version, base, expect }),
		'leave-deleted-draft': () => leaveDeletedDraft({ actor, project, openPage, taskPath, legacy, version, base, expect }),
		'task-label-receipts': async () => {
			const { taskLabelReceipts } = await import('./task-follow-fields.mjs')
			await taskLabelReceipts({ actor, project, openPage, taskPath, legacy, version, base, expect })
		},
		'task-priority-progress': async () => {
			const { taskPriorityProgress } = await import('./task-follow-fields.mjs')
			await taskPriorityProgress({ actor, project, openPage, taskPath, legacy, version, base, expect })
		},
		'task-link-geometry': async () => {
			const { taskLinkGeometry } = await import('./task-follow-geometry.mjs')
			await taskLinkGeometry({ actor, project, openPage, taskPath, legacy, version, base, expect })
		},
		'list-actions': async () => {
			const { listActions } = await import('./task-follow-list-actions.mjs')
			await listActions({ actor, project, openPage, taskPath, legacy, version, base, expect })
		},
		'list-favorite-access': async () => {
			const { listFavoriteAccess } = await import('./task-follow-list-actions.mjs')
			await listFavoriteAccess({ actor, project, openPage, taskPath, legacy, version, base, expect })
		},
		'task-view-cache': async () => {
			const { taskViewCache } = await import('./task-follow-view-cache.mjs')
			await taskViewCache({ actor, project, openPage, taskPath, legacy, version, base, expect })
		},
		'description-close': async () => {
			const { descriptionClose } = await import('./task-follow-description-close.mjs')
			await descriptionClose({ actor, project, openPage, taskPath, legacy, version, base, expect })
		},
		'description-close-guards': async () => {
			const { descriptionCloseGuards } = await import('./task-follow-description-close.mjs')
			await descriptionCloseGuards({ actor, project, openPage, taskPath, legacy, version, base, expect })
		},
		'description-adjacent': async () => {
			const { descriptionAdjacent } = await import('./task-follow-description-close.mjs')
			await descriptionAdjacent({ actor, project, openPage, taskPath, legacy, version, base, expect })
		},
		'task-body': async () => {
			const { taskBody } = await import('./task-follow-body.mjs')
			await taskBody({ actor, project, openPage, taskPath, legacy, version, base, expect })
		},
		'task-date-exact': async () => {
			const { taskDateExact } = await import('./task-follow-date-exact.mjs')
			await taskDateExact({ actor, project, openPage, taskPath, legacy, version, base, expect })
		},
		'task-date-noon': async () => {
			const { taskDateNoon } = await import('./task-follow-date-exact.mjs')
			await taskDateNoon({ actor, project, openPage, taskPath, legacy, version, base, expect })
		},
		reminders: async () => {
			const { taskReminders } = await import('./task-follow-reminders.mjs')
			await taskReminders({ actor, project, openPage, taskPath, taskChange, legacy, version, base, expect })
		},
		'duplicate-recovery': duplicateRecovery,
		'date-shortcut': async () => { await dateShortcut(); await dateTouch() },
		'schedule-dates': async () => {
			await scheduleDates(1440)
			await scheduleDates(390)
			if (!legacy) await allDayScheduleDates()
		},
	}[suite]()
	assert.deepEqual(external, [])
} finally {
	await browser.close()
}
