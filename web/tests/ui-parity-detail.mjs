import { base, api, account, browser, project, errors, engine, folder } from './ui-parity-context.mjs'
import { expect } from '@playwright/test'
import assert from 'node:assert/strict'
import { join } from 'node:path'

const root = '/projects/' + project
const button = (p, name) => p.getByRole('button', { name, exact: true })

async function request(actor, path, body, method = body ? 'POST' : 'GET', code) {
	const res = await actor.ctx.request.fetch(api + path, { headers: actor.headers, method, data: body })
	if (code) assert.equal(res.status(), code, method + ' ' + path)
	else assert.ok(res.ok(), method + ' ' + path + ' ' + res.status())
	return res.status() === 204 ? undefined : res.json()
}

async function verifyFailure(actor, otherWriter) {
	const { p } = actor
	const { views } = await request(actor, root)
	const list = views.find(({ view_kind }) => view_kind === 'list')
	const url = base + root + '/' + list.id
	const candidate = await request(actor, root + '/tasks', { title: 'Delete after a transient failure' })
	const changed = await request(actor, root + '/tasks', { title: 'Changed before retry' })
	const details = p.locator('dialog.detail')
	const confirmation = p.getByRole('dialog', { name: 'Delete this task?', exact: true })
	const entry = (task) => p.locator('[data-open="' + task.id + '"]').first()
	const remove = (task) => {
		const path = '/tasks/' + task.id
		return p.waitForResponse(
			(response) => response.url() === api + path && response.request().method() === 'DELETE',
		)
	}
	const load = []
	p.on('response', (response) => {
		const url = new URL(response.url())
		if (url.origin === base && url.pathname.startsWith('/api/v2' + root))
			load.push([url.pathname, response.status()])
	})
	p.on('requestfailed', (request) => {
		const url = new URL(request.url())
		if (url.origin === base && ['document', 'script', 'stylesheet'].includes(request.resourceType()))
			load.push([request.resourceType(), request.failure()?.errorText])
	})
	await p.goto(url)
	const path = '/tasks/' + candidate.id
	let writes = 0
	const rereads = []
	await p.route(api + path, (route) => {
		if (route.request().method() !== 'DELETE') return route.fallback()
		if (++writes > 1) return route.continue()
		return route.fulfill({ status: 503, json: { title: 'Temporary test failure', status: 503 } })
	})
	p.on('response', (response) => {
		if (response.url().split('?')[0] === api + path && response.request().method() === 'GET')
			rereads.push(response.status())
	})
	await entry(candidate)
		.click()
		.catch(async (error) => {
			console.log('First task entry diagnostics', load, new URL(p.url()).pathname, await p.title())
			await p.screenshot({ path: join(folder, 'first-task-entry-failure.png') }).catch(() => {})
			throw error
		})
	await button(details, 'Delete task').click()
	await expect(confirmation).toContainText(candidate.title)
	const initialReads = rereads.length
	let response = remove(candidate)
	await button(confirmation, 'Delete task').click()
	assert.equal((await response).status(), 503)
	const retry = button(confirmation, 'Retry delete')
	await expect(retry).toBeEnabled()
	assert.ok(rereads.slice(initialReads).includes(200))
	assert.equal((await request(actor, path)).title, candidate.title)
	assert.equal(writes, 1)
	await expect(p).toHaveURL(url + '?task=' + candidate.id)
	response = remove(candidate)
	await retry.click()
	assert.equal((await response).status(), 204)
	await expect(confirmation).toBeHidden()
	await expect(details).toBeHidden()
	await expect(entry(candidate)).toHaveCount(0)
	await expect(entry(changed)).toBeVisible()
	assert.equal(writes, 2)
	await request(actor, path, undefined, 'GET', 404)

	const other = '/tasks/' + changed.id
	let staleWrites = 0
	await p.route(api + other, async (route) => {
		if (route.request().method() !== 'DELETE') return route.fallback()
		staleWrites++
		await request(otherWriter, other, { title: 'New title while deletion was pending' }, 'PATCH')
		await route.fulfill({ status: 503, json: { title: 'Temporary test failure', status: 503 } })
	})
	await entry(changed).click()
	await button(details, 'Delete task').click()
	response = remove(changed)
	await button(confirmation, 'Delete task').click()
	assert.equal((await response).status(), 503)
	await expect(confirmation).toBeHidden()
	await expect(
		details.getByText('This changed. Check the latest version before editing.', { exact: true }),
	).toBeVisible()
	await expect(
		details.getByRole('heading', { name: 'New title while deletion was pending', exact: true }),
	).toBeVisible()
	assert.equal(staleWrites, 1)
	assert.equal((await request(actor, other)).title, 'New title while deletion was pending')
	console.log(
		'PASS',
		engine,
		'503 verified task identity and retried in same drawer, concurrent edit revoked retry',
	)
}

