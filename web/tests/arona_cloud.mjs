// Launched by tools/rewrite/arona_cloud.py on disposable accounts and a private TLS model.
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { expect as baseExpect } from '@playwright/test'
import { api, base, browser, chats, engine, evidence, login, sameOrigin, users } from './arona-flow-lab.mjs'

const expect = baseExpect.configure({ timeout: 15_000 })
const issues = []
const required = ['user.preferences.changed', 'ai.preferences.changed']
const settings = api + '/ai/settings'
const preferences = api + '/ai/preferences'
const general = api + '/user/settings/general'
const key = 'custom-cloud-gpt'
const original = 'GPT review'
const updated = 'GPT team review'
const composer = (page) => page.locator('.ar-composer textarea')
const profile = (page) => page.locator('.ar-profile')
const name = (editor) => editor.locator('[data-profile-name]')
const details = (editor) => editor.locator('[data-display-field=expandToolDetails]')

async function client(user) {
	const context = await browser.newContext({ baseURL: base })
	const headers = await login(context, user)
	return async (path, data) => {
		const response = await context.request.fetch(path, {
			headers,
			method: data ? 'POST' : 'GET',
			data,
		})
		assert.ok([200, 201].includes(response.status()), 'Unexpected fixture HTTP ' + response.status())
		return response.json()
	}
}

async function setup() {
	const owner = await client(users[0])
	const reader = await client(users[1])
	for (const call of [owner, reader]) {
		const initial = await call(preferences)
		assert.equal(initial.default_profile, 'full')
		assert.equal(initial.profiles?.length ?? 0, 0)
	}
	const { connection_id, version } = (await owner(settings)).share_controls[0]
	const grant = await owner(api + '/ai/connection-shares', {
		connection_id,
		version,
		recipients: [{ id: users[1].uid, username: users[1].username }],
		days: 1,
		allow_automations: false,
	})
	assert.equal(grant.added, 1)
	const available = await reader(settings)
	assert.ok(!available.assistant)
	const [shared] = available.shared_connections
	assert.ok(shared.id.startsWith('shared-') && !shared.allow_automations)
	assert.ok(!('api_key' in shared) && !('base_url' in shared))
	await reader(settings + '/shared-choice', {
		role: 'assistant',
		expected_id: '',
		connection_id: shared.id,
	})
	await builtins(reader, shared.id)
	assert.equal((await owner(preferences)).default_profile, 'full')
	for (const [call, connection] of [
		[owner, connection_id],
		[reader, shared.id],
	]) {
		await call(preferences, {
			revision: (await call(preferences)).revision,
			default_profile: key,
			profiles: [
				{
					id: key,
					name: original,
					options: {
						mode: 'write',
						approval: 'unattended',
						allow_delete: true,
						connection_id: connection,
						search_mode: 'auto',
						enable_subagents: true,
						max_operations: 100,
						max_rounds: 40,
						timeout_seconds: 600,
						tool_modules: { project_tasks: 'write', compass: 'write', notes: 'write', wellness: 'off' },
					},
				},
			],
		})
	}
	return { reader, owner, shared: shared.id }
}

