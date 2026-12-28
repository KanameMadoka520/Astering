import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { chromium, expect as baseExpect } from '@playwright/test'

const { home, version, password, output, width, probe, layout = false } = JSON.parse(readFileSync(0, 'utf8'))
assert.match(home, /^https:\/\/127\.0\.0\.1:\d+$/)
const expect = baseExpect.configure({ timeout: 11000 })
const legacy = version === 'legacy'
const zh = width === 390 && !layout
const lang = zh ? 'zh-CN' : 'en'
const browser = await chromium.launch()

function install({ origin, legacy, token, mode }) {
	if (location.origin !== origin) return
	if (legacy) {
		window.API_URL = origin
		window.TESTING = true
		localStorage.setItem('API_URL', origin)
		localStorage.setItem('token', token)
	}
	if (mode === 'browser') return
	const calls = []
	const bridge = {
		postMessage(encoded) {
			const command = JSON.parse(encoded)
			calls.push({ action: command.action, keys: Object.keys(command).sort() })
			const success = !(command.action === 'clientInfo' && mode === 'unsupported')
			let result = {}
			if (command.action === 'clientInfo' && success) {
				result = {
					version_name: '2.7.1-aster.78',
					version_code: 78,
					capabilities: { clientSettings: true, deviceNotifications: true },
				}
			} else if (command.action === 'session') {
				const segment = command.token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/')
				const claims = JSON.parse(atob(segment))
				result = { user_id: claims.id, sid: claims.sid }
				if (mode === 'early')
					queueMicrotask(() =>
						bridge.onmessage?.({
							data: JSON.stringify({
								event: 'openNotification',
								user_id: claims.id,
								sid: claims.sid,
								server_origin: origin,
								target: { kind: 'notifications', id: '' },
							}),
						}),
					)
			}
			queueMicrotask(() =>
				bridge.onmessage?.({
					data: JSON.stringify({
						id: command.id,
						ok: success,
						result,
						...(!success && { error: 'unsupported' }),
					}),
				}),
			)
		},
	}
	window.AsteringNative = bridge
	window.nativeJourney = {
		calls,
		notify: (event) => bridge.onmessage?.({ data: JSON.stringify(event) }),
	}
}

async function actor(mode) {
	const context = await browser.newContext({
		locale: lang,
		ignoreHTTPSErrors: true,
		viewport: { width, height: layout ? { 320: 740, 390: 844, 844: 390 }[width] : zh ? 844 : 1000 },
		isMobile: zh || layout,
		hasTouch: zh || layout,
		reducedMotion: 'reduce',
		serviceWorkers: 'block',
	})
	await context.route('**/*', (route) => {
		const url = new URL(route.request().url())
		return url.origin === home || ['data:', 'blob:'].includes(url.protocol) ? route.continue() : route.abort()
	})
	const login = await context.request.post(home + '/api/v2/login', { data: { username: 'mapper', password } })
	assert.equal(login.status(), 200)
	const { token } = await login.json()
	const { id, sid } = JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString('utf8'))
	assert.ok(id && sid)
	const call = (path, data, method = data ? 'POST' : 'GET') =>
		context.request.fetch(home + '/api/v2' + path, {
			method,
			data,
			maxRedirects: 0,
			headers: {
				Authorization: 'Bearer ' + token,
				...(method === 'PATCH' && {
					'Content-Type': 'application/merge-patch+json',
				}),
			},
		})
	const preferences = await call('/user/settings/general', { language: lang }, 'PATCH')
	assert.ok([200, 204, 304].includes(preferences.status()))
	await context.addInitScript(install, { origin: home, legacy, token: legacy ? token : undefined, mode })
	const page = await context.newPage()
	page.setDefaultTimeout(11000)
	const errors = []
	const network = []
	page.on('pageerror', (error) => errors.push(error.name))
	page.on('requestfailed', (request) => {
		if (new URL(request.url()).origin === home) network.push(request.failure()?.errorText)
	})
	return { context, page, call, id, sid, errors, network }
}

async function accountMenu(page) {
	if (zh && new URL(page.url()).pathname === '/ai') {
		if (legacy) {
			await page.locator('[data-mobile-history-toggle]').click()
			await page.locator('[data-mobile-site-menu]').click()
		} else {
			await page.getByRole('button', { name: '打开导航', exact: true }).click()
			await expect(page.locator('#mobile-menu')).toBeVisible()
			await page.screenshot({ path: join(output, '00-site-menu.png'), animations: 'disabled' })
			await page.locator('#mobile-menu').getByRole('button', { name: '账户与显示', exact: true }).click()
			return
		}
	}
	await page.locator(legacy ? '[data-tour="account-menu"]' : '.identity').click()
}