async function verifyUnknown(actor) {
	const { p } = actor
	const { views } = await request(actor, root)
	const list = views.find(({ view_kind }) => view_kind === 'list')
	const url = base + root + '/' + list.id
	const details = p.locator('dialog.detail')
	const confirmation = p.getByRole('dialog', { name: 'Delete this task?', exact: true })
	for (const [status, message] of [
		[404, 'The task could not be found. Check the project.'],
		[403, 'No access. Go back and check your permissions.'],
	]) {
		const task = await request(actor, root + '/tasks', { title: 'Unconfirmed task deletion ' + status })
		const path = '/tasks/' + task.id
		let writes = 0
		await p.route(
			(u) => u.origin + u.pathname === api + path,
			async (route) => {
				const method = route.request().method()
				if (method === 'DELETE') {
					writes++
					if (status === 404) {
						assert.equal((await route.fetch()).status(), 204)
						return route.abort()
					}
					return route.fulfill({ status: 503, json: { title: 'Temporary test failure', status: 503 } })
				}
				if (method === 'GET' && writes && status === 403)
					return route.fulfill({ status: 403, json: { title: 'Forbidden', status: 403 } })
				return route.continue()
			},
		)
		await p.goto(url + '?task=' + task.id)
		await button(details, 'Delete task').click()
		const checked = p.waitForResponse(
			(response) =>
				response.url().split('?')[0] === api + path &&
				response.request().method() === 'GET' &&
				response.status() === status,
		)
		await button(confirmation, 'Delete task').click()
		await checked
		await expect(confirmation).toBeHidden()
		await expect(p.getByText(message, { exact: true }).first()).toBeVisible()
		await expect(button(p, 'Retry delete')).toHaveCount(0)
		assert.equal(writes, 1)
		if (status === 404) await request(actor, path, undefined, 'GET', 404)
		else assert.equal((await request(actor, path)).title, task.title)
	}
	console.log('PASS', engine, 'lost successful receipt and forbidden verification differ, neither retries')
}

async function verifyDates(actor) {
	const { p } = actor
	const start = '2030-03-02T12:00:00Z'
	const due = '2030-03-12T12:00:00Z'
	await request(actor, '/user/settings/general', { timezone: 'UTC' }, 'PATCH')
	const task = await request(actor, root + '/tasks', {
		title: 'Plan the launch',
		start_date: start,
		due_date: due,
		end_date: '2030-03-20T12:00:00Z',
	})
	const path = '/tasks/' + task.id
	const properties = p.getByRole('dialog', { name: 'Edit task', exact: true })
	const edit = button(p.locator('dialog.detail'), 'Edit task')
	const end = properties.getByLabel('End', { exact: true })
	const writes = []
	await p.route(api + path, (route) => {
		if (route.request().method() === 'PATCH') writes.push(route.request().postDataJSON())
		return route.continue()
	})
	await p.goto(base + path)
	await edit.click()
	await expect(end).toHaveValue(/^2030-03-20T12:00/)
	await end.fill('')
	await button(properties, 'Save').click()
	await expect(properties).toBeHidden()
	await p.reload()
	await edit.click()
	await expect(end).toHaveValue('')
	await expect(properties.getByLabel('Start', { exact: true })).toHaveValue(/^2030-03-02T12:00/)
	await expect(properties.getByLabel('Due', { exact: true })).toHaveValue(/^2030-03-12T12:00/)
	await properties.getByRole('combobox', { name: 'Priority', exact: true }).selectOption('4')
	await button(properties, 'Save').click()
	await expect(properties).toBeHidden()
	assert.deepEqual(
		writes.map((body) => body.filter(({ op }) => op !== 'test').map(({ path }) => path)),
		[['/end_date'], ['/priority']],
	)
	const stored = await request(actor, path)
	assert.equal(stored.priority, 4)
	assert.ok(!stored.end_date || stored.end_date.startsWith('0001-01-01'))
	assert.equal(Date.parse(stored.start_date), Date.parse(start))
	assert.equal(Date.parse(stored.due_date), Date.parse(due))
	const timeline = await request(actor, '/projects/timeline?year=2030&timezone=UTC&project=' + project)
	const { start_date, end_date, scheduled_days } = timeline.items.find((row) => row.id === project)
	assert.deepEqual([start_date, end_date, scheduled_days], ['2030-03-02', '2030-03-12', 11])
	await p.goto(base + '/projects/history?year=2030&project=' + project)
	const lane = p.locator('.history article').filter({ has: p.getByRole('link', { name: 'North ridge' }) })
	await expect(lane).toContainText('Elapsed / scheduled 0/11 days')
	console.log('PASS', engine, 'end date remains unset after reload and priority edit, timeline uses due day')
}

