/** Real .81 and Rust endpoints, each run with a fresh disposable database. */
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { chromium, firefox, webkit, expect as baseExpect } from '@playwright/test'
const {
	LAB_ORIGIN: base,
	LAB_DATABASE: db,
	APP_EVIDENCE: folder,
	APP_VERSION: variant,
	SYNTHETIC_LAB_LOGIN: password,
	ENGINE: engine,
} = process.env
assert.ok(!process.env.DATABASE_URL && password && folder)
assert.match(db, /^rehearsal_[0-9a-f]{12}_b$/)
assert.match(base, /^http:\/\/127\.0\.0\.1:\d+$/)
assert.ok(['legacy', 'candidate'].includes(variant))
const legacy = variant === 'legacy'
const width = { chromium: 1366, firefox: 320, webkit: 390 }[engine]
const expect = baseExpect.configure({ timeout: 12500 })
const browser = await { chromium, firefox, webkit }[engine].launch({
	executablePath: process.env.BROWSER_PATH,
})
const context = await browser.newContext({
	locale: 'en',
	viewport: { width, height: width === 320 ? 640 : 844 },
	hasTouch: width < 500,
	isMobile: engine === 'webkit',
	serviceWorkers: 'block',
})
const page = await context.newPage()
const api = base + '/api/v2'
const bots = '/user/settings/bots'
const btn = (loc, name) => loc.getByRole('button', { name, exact: true })
const click = async (button) => (width < 500 ? button.tap() : button.click())
const errors = []
let progress = 'setup'
let token
let calls = 0
const dialog = page.locator('dialog[open]')
const apiCall = async (path, data) => {
	const response = await context.request.fetch(api + path, {
		method: data ? 'POST' : 'GET',
		headers: token ? { Authorization: 'Bearer ' + token } : {},
		data,
		maxRedirects: 0,
	})
	assert.ok(response.ok(), 'HTTP ' + response.status())
	return response.json()
}
const go = async (path) => page.goto(base + path, { waitUntil: 'domcontentloaded' })
async function snap(key) {
	assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1), false)
	await page.screenshot({ path: join(folder, key + '.png'), animations: 'disabled' })
}
const rows = page.locator(legacy ? '.bot-card' : '.integral article')
const size = async () => (legacy ? (await apiCall('/info')).max_items_per_page : 20)
async function botDirectory() {
	progress = 'fill first bot page'
	const limit = await size()
	assert.ok(Number.isInteger(limit) && limit > 0 && limit <= 100)
	assert.equal((await apiCall('/user/bots')).total, 0)
	for (let i = 1; i <= limit; i++)
		await apiCall('/user/bots', { username: 'bot-station-' + String(i).padStart(3, '0') })
	progress = 'list first page'
	await go(bots)
	await expect(rows).toHaveCount(limit)
	await snap('first')
	progress = 'create overflow'
	if (legacy) {
		await click(btn(page, 'Create bot'))
		await page.getByPlaceholder('bot-myassistant').fill('orbiter')
		await click(btn(page, 'Create bot'))
	} else {
		await click(btn(page, 'New bot'))
		await dialog.getByLabel('Bot username').fill('orbiter')
		await click(btn(dialog, 'Review'))
		await click(btn(dialog, 'Save'))
		await expect(dialog).toHaveCount(0)
	}
	progress = 'new account on second page'
	await expect.poll(() => new URL(page.url()).searchParams.get('page')).toBe('2')
	await expect(rows).toHaveCount(1)
	await expect(rows.first()).toContainText('bot-orbiter')
	assert.equal(calls, 1)
	await snap('overflow')
	progress = 'clamp and reload'
	await go(bots + '?page=99')
	await expect.poll(() => new URL(page.url()).searchParams.get('page')).toBe('2')
	await expect(rows).toHaveCount(1)
	await expect(rows.first()).toContainText('bot-orbiter')
	await page.reload({ waitUntil: 'domcontentloaded' })
	await expect(rows).toHaveCount(1)
	await expect(rows.first()).toContainText('bot-orbiter')
	if (!legacy) {
		progress = 'search remains private'
		await page.getByLabel('Find a bot').fill('station-002')
		await click(btn(page.locator('.integral'), 'Search'))
		await expect(rows).toHaveCount(1)
		await expect(rows.first()).toContainText('station-002')
		assert.equal(page.url().includes('station-002'), false)
		await click(btn(page.locator('.integral'), 'Clear'))
		await expect(rows).toHaveCount(limit)
		await click(btn(page, 'Next'))
		await expect(rows.first()).toContainText('bot-orbiter')
		await page.goBack()
		await expect(rows).toHaveCount(limit)
		await page.goForward()
		await expect(rows.first()).toContainText('bot-orbiter')
	}
	progress = 'remove last bot'
	await click(btn(legacy ? rows.locator('.bot-actions') : rows, 'Delete'))
	if (legacy) await click(btn(page, 'Delete bot'))
	else {
		await dialog.getByLabel(/Enter username/).fill('bot-orbiter')
		await click(btn(dialog, 'Delete'))
	}
	await expect(rows).toHaveCount(limit)
	await expect.poll(() => new URL(page.url()).searchParams.get('page') || '1').toBe('1')
	assert.equal((await apiCall('/user/bots')).total, limit)
	assert.equal(calls, 1)
	console.log(
		'PASS',
		variant,
		engine,
		width,
		'filled',
		limit,
		'bots, one creation, clamp, reload and last-row removal',
	)
}
async function webhookDirectory(project) {
	const root = project ? '/projects/' + project : '/user'
	const endpoint = root + (project ? '/webhooks' : '/settings/webhooks')
	const screen = root + '/settings/webhooks'
	const event = project ? 'task.created' : 'task.overdue'
	const marker = project ? 'project' : 'personal'
	const url = 'https://example.invalid/' + marker + '-' + 'a'.repeat(150) + '?dest=synthetic'
	const list = page.locator(legacy ? 'table.table tbody tr' : '.integral article')
	progress = marker + ' verify empty'
	assert.equal((await apiCall(endpoint)).total, 0)
	await go(screen)
	progress = marker + ' validate and create'
	if (legacy) {
		const target = page.locator('#targetUrl')
		await target.fill('not-a-url')
		const submit = page.getByRole('button', { name: /create webhook/i })
		await click(submit)
		await expect(page.locator('.help.is-danger').first()).toBeVisible()
		await target.fill(url)
		// .81 removes the URL error on blur, moving the submit button.
		await target.press('Tab')
		await expect(page.locator('.help.is-danger')).toHaveCount(0)
		await click(submit)
		await expect(page.locator('.help.is-danger').first()).toContainText(/at least one event/i)
		await click(
			page.locator('.available-events-check', { hasText: event }).locator('.base-checkbox__label').first(),
		)
		await click(submit)
	} else {
		await click(btn(page, 'New webhook'))
		const target = dialog.getByLabel('Destination URL')
		const review = btn(dialog, 'Review subscription')
		await target.fill('not-a-url')
		await expect(review).toBeDisabled()
		await target.fill(url)
		await expect(review).toBeDisabled()
		await dialog.getByRole('checkbox', { name: event, exact: true }).check()
		await expect(review).toBeEnabled()
		await target.fill('https://name:password@example.invalid/ignored')
		await expect(review).toBeDisabled()
		await target.fill(url)
		await click(review)
		await click(btn(dialog, 'Save'))
		await expect(dialog).toHaveCount(0)
	}
	await expect(list).toHaveCount(1)
	const stored = await apiCall(endpoint)
	assert.equal(stored.items[0].target_url, url)
	assert.deepEqual(stored.items[0].events, [event])
	progress = marker + ' persisted'
	await page.reload({ waitUntil: 'domcontentloaded' })
	await expect(list).toHaveCount(1)
	if (!legacy) {
		await expect(list).not.toContainText('dest=synthetic')
		await click(btn(list, 'Reveal full URL'))
	}
	await expect(list).toContainText(url)
	await snap(marker + '-detail')
	if (!legacy) {
		await click(btn(list, 'Hide URL'))
		await expect(list).not.toContainText('dest=synthetic')
	}
	const limit = await size()
	if (project) {
		progress = 'project next webhook page'
		for (let i = 1; i <= limit; i++)
			await apiCall(endpoint, { target_url: 'https://example.invalid/new-' + i, events: [event] })
		await page.reload({ waitUntil: 'domcontentloaded' })
		await expect(list).toHaveCount(limit)
		await click(btn(page, legacy ? 'Goto page 2' : 'Next'))
		await expect(list).toHaveCount(1)
		if (!legacy) {
			await expect.poll(() => new URL(page.url()).searchParams.get('page')).toBe('2')
			await click(btn(list, 'Reveal full URL'))
			await expect(list).toContainText('/new-' + limit)
			await page.goBack()
			await expect(list).toHaveCount(limit)
			await page.goForward()
			await expect(list).toHaveCount(1)
			await expect(list).not.toContainText('/new-' + limit)
			await go(screen + '?page=77')
			await expect.poll(() => new URL(page.url()).searchParams.get('page')).toBe('2')
			await expect(list).toHaveCount(1)
			await page.reload({ waitUntil: 'domcontentloaded' })
			await expect(list).toHaveCount(1)
		}
		await snap(marker + '-paged')
	}
	progress = marker + ' delete'
	await click(legacy ? list.locator('.button.is-danger') : btn(list, 'Delete'))
	await click(btn(dialog, 'Delete'))
	await expect(list).toHaveCount(project ? limit : 0)
	await expect.poll(async () => (await apiCall(endpoint)).total).toBe(project ? limit : 0)
	await page.reload({ waitUntil: 'domcontentloaded' })
	await expect(
		legacy ? page.locator(project ? 'table.table' : '#targetUrl') : btn(page, 'New webhook'),
	).toBeVisible()
	await expect(list).toHaveCount(project ? limit : 0)
	console.log(
		'PASS',
		variant,
		engine,
		width,
		marker,
		'validation, create, long destination, reload and removal',
		project ? 'with pagination' : '',
	)
}
try {
	page.setDefaultTimeout(13_000)
	const auth = await apiCall('/login', { username: 'reader', password })
	token = auth.token
	assert.ok(token)
	if (legacy)
		await context.addInitScript(
			({ token, base }) => {
				localStorage.setItem('API_URL', base)
				localStorage.setItem('token', token)
			},
			{ token, base },
		)
	await context.route('**/*', (route) => {
		const r = route.request()
		const u = new URL(r.url())
		if (u.origin !== base) return route.abort()
		if (r.method() === 'POST' && u.pathname === '/api/v2/user/bots') calls++
		return route.continue()
	})
	page.on('pageerror', (err) => errors.push(err.name))
	page.on('requestfailed', (req) => {
		if (['stylesheet', 'script', 'document'].includes(req.resourceType()))
			console.log(
				'Resource load failure',
				variant,
				engine,
				req.resourceType(),
				req.failure()?.errorText?.slice(0, 68),
			)
	})
	await botDirectory()
	assert.equal((await apiCall('/info')).webhooks_enabled, true)
	await webhookDirectory()
	const project = await apiCall('/projects', { title: 'Relay checks' })
	await webhookDirectory(project.id)
	assert.deepEqual(errors, [])
} catch (error) {
	console.log(
		'FAIL',
		variant,
		engine,
		progress,
		error.name,
		error.stack
			?.split('\n')
			.filter((l) => l.includes('integration-directory.mjs:'))
			.join('\n'),
		errors,
		calls,
	)
	if (!(await page.locator('input[type=password],code.secret').count())) await snap('failure').catch(() => {})
	process.exitCode = 1
} finally {
	await context.close()
	await browser.close()
}