async function device(width, custom = true) {
	const mobile = width < 600
	const context = await browser.newContext({
		baseURL: base,
		locale: 'en',
		viewport: { width, height: 860 },
		hasTouch: mobile,
		isMobile: mobile && engine !== 'firefox',
		serviceWorkers: 'block',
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
	page.setDefaultTimeout(15_000)
	const counts = new Map()
	let ready = 0
	page.on('pageerror', (e) => issues.push(e.name))
	page.on('websocket', (socket) => {
		if (new URL(socket.url()).pathname !== api + '/ws') return
		socket.on('framereceived', ({ payload }) => {
			if (typeof payload !== 'string' || !payload.startsWith('{')) return
			const msg = JSON.parse(payload)
			if (msg.action === 'auth.success' && required.every((k) => msg.subscribed?.includes(k))) ready++
			if (required.includes(msg.event)) counts.set(msg.event, (counts.get(msg.event) || 0) + 1)
		})
	})
	await page.goto('/ai', { waitUntil: 'domcontentloaded' })
	await page.locator('input[autocomplete=username]').fill(users[1].username)
	await page.locator('#password').fill(users[1].password)
	await page.locator('button[type=submit]').click()
	if (custom) await expect(profile(page)).toContainText(original)
	await expect(profile(page)).toContainText('Isolated model')
	await expect.poll(() => ready).toBeGreaterThan(0)
	return { page, subscriptions: () => ready, count: (event) => counts.get(event) || 0 }
}

async function scenarios(page, connection) {
	await profile(page).click()
	const config = page.locator('.ar-config[open]')
	await expect(
		config.locator('select').filter({ has: page.locator('option[value^="shared-"]') }),
	).toHaveValue(connection)
	await config.locator('[data-scenarios]').click()
	const editor = page.locator('.ar-scenarios[open]')
	await expect(editor.locator('[data-scenario]')).toHaveValue(key)
	await expect(editor.locator('[data-profile-model]')).toHaveValue(connection)
	await editor.locator('[data-display] summary').click()
	return editor
}

async function send(page, reader, shared, prompt, number, preset = key) {
	await composer(page).fill(prompt)
	const pending = page.waitForResponse(
		(response) =>
			response.request().method() === 'POST' &&
			response.url().startsWith(base + chats + '/') &&
			response.url().endsWith('/messages'),
	)
	await page.locator('.ar-send').click()
	const result = await pending
	assert.equal(result.status(), 201)
	const body = result.request().postDataJSON()
	assert.equal(body.connection_id, shared)
	const chat = preset === 'chat'
	const scope = chat ? 'off' : 'write'
	assert.equal(body.mode, chat ? 'read' : 'write')
	assert.equal(body.approval, chat ? 'review' : 'unattended')
	assert.equal(body.search_mode, chat ? 'off' : 'auto')
	assert.deepEqual(body.tool_modules, {
		project_tasks: scope,
		compass: scope,
		notes: scope,
		wellness: preset === 'full' ? 'write' : 'off',
	})
	assert.equal(body.allow_delete, !chat)
	assert.equal(body.enable_subagents, !chat)
	assert.ok(!body.mcp_server_ids?.length)
	if (!chat) {
		assert.equal(body.max_operations, 100)
		assert.equal(body.max_rounds, 40)
		assert.equal(body.timeout_seconds, 600)
	}
	const path = new URL(result.url()).pathname.slice(0, -'/messages'.length)
	await expect.poll(async () => (await reader(path)).turns?.[number - 1]?.status).toBe('completed')
	await expect(profile(page)).toBeVisible()
	if (preset === key) await expect(profile(page)).toContainText(original)
	return path.split('/').at(-1)
}

async function checkPreset(page, id) {
	await profile(page).click()
	const config = page.locator('.ar-config[open]')
	const picker = config.locator('select').filter({ has: page.locator('option[value=full]') })
	await expect(picker).toHaveValue(id)
	for (const value of ['chat', 'ask', 'plan', 'assist', 'batch'])
		await expect(picker.locator('option[value="' + value + '"]')).toHaveCount(1)
	await page.keyboard.press('Escape')
	await expect(config).toHaveCount(0)
}

async function builtins(reader, shared) {
	const desktop = (await device(1366, false)).page
	const phone = await device(390, false)
	const mobile = phone.page
	await checkPreset(desktop, 'full')
	await checkPreset(mobile, 'full')
	const id = await send(desktop, reader, shared, 'Confirm the first shared reply.', 1, 'full')
	await profile(desktop).click()
	await desktop.locator('.ar-config[open] [data-scenarios]').click()
	const editor = desktop.locator('.ar-scenarios[open]')
	const selector = editor.locator('[data-scenario]')
	await expect(selector).toHaveValue('full')
	async function makeDefault(value) {
		const previous = phone.count(required[1])
		await selector.selectOption(value)
		const pending = desktop.waitForResponse(
			(response) => response.url() === base + preferences && response.request().method() === 'POST',
		)
		await editor.locator('[data-default]').click()
		assert.equal((await pending).status(), 200)
		await expect(selector.locator('option:checked')).toContainText('★')
		await expect.poll(() => phone.count(required[1])).toBeGreaterThan(previous)
		assert.equal((await reader(preferences)).default_profile, value)
	}
	await makeDefault('chat')
	await checkPreset(mobile, 'chat')
	const previous = phone.subscriptions()
	await mobile.goto('/ai?chat=' + id)
	await expect.poll(phone.subscriptions).toBeGreaterThan(previous)
	await checkPreset(mobile, 'chat')
	assert.equal(
		await send(mobile, reader, shared, 'Keep this draft until I choose the new grant.', 2, 'chat'),
		id,
	)
	await makeDefault('full')
	await mobile.reload()
	await checkPreset(mobile, 'full')
	await profile(mobile).click()
	const config = mobile.locator('.ar-config[open]')
	const picker = config.locator('select').filter({ has: mobile.locator('option[value=full]') })
	await picker.selectOption('chat')
	await expect(config.locator('[data-delegate]')).toHaveCount(0)
	await mobile.keyboard.press('Escape')
	await mobile.reload()
	await checkPreset(mobile, 'chat')
	await profile(mobile).click()
	await config.locator('[data-follow-account]').click()
	await expect(picker).toHaveValue('full')
	await expect(config.locator('[data-delegate]')).toBeChecked()
	await mobile.keyboard.press('Escape')
	await mobile.reload()
	await checkPreset(mobile, 'full')
	assert.equal((await reader(chats + '/' + id)).turns.length, 2)
	await mobile.context().close()
	await desktop.context().close()
	console.log('PASS empty preferences use full, chat-only applies to history, switching back restores full')
}

try {
	const { reader, owner, shared } = await setup()
	const desktop = (await device(1366)).page
	const phone = await device(390)
	const mobile = phone.page
	const history = await send(desktop, reader, shared, 'Confirm the first shared reply.', 1)
	assert.equal(
		await send(desktop, reader, shared, 'Keep this draft until I choose the new grant.', 2),
		history,
	)
	console.log('PASS new chat and follow-up used the recipient grant and saved write scope')

	const documentStart = await mobile.evaluate(() => performance.timeOrigin)
	const unsent = 'Unsaved mobile question'
	const draft = 'Unsaved mobile scenario'
	await composer(mobile).fill(unsent)
	const onPhone = await scenarios(mobile, shared)
	await name(onPhone).fill(draft)
	await expect(details(onPhone)).not.toBeChecked()
	const onDesktop = await scenarios(desktop, shared)
	const before = required.map(phone.count)
	await details(onDesktop).check()
	await expect.poll(() => phone.count(required[0])).toBeGreaterThan(before[0])
	await expect(details(onPhone)).toBeChecked()
	await name(onDesktop).fill(updated)
	await onDesktop.locator('[data-update]').click()
	await expect.poll(() => phone.count(required[1])).toBeGreaterThan(before[1])
	await expect(onPhone.locator('footer [role=alert]')).toContainText(/another device|另一台设备/)
	await expect(name(onPhone)).toHaveValue(draft)
	await expect(onPhone.locator('[data-update]')).toBeDisabled()
	await expect(composer(mobile)).toHaveValue(unsent)
	assert.equal(await mobile.evaluate(() => performance.timeOrigin), documentStart)
	await mobile.screenshot({ path: join(evidence, 'mobile-draft.png') })
	assert.equal((await reader(preferences)).profiles[0].name, updated)
	assert.equal((await owner(preferences)).profiles[0].name, original)
	const value = (await reader(general)).frontend_settings.astering_cloud_v1['arona.display']
	assert.equal(value.expandToolDetails, true)
	assert.ok(!(await owner(general)).frontend_settings?.astering_cloud_v1?.['arona.display'])
	console.log('PASS live display sync, template conflict, protected mobile drafts and account isolation')

	mobile.once('dialog', (dialog) => dialog.accept())
	await mobile.keyboard.press('Escape')
	await expect(onPhone).toHaveCount(0)
	await mobile.keyboard.press('Escape')
	await expect(composer(mobile)).toHaveValue(unsent)
	await composer(mobile).fill('')
	await mobile.goto('/ai?chat=' + history)
	await expect(profile(mobile)).toContainText(updated)
	await expect(mobile.locator('[data-profile-restricted]')).toHaveCount(0)
	await checkPreset(mobile, key)
	const fresh = await reader(chats, { title: 'After cloud changes' })
	await mobile.goto('/ai?chat=' + fresh.id)
	await expect(profile(mobile)).toContainText(updated)
	await expect(details(await scenarios(mobile, shared))).toBeChecked()
	console.log('PASS both history and fresh mobile chats follow the updated custom default')

	const previous = phone.subscriptions()
	await mobile.goto('/user/settings/ai')
	await expect.poll(phone.subscriptions).toBeGreaterThan(previous)
	await desktop.goto('/user/settings/ai')
	const role = (page) => page.locator('[data-default-role=assistant]')
	await expect(role(desktop)).toHaveValue(shared)
	await expect(role(mobile)).toHaveValue(shared)
	await mobile.locator('[data-connection-add]').click()
	const connectionDraft = mobile.locator('dialog[open] input[name=name]')
	await connectionDraft.fill('Mobile connection draft')
	const count = phone.count(required[1])
	await role(desktop).selectOption('')
	await expect(role(desktop)).toHaveValue('')
	await expect.poll(() => phone.count(required[1])).toBeGreaterThan(count)
	await expect(connectionDraft).toHaveValue('Mobile connection draft')
	await mobile.locator('[data-keep-connection]').click()
	await mobile.locator('[data-confirm-keep]').click()
	await expect(role(mobile)).toHaveValue('')
	await role(desktop).selectOption(shared)
	await expect(role(mobile)).toHaveValue(shared)
	await expect(mobile.locator('[data-connection-draft]')).toContainText('Mobile connection draft')
	assert.equal((await reader(settings)).assistant, shared)
	assert.deepEqual(issues, [])
	console.log('PASS model reassignment synchronized without discarding the connection draft')
} catch (error) {
	for (const [index, page] of browser
		.contexts()
		.flatMap((ctx) => ctx.pages())
		.entries())
		await page.screenshot({ path: join(evidence, 'failure-' + index + '.png') }).catch(() => {})
	throw error
} finally {
	await browser.close()
}
