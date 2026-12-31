import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { expect as baseExpect } from '@playwright/test'
import {
	api,
	base,
	browser,
	chats,
	engine,
	english,
	evidence,
	login,
	sameOrigin,
	users,
} from './arona-flow-lab.mjs'

const expect = baseExpect.configure({ timeout: 12_000 })
const issues = []
const grants = `${api}/ai/connection-shares`
const settings = `${api}/ai/settings`
const location = '/user/settings/ai'
const mode = process.env.ARONA_PRIVATE_MODE
assert.ok(mode?.endsWith('/peer/mode'))
const btn = (loc, name) => loc.getByRole('button', { name, exact: true })
const response = (page, method, predicate) =>
	page.waitForResponse(
		(value) => value.request().method() === method && predicate(new URL(value.url()).pathname),
	)

async function actor(user, width, path, ready) {
	const context = await browser.newContext({
		baseURL: base,
		locale: 'en',
		viewport: { width, height: 760 },
		serviceWorkers: 'block',
		hasTouch: width < 600,
		isMobile: width < 600 && engine !== 'firefox',
	})
	await sameOrigin(context, issues)
	await context.routeWebSocket(
		(url) => url.host !== new URL(base).host,
		(socket) => {
			issues.push('external socket')
			void socket.close()
		},
	)
	const page = await context.newPage()
	page.setDefaultTimeout(12_000)
	page.on('pageerror', (err) => issues.push(err.name))
	let subscriptions = 0
	let changes = 0
	let catalogueUpdates = 0
	page.on('websocket', (socket) => {
		if (new URL(socket.url()).pathname !== `${api}/ws`) return
		socket.on('framesent', ({ payload }) => {
			if (typeof payload !== 'string') return
			const event = JSON.parse(payload)
			if (event.action === 'subscribe' && event.event === 'ai.connections.changed') subscriptions++
		})
		socket.on('framereceived', ({ payload }) => {
			if (typeof payload !== 'string') return
			const event = JSON.parse(payload)
			if (event.action === 'auth.success' && event.subscribed?.includes('ai.connections.changed'))
				subscriptions++
			if (event.data?.user_id !== user.uid) return
			if (event.event === 'ai.connections.changed') changes++
			if (event.event === 'ai.preferences.changed') catalogueUpdates++
		})
	})
	await english(page, user.uid)
	const headers = await login(context, user)
	await page.goto(path, { waitUntil: 'domcontentloaded' })
	const username = page.locator('input[autocomplete=username]')
	await username.or(page.locator(ready)).waitFor()
	if (await username.isVisible()) {
		await username.fill(user.username)
		await page.locator('#password').fill(user.password)
		await page.locator('button[type=submit]').click()
	}
	await expect(page.locator(ready)).toBeVisible()
	return {
		context,
		headers,
		page,
		subscriptions: () => subscriptions,
		changes: () => changes,
		catalogueUpdates: () => catalogueUpdates,
	}
}

