// Run via tools/rewrite/user_preferences.py, on a fresh instance with real sockets.
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { expect as baseExpect } from '@playwright/test'
import { api, base, browser, engine, evidence, login, sameOrigin, users } from './arona-flow-lab.mjs'

const expect = baseExpect.configure({ timeout: 12_000 })
const issues = []
const general = '/user/settings/general'
const panel = (p) => p.locator('.account-cloud')
const theme = (p) => p.locator('.account-general select:has(option[value=starlight])')
const displayName = (p) => p.locator('.account-general input[autocomplete=name]')
const save = (p) => p.locator('.account-general .commit .solid')
const undo = (p) => p.locator('.account-general .commit button').first()
const mode = (p, value) => expect(p.locator('html')).toHaveAttribute('data-tone', value)
const layout = (p, value) => p.getByRole('button', { name: value + ' view', exact: true })
const cloud = (config) => config.frontend_settings?.astering_cloud_v1 ?? {}

async function apiFor(person) {
	const c = await browser.newContext({ baseURL: base })
	const headers = await login(c, person)
	return async (method = 'GET', path = general, data, seed = false) => {
		const response = await c.request.fetch(api + path, {
			headers: {
				...headers,
				...(method === 'PATCH' && { 'Content-Type': 'application/merge-patch+json' }),
				...(seed && { 'X-Astering-Preferences-Seed': '1' }),
			},
			method,
			data,
		})
		assert.ok([200, 201, 204, 304].includes(response.status()), 'Unexpected HTTP ' + response.status())
		return [204, 304].includes(response.status()) ? null : response.json()
	}
}

async function device(width) {
	const context = await browser.newContext({
		baseURL: base,
		locale: 'en',
		viewport: { width, height: 850 },
		hasTouch: width < 600,
		isMobile: width < 600 && engine !== 'firefox',
		serviceWorkers: 'block',
	})
	await sameOrigin(context, issues)
	if (width === 1366)
		await context.addInitScript((id) => {
			localStorage.setItem('astering.ui.person.' + id + '.theme.auto', 'light')
		}, users[0].uid)
	const page = await context.newPage()
	page.setDefaultTimeout(12_000)
	let subscribed = false
	page.on('pageerror', (e) =>
		issues.push([new URL(page.url()).pathname, e.name, e.message, e.stack?.slice(0, 320)]),
	)
	page.on('websocket', (socket) => {
		if (new URL(socket.url()).host !== new URL(base).host) issues.push('external socket')
		socket.on('framereceived', ({ payload }) => {
			if (typeof payload !== 'string' || !payload.startsWith('{')) return
			const msg = JSON.parse(payload)
			if (msg.action === 'auth.success' && msg.subscribed?.includes('user.preferences.changed'))
				subscribed = true
			if (msg.event === 'user.preferences.changed') assert.deepEqual(msg.data, { user_id: users[0].uid })
		})
	})
	await page.goto(general, { waitUntil: 'domcontentloaded' })
	await page.locator('input[autocomplete=username]').fill(users[0].username)
	await page.locator('#password').fill(users[0].password)
	await page.locator('button[type=submit]').click()
	await expect(panel(page)).toBeVisible()
	await expect.poll(() => subscribed).toBe(true)
	await panel(page).locator('summary').click()
	await expect(panel(page).locator('p').first()).toBeVisible()
	assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1))
	await page.screenshot({ path: join(evidence, 'settings-' + width + '.png') })
	return page
}

async function openVoice(page) {
	await page.goto('/user/settings/ai')
	await page.locator('[data-tab=transcription]').click()
	await page.locator('[data-voice-settings]').click()
	await expect(page.locator('[data-review-first]')).toBeVisible()
}