const setting = (page) =>
	legacy
		? page.locator('[data-cy="nativeClientSettings"]')
		: page.getByRole('button', { name: zh ? '客户端设置' : 'App settings', exact: true })
const commands = (page, action) =>
	page.evaluate(
		(action) => window.nativeJourney?.calls.filter((call) => call.action === action) ?? [],
		action,
	)
const popup = (page) => page.getByRole('dialog', { name: zh ? '通知' : 'Notifications', exact: true })
const eventFor = (id, sid, kind, target = '') => ({
	event: 'openNotification',
	user_id: id,
	sid,
	server_origin: home,
	target: { kind, id: target },
})
const notify = (page, event) => page.evaluate((event) => window.nativeJourney.notify(event), event)
const settled = (page) =>
	page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))))

async function draftSettings({ page, call, network, id, sid }) {
	if (!legacy) {
		const connections = await call('/ai/settings', {
			connections: [
				{
					id: 'bridge-fixture',
					name: 'Bridge fixture',
					kind: 'chat',
					protocol: 'openai-chat',
					model: 'synthetic',
					base_url: 'https://127.0.0.1:1/v1',
					api_key: randomUUID(),
				},
			],
			assistant: 'bridge-fixture',
		})
		assert.ok(connections.ok(), 'save inert loopback model settings')
	}
	const sent = []
	page.on('request', (request) => {
		const path = new URL(request.url()).pathname
		if (request.method() === 'POST' && path.startsWith('/api/v2/ai/conversations')) sent.push(path)
	})
	const composer = page.locator('main textarea:visible').first()
	try {
		await page.goto(home + '/ai')
		await expect(composer).toBeEditable()
	} catch (error) {
		if (!network.includes('net::ERR_NETWORK_CHANGED')) throw error
		console.log(version, width, 'retry initial read after ERR_NETWORK_CHANGED')
		await page.goto(home + '/ai')
		await expect(composer).toBeEditable()
	}
	const draft = 'Unsent calibration notes'
	await composer.fill(draft)
	const element = await composer.elementHandle()
	const start = await page.evaluate(() => performance.timeOrigin)
	await accountMenu(page)
	await expect(setting(page)).toBeVisible()
	await page.screenshot({ path: join(output, '01-native-settings.png'), animations: 'disabled' })
	if (!legacy && zh) {
		await page.keyboard.press('Escape')
		await expect(page.getByRole('button', { name: '打开导航', exact: true })).toBeFocused()
		await accountMenu(page)
	}
	await setting(page).click()
	await expect
		.poll(() => commands(page, 'openClientSettings'))
		.toEqual([{ action: 'openClientSettings', keys: ['action', 'id'] }])
	if (legacy && zh) await page.locator('.menu-hide-button').click()
	else if (!legacy && (await page.locator('dialog[open]').count())) await page.keyboard.press('Escape')
	await expect(composer).toHaveValue(draft)
	assert.ok(await element.evaluate((node) => node.isConnected && node.value === 'Unsent calibration notes'))
	assert.equal(await page.evaluate(() => performance.timeOrigin), start)
	assert.equal((await commands(page, 'clientInfo')).length, 1)
	assert.deepEqual(sent, [])
	console.log(version, width, 'PASS app settings keep the document and unsent conversation draft')
	if (!legacy && zh) {
		await composer.focus()
		await notify(page, eventFor(id, sid, 'notifications'))
		await expect(popup(page)).toBeVisible()
		await expect(page).toHaveURL(home + '/ai')
		await page.screenshot({ path: join(output, '04-inbox-during-draft.png'), animations: 'disabled' })
		await page.keyboard.press('Escape')
		await expect(popup(page)).toHaveCount(0)
		await expect(composer).toHaveValue(draft)
		await expect(composer).toBeFocused()
		assert.ok(await element.evaluate((node) => node.isConnected))
		console.log(
			version,
			width,
			'PASS native inbox opens without a visible header and returns focus to the draft',
		)
	}
}