async function observeTask(actor, path) {
	const { p } = actor
	let reads = 0
	const upgrades = []
	if (engine === 'chromium') {
		const devtools = await actor.ctx.newCDPSession(p)
		await devtools.send('Network.enable')
		devtools.on('Network.webSocketHandshakeResponseReceived', ({ response }) =>
			upgrades.push(response.status),
		)
	}
	await p.addInitScript(() => {
		const wire = { sockets: 0, opened: 0, errors: 0, subscribed: false, notices: [] }
		window.detailParityWire = wire
		const BrowserSocket = window.WebSocket
		window.WebSocket = class extends BrowserSocket {
			constructor(...args) {
				super(...args)
				if (new URL(this.url).pathname !== '/api/v2/ws') return
				wire.sockets++
				this.addEventListener('open', () => wire.opened++)
				this.addEventListener('error', () => wire.errors++)
				this.addEventListener('message', ({ data }) => {
					const event = JSON.parse(data)
					if (event.action === 'auth.success' && event.subscribed?.includes('notification.created'))
						wire.subscribed = true
					if (event.event === 'notification.created' && event.data?.name === 'task.comment')
						wire.notices.push(event.data.notification?.task?.id)
				})
			}
			send(payload) {
				if (new URL(this.url).pathname === '/api/v2/ws' && typeof payload === 'string') {
					const event = JSON.parse(payload)
					if (event.action === 'subscribe' && event.event === 'notification.created') wire.subscribed = true
				}
				return super.send(payload)
			}
		}
	})
	p.on('request', (req) => {
		if (req.method() === 'GET' && req.url().split('?')[0] === api + path) reads++
	})
	await p.goto(base + path)
	await p.bringToFront()
	await expect(p.locator('dialog.detail')).toBeVisible()
	const wire = () => p.evaluate(() => window.detailParityWire)
	await expect
		.poll(async () => (await wire()).subscribed, { timeout: 10000 })
		.toBe(true)
		.catch(async (error) => {
			console.log(
				'Realtime diagnostics',
				upgrades,
				await wire(),
				await p.evaluate(() => document.visibilityState),
			)
			throw error
		})
	return {
		notices: async (id) => (await wire()).notices.filter((task) => task === id).length,
		reads: () => reads,
	}
}