try {
	const account = await apiFor(users[0])
	const other = await apiFor(users[1])
	const before = await other()
	const project = await account('POST', '/projects', { title: 'Cloud preference test' })
	const views = project.views || (await account('GET', '/projects/' + project.id + '/views'))
	const board = views.find((v) => v.view_kind === 'kanban')
	assert.ok(board)
	const desktop = await device(1366)
	await expect.poll(async () => (await account()).frontend_settings?.color_schema).toBe('light')
	await expect(theme(desktop)).toHaveValue('light')
	const mobile = await device(390)
	await expect(theme(mobile)).toHaveValue('light')
	const start = await mobile.evaluate(() => performance.timeOrigin)
	await displayName(mobile).fill('Mobile name under edit')
	await theme(desktop).selectOption('dark')
	await save(desktop).click()
	await mode(mobile, 'dark')
	await expect(theme(mobile)).toHaveValue('dark')
	await account('PATCH', general, { language: 'zh-CN', frontend_settings: { color_schema: 'light' } }, true)
	assert.equal((await account()).frontend_settings.color_schema, 'dark')
	assert.equal((await account()).language, 'en')
	await expect(displayName(mobile)).toHaveValue('Mobile name under edit')
	assert.equal(await mobile.evaluate(() => performance.timeOrigin), start)
	await save(mobile).click()
	await expect(displayName(desktop)).toHaveValue('Mobile name under edit')
	await displayName(mobile).fill('Uncommitted change')
	await displayName(desktop).fill('Committed change')
	await save(desktop).click()
	await expect(mobile.locator('.commit .issue')).toContainText('Another device')
	await expect(displayName(mobile)).toHaveValue('Uncommitted change')
	await undo(mobile).click()
	await expect(displayName(mobile)).toHaveValue('Committed change')
	await panel(mobile).locator('button').click()
	await expect(panel(mobile).locator('[role=status]')).toContainText('Last checked')
	console.log('PASS profile, appearance, concurrent drafts and manual refresh without navigation')
	await Promise.all([desktop.goto('/drive'), mobile.goto('/drive')])
	await layout(desktop, 'List').click()
	await expect(layout(mobile, 'List')).toHaveAttribute('aria-pressed', 'true')
	await account(
		'PATCH',
		general,
		{ frontend_settings: { astering_cloud_v1: { 'drive.layout': 'grid', 'test.missing': 'ok' } } },
		true,
	)
	assert.equal(cloud(await account())['drive.layout'], 'list')
	assert.equal(cloud(await account())['test.missing'], 'ok')
	await mobile.context().setOffline(true)
	await layout(mobile, 'Grid').click()
	await expect(mobile.locator('.sync-retry')).toBeVisible()
	await mobile.context().setOffline(false)
	await expect(layout(desktop, 'Grid')).toHaveAttribute('aria-pressed', 'true')
	await expect(mobile.locator('.sync-retry')).toHaveCount(0)
	console.log('PASS drive layout, first-use seed and offline edits on reconnect')
	const url = '/projects/' + project.id + '/' + board.id
	const compact = (p) => p.getByRole('checkbox', { name: 'Compact layout' })
	for (const page of [desktop, mobile]) {
		await page.goto(url)
		await page.getByRole('button', { name: 'Display settings', exact: true }).click()
		await expect(compact(page)).toBeVisible()
	}
	await compact(mobile).check()
	await expect(compact(desktop)).toBeChecked()
	console.log('PASS board density synchronized between independent browser stores')
	await openVoice(desktop)
	await openVoice(mobile)
	await desktop.locator('[data-review-first]').check()
	await expect(mobile.locator('[data-review-first]')).toBeChecked()
	assert.equal(cloud(await account())['voice.command'].review, true)
	assert.equal(cloud(await account())['voice.command'].auto, undefined)
	console.log('PASS voice preference synchronized with microphone consent isolated')
	const small = await device(320)
	await mode(small, 'dark')
	await small.goto('/drive')
	await expect(layout(small, 'Grid')).toHaveAttribute('aria-pressed', 'true')
	assert.deepEqual(await other(), before)
	assert.deepEqual(issues, [])
	console.log('PASS sign-in on a fresh 320px browser and isolation of a different account')
} catch (error) {
	for (const [index, page] of browser
		.contexts()
		.flatMap((c) => c.pages())
		.entries()) {
		await page.screenshot({ path: join(evidence, 'failure-' + index + '.png') }).catch(() => {})
	}
	throw error
} finally {
	await browser.close()
}