async function notifications() {
	const supported = await actor('supported')
	const { context, page, call, id, sid, errors } = supported
	if (!probe) await draftSettings(supported)
	const project = await call('/projects', { title: 'Bridge test project' })
	assert.ok(project.ok())
	const task = await call('/projects/' + (await project.json()).id + '/tasks', {
		title: 'Bridge notification task',
	})
	assert.ok(task.ok())
	const taskId = (await task.json()).id
	await page.goto(home + '/projects')
	await expect(page.getByText('Bridge test project', { exact: true }).first()).toBeVisible()
	const taskURL = '/tasks/' + taskId
	await page.waitForFunction(() => typeof window.AsteringNative?.onmessage === 'function')
	const event = eventFor(id, sid, 'task', String(taskId))
	const initial = await page.evaluate(() => performance.timeOrigin)
	const fetched = []
	page.on('request', (request) => {
		if (new URL(request.url()).pathname === '/api/v2' + taskURL) fetched.push(request.method())
	})
	for (const bad of [
		{ user_id: id + 1 },
		{ sid: randomUUID() },
		{ server_origin: 'https://other.invalid' },
	]) {
		await notify(page, { ...event, ...bad })
	}
	await settled(page)
	await expect(page).toHaveURL(home + '/projects')
	assert.equal(fetched.length, 0)
	const response = page.waitForResponse(
		(response) => new URL(response.url()).pathname === '/api/v2' + taskURL && response.ok(),
	)
	void response.catch(() => {})
	await notify(page, event)
	assert.equal((await (await response).json()).title, 'Bridge notification task')
	const taskTitle = page.getByText('Bridge notification task', { exact: true }).first()
	await expect(taskTitle).toBeVisible()
	const taskElement = await taskTitle.elementHandle()
	const taskAddress = page.url()
	assert.equal(await page.evaluate(() => performance.timeOrigin), initial)
	assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1))
	assert.deepEqual(errors, [])
	await page.screenshot({ path: join(output, '02-notification-task.png'), animations: 'disabled' })
	const inbox = eventFor(id, sid, 'notifications')
	await notify(page, inbox)
	await page.screenshot({ path: join(output, '03-notification-inbox.png'), animations: 'disabled' })
	await expect(popup(page)).toBeVisible()
	await page.screenshot({ path: join(output, '03-notification-inbox.png'), animations: 'disabled' })
	await notify(page, inbox)
	await expect(popup(page)).toHaveCount(1)
	await expect(page).toHaveURL(taskAddress)
	assert.ok(await taskElement.evaluate((node) => node.isConnected))
	await page.keyboard.press('Escape')
	await expect(popup(page)).toHaveCount(0)
	await expect(taskTitle).toBeVisible()
	assert.equal(await page.evaluate(() => performance.timeOrigin), initial)
	console.log(version, width, 'PASS native notification inbox preserves the mounted task and opens once')
	if (!legacy && !probe) {
		await page.keyboard.press('Escape')
		await expect(page.locator('dialog.detail[open]')).toHaveCount(0)
		await accountMenu(page)
		await page.getByRole('button', { name: zh ? '退出登录' : 'Sign out', exact: true }).click()
		await expect(page.locator('input[autocomplete=username]')).toBeVisible()
		await expect.poll(async () => (await commands(page, 'clearSession')).length).toBe(1)
		await notify(page, inbox)
		await settled(page)
		await expect(popup(page)).toHaveCount(0)
		await expect(taskTitle).toHaveCount(0)
		assert.equal(await page.evaluate(() => performance.timeOrigin), initial)
		console.log(
			version,
			width,
			'PASS signed-out browser cannot reopen the previous account notification inbox',
		)
	}
	await context.close()
	if (!legacy && zh && !probe) {
		const early = await actor('early')
		await early.page.goto(home + '/ai')
		await expect(popup(early.page)).toBeVisible()
		await expect(early.page).toHaveURL(home + '/ai')
		await early.page.keyboard.press('Escape')
		await expect(popup(early.page)).toHaveCount(0)
		await expect(early.page.getByRole('button', { name: '打开导航', exact: true })).toBeVisible()
		assert.deepEqual(early.errors, [])
		await early.context.close()
		console.log(version, width, 'PASS inbox tap arriving during native session handshake opens after mount')
	}
	for (const mode of ['browser', 'unsupported']) {
		const inactive = await actor(mode)
		await inactive.page.goto(home + '/projects')
		await accountMenu(inactive.page)
		if (mode === 'unsupported')
			await expect.poll(async () => (await commands(inactive.page, 'clientInfo')).length).toBe(1)
		await expect(setting(inactive.page)).toHaveCount(0)
		assert.equal((await commands(inactive.page, 'openClientSettings')).length, 0)
		assert.deepEqual(inactive.errors, [])
		await inactive.context.close()
	}
	console.log(
		version,
		width,
		'PASS rejects wrong account, SID and origin, opens one task, and hides unsupported settings',
	)
}

try {
	if (layout) {
		const { androidLayout } = await import('./android-layout.mjs')
		await androidLayout(await actor('supported'), { width, home, legacy, output })
	} else await notifications()
} finally {
	await browser.close()
}