async function verifyLive(writer) {
	const due = '2030-06-15T12:00:00Z'
	const advanced = '2031-02-20T12:00:00Z'
	const { id } = await request(writer, root + '/tasks', {
		title: 'Venue booking',
		description: '<p>Stored notes</p>',
		due_date: due,
	})
	const other = await request(writer, root + '/tasks', { title: 'Unrelated open task' })
	const path = '/tasks/' + id
	const editor = await account(1366, 'reader', 910, { nativeSocket: true })
	await editor.p.clock.install()
	const open = await observeTask(editor, path)
	const { p } = editor
	const details = p.locator('dialog.detail')
	await expect(details.locator('time[datetime^="2030-06-15"]')).toBeVisible()
	const region = details.getByRole('region', { name: 'Description', exact: true })
	await button(region, 'Edit description').click()
	const draft = region.getByRole('textbox', { name: 'Task description', exact: true })
	await expect(draft).toContainText('Stored notes')
	const changes = []
	await p.route(api + path, (route) => {
		if (route.request().method() === 'PATCH') changes.push(route.request().postDataJSON())
		return route.continue()
	})
	await p.clock.pauseAt(new Date((await p.evaluate(() => Date.now())) + 160))
	await draft.fill('Draft written while the date moves')
	const initialRead = open.reads()
	await request(writer, path, { due_date: advanced }, 'PATCH')
	for (const sentence of ['First date notice', 'Second date notice', 'Third date notice'])
		await request(writer, path + '/comments', {
			comment: `<p>${sentence} <mention-user data-id="reader">@reader</mention-user></p>`,
		})
	await expect.poll(() => open.notices(id)).toBe(3)
	await p.clock.runFor(1700)
	await expect(details.locator('time[datetime^="2031-02-20"]')).toBeVisible()
	await expect(details.getByText('Third date notice', { exact: false })).toBeVisible()
	await expect(draft).toHaveText('Draft written while the date moves')
	assert.equal(open.reads(), initialRead + 1)
	assert.deepEqual(changes, [])
	await p.clock.resume()
	await button(region, 'Save description').click()
	await expect(button(region, 'Done')).toBeVisible()
	const stored = await request(editor, path)
	assert.match(stored.description, /Draft written while the date moves/)
	assert.equal(Date.parse(stored.due_date), Date.parse(advanced))
	assert.deepEqual(
		changes.map((body) => body.filter(({ op }) => op !== 'test').map(({ path }) => path)),
		[['/description']],
	)
	await button(region, 'Done').click()
	const accountPage = await editor.ctx.newPage()
	await accountPage.goto(base + '/')
	const identity = button(accountPage, 'Account and display')
	await expect(identity).toBeVisible()
	await identity.evaluate((node) => node.click())
	const logout = button(accountPage, 'Sign out')
	await expect(logout).toBeVisible()
	await p.bringToFront()
	assert.equal(await p.evaluate(() => document.hidden), false)
	await p.clock.pauseAt(new Date((await p.evaluate(() => Date.now())) + 160))
	const beforeLogout = open.reads()
	await request(writer, path + '/comments', {
		comment: '<p>Queued before logout <mention-user data-id="reader">@reader</mention-user></p>',
	})
	await expect.poll(() => open.notices(id)).toBe(4)
	await logout.evaluate((node) => node.click())
	await expect(accountPage.locator('#password')).toBeVisible()
	await p.clock.runFor(2500)
	await expect(p.locator('#password')).toBeVisible()
	assert.equal(open.reads(), beforeLogout)
	console.log('PASS', engine, 'shared sign out aborted queued revalidation in the original tab')
	await editor.ctx.close()
	const otherDevice = await account(1366, 'reader', 910, { nativeSocket: true })
	const unrelated = await observeTask(otherDevice, '/tasks/' + other.id)
	const otherReads = unrelated.reads()
	const inbox = otherDevice.p.waitForResponse((response) => {
		const url = new URL(response.url())
		return url.origin === base && url.pathname === '/api/v2/notifications' && response.status() === 200
	})
	await request(writer, path + '/comments', {
		comment: '<p>Unrelated notice <mention-user data-id="reader">@reader</mention-user></p>',
	})
	await expect.poll(() => unrelated.notices(id)).toBe(1)
	await inbox
	assert.equal(unrelated.reads(), otherReads)
	await otherDevice.ctx.close()
	console.log(
		'PASS',
		engine,
		'three real socket events coalesced, unrelated open task unchanged, draft saved',
	)
}

try {
	const writer = await account(1366, 'mapper', 910)
	const editor = await account(1366, 'reader', 910)
	await request(writer, root + '/users', { username: 'reader', permission: 1 })
	await verifyFailure(writer, editor)
	await verifyUnknown(writer)
	await verifyDates(writer)
	await verifyLive(writer)
	assert.deepEqual(errors, [])
} finally {
	await browser.close()
}