try {
	const owner = await actor(users[0], 1366, location, '[data-arona-connection=arona-fixture]')
	const reader = await actor(users[1], 320, location, '[data-default-role=assistant]')
	await expect.poll(reader.subscriptions).toBeGreaterThan(0)
	const count = reader.changes()
	const sharing = owner.page.locator('[data-arona-connection=arona-fixture] [data-share]')
	await sharing.click()
	const dialog = owner.page.locator('dialog[open]')
	const search = dialog.getByRole('searchbox')
	const member = dialog.locator('.ar-recipient').filter({ hasText: '@' + users[1].username })
	async function grant() {
		await search.fill(users[1].username)
		await member.getByRole('checkbox').check()
		await expect(dialog.getByLabel('Duration')).toHaveValue('30')
		await expect(dialog.getByLabel('Allow automations')).not.toBeChecked()
		await dialog.locator('[data-review-share]').click()
		const pending = response(owner.page, 'POST', (path) => path === grants)
		await dialog.locator('[data-confirm-share]').click()
		assert.equal((await pending).status(), 201)
		await expect(member.locator('[data-revoke]')).toBeVisible()
	}
	const shared = reader.page.locator('.ar-shared')
	const role = reader.page.locator('[data-default-role=assistant]')
	await expect(shared).toHaveCount(0)
	await grant()
	await expect.poll(reader.changes).toBeGreaterThan(count)
	await expect(shared).toContainText('Interactive only')
	await expect(shared).toContainText('Isolated model')
	await expect(shared.locator('[data-share]')).toHaveCount(0)
	await expect(role).toHaveValue('')
	const available = await reader.context.request.get(settings, { headers: reader.headers })
	assert.equal(available.status(), 200)
	const settingsText = await available.text()
	assert.ok(!/api_key|base_url|arona-fixture|models\.example\.invalid/.test(settingsText))
	const from = (await available.json()).shared_connections[0].id
	assert.ok(from.startsWith('shared-'))
	await btn(shared, 'Use for · Arona chat').click()
	await expect(role).toHaveValue(from)
	const newChat = await reader.context.request.post(chats, {
		headers: reader.headers,
		data: { title: 'Authorization changes' },
	})
	assert.equal(newChat.status(), 201)
	const id = (await newChat.json()).id
	const chat = `${chats}/${id}`
	const record = async () => {
		const result = await reader.context.request.get(chat, { headers: reader.headers })
		assert.equal(result.status(), 200)
		return result.json()
	}
	const earlierSockets = reader.subscriptions()
	await reader.page.goto('/ai?chat=' + id)
	await expect.poll(reader.subscriptions).toBeGreaterThan(earlierSockets)
	const input = reader.page.locator('.ar-composer textarea')
	const send = btn(reader.page, 'Send')
	const chatDocument = await reader.page.evaluate(() => performance.timeOrigin)
	const submit = async () => {
		const promise = response(reader.page, 'POST', (path) => path === chat + '/messages')
		await send.click()
		const r = await promise
		assert.equal(r.status(), 201)
		return r.request().postDataJSON()
	}
	const last = async () => (await record()).turns.at(-1)
	const status = async () => (await last()).status
	await input.fill('Confirm the first shared reply.')
	assert.equal((await submit()).connection_id, from)
	await expect.poll(status).toBe('completed')
	const original = await last()
	assert.equal(original.result.reply, 'The first shared reply was saved.')

	await input.fill('Hold this shared reply for a transfer of access.')
	const sent = await submit()
	assert.equal(sent.connection_id, from)
	await expect(
		reader.page.getByText('The shared reply is still underway.', { exact: true }).last(),
	).toBeVisible()
	assert.equal(await status(), 'running')
	const draft = 'Keep this draft until I choose the new grant.'
	await input.fill(draft)
	const beforeRevoke = reader.changes()
	await member.locator('[data-revoke]').click()
	const revoke = response(owner.page, 'DELETE', (path) => path.startsWith(grants + '/'))
	await dialog.locator('[data-confirm-share]').click()
	assert.equal((await revoke).status(), 204)
	await expect.poll(reader.changes).toBeGreaterThan(beforeRevoke)
	await expect.poll(status).toBe('failed')
	assert.equal((await last()).result.error_code, 'CONNECTION_UNAVAILABLE')
	await writeFile(mode, 'finish')
	await expect(reader.page.getByText(/The model is unavailable or no longer shared/).first()).toBeVisible()
	await expect(input).toHaveValue(draft)
	await expect(send).toHaveCount(0)
	const stale = await reader.context.request.post(chat + '/messages', {
		headers: reader.headers,
		data: { ...sent, message: 'A revoked grant must never run.', request_id: randomUUID() },
	})
	assert.equal(stale.status(), 400)
	assert.equal((await record()).turns.length, 2)
	assert.equal((await record()).turns[0].id, original.id)
	await reader.page.screenshot({ path: join(evidence, 'shared-chat-revoked-320.png') })

	const beforeNew = reader.changes()
	await dialog.getByLabel('Show grants only').uncheck()
	await grant()
	await expect.poll(reader.changes).toBeGreaterThan(beforeNew)
	const config = btn(reader.page, 'Choose profile and model')
	await config.click()
	const picker = reader.page.locator('.ar-config[open] select').filter({
		has: reader.page.locator('option[value^="shared-"]'),
	})
	await expect(picker.locator('option[value^="shared-"]')).toHaveCount(1)
	const next = await picker.locator('option[value^="shared-"]').getAttribute('value')
	assert.ok(next && next !== from)
	await expect(picker).toHaveValue('')
	await picker.selectOption(next)
	await btn(reader.page.locator('.ar-config'), 'Done').click()
	await expect(input).toHaveValue(draft)
	assert.equal((await submit()).connection_id, next)
	await expect.poll(status).toBe('completed')
	assert.equal((await last()).result.reply, 'The draft reached the newly authorized model once.')
	const completed = (await record()).turns
	assert.equal(completed.length, 3)
	assert.ok(!completed[1].result.reply?.includes('The obsolete grant should never deliver this text.'))

	await dialog.getByText('Close', { exact: true }).click()
	await owner.page.locator('[data-arona-connection=arona-fixture] [data-edit]').click()
	const editor = owner.page.getByRole('dialog', { name: 'Edit connection', exact: true })
	await editor.locator('input[name=model]').fill('arona-lab-new')
	const save = response(owner.page, 'POST', (path) => path === settings)
	const accessChanges = reader.changes()
	const earlierUpdates = reader.catalogueUpdates()
	await editor.locator('[data-connection-save]').click()
	assert.equal((await save).status(), 200)
	await expect(editor).toHaveCount(0)
	await expect.poll(reader.catalogueUpdates).toBeGreaterThan(earlierUpdates)
	await config.click()
	const retained = picker.locator('option[value^="shared-"]')
	await expect(retained).toHaveCount(1)
	await expect(retained).toHaveAttribute('value', next)
	await expect(retained).toContainText('arona-lab-new')
	await expect(picker).toHaveValue(next)
	assert.equal(reader.changes(), accessChanges)
	await btn(reader.page.locator('.ar-config'), 'Done').click()
	assert.ok(await reader.page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1))
	assert.equal(await reader.page.evaluate(() => performance.timeOrigin), chatDocument)
	assert.deepEqual(issues, [])
	console.log(
		'PASS real shared chat, active revocation, retained draft, explicit fresh grant and live model update on the same grant',
		engine,
	)
} catch (error) {
	await Promise.all(
		browser.contexts().flatMap((context, i) =>
			context.pages().map((page) =>
				page
					.screenshot({
						path: join(evidence, `shared-chat-failure-${i}.png`),
					})
					.catch(() => {}),
			),
		),
	)
	throw error
} finally {
	await writeFile(mode, 'finish')
	await browser.close()
}
