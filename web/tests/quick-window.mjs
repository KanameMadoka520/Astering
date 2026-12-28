import assert from 'node:assert/strict'
import { join } from 'node:path'
import { chromium, firefox, webkit, expect } from '@playwright/test'

const {
	LAB_ORIGIN: base, LAB_DATABASE: database, APP_EVIDENCE: folder,
	APP_VERSION: version, SYNTHETIC_LAB_LOGIN: password, ENGINE: engine,
} = process.env
assert.match(base, /^http:\/\/127\.0\.0\.1:[1-9]\d+$/)
assert.match(database, /^rehearsal_[0-9a-f]{12}_b$/)
assert.ok(password && !process.env.DATABASE_URL)
const legacy = version === 'legacy'
const mode = '/?mode=quick-add'
const api = '/api/v2'
const browser = await { chromium, firefox, webkit }[engine].launch({ executablePath: process.env.BROWSER_PATH })
const external = []

async function context(width, height) {
	const ctx = await browser.newContext({ locale: 'en-US', viewport: { width, height }, hasTouch: width < 500, serviceWorkers: 'block' })
	await ctx.route('**/*', (route) => {
		if (new URL(route.request().url()).origin === base) return route.continue()
		external.push('outbound browser request')
		return route.abort()
	})
	return ctx
}

async function actor(width, height, username) {
	const ctx = await context(width, height)
	const login = await ctx.request.post(base + api + '/login', { data: { username, password } })
	assert.equal(login.status(), 200)
	const { token } = await login.json()
	const send = async (path, { status = 200, method = 'GET', data, headers = {} } = {}) => {
		const response = await ctx.request.fetch(base + api + path, { method, data, headers: { Authorization: 'Bearer ' + token, ...headers } })
		assert.ok([status].flat().includes(response.status()), `${method} ${path} replied ${response.status()}`)
		return response
	}
	const read = async (path) => (await send(path)).json()
	const create = async (path, data) => (await send(path, { method: 'POST', data, status: 201 })).json()
	const { id } = await read('/user')
	await ctx.addInitScript(({ base, token, id }) => {
		localStorage.setItem('API_URL', base)
		if (token) localStorage.setItem('token', token)
		for (const suffix of ['auto', 'zh-CN', 'en']) {
			localStorage.setItem('astering.ui.person.' + id + '.lang.' + suffix, 'en')
			localStorage.setItem('astering.ui.person.' + id + '.theme.' + suffix, 'stars')
		}
	}, { base, token: legacy ? token : '', id })
	const preference = (data) => send('/user/settings/general', {
		method: 'PATCH', status: [200, 204, 304], data,
		headers: { 'Content-Type': 'application/merge-patch+json' },
	})
	return { ctx, create, read, send, preference }
}

async function addNative(page, adjust = true) {
	await page.exposeFunction('applyQuickSize', async (width, height) => {
		if (!adjust || width < 100 || height < 40 || width > 680 || height > 900) return
		await page.setViewportSize({ width, height })
	})
	await page.addInitScript(() => {
		Object.defineProperty(window.screen, 'availWidth', { configurable: true, value: 1440 })
		Object.defineProperty(window.screen, 'availHeight', { configurable: true, value: 900 })
		const calls = { closed: 0, main: 0, sizes: [] }
		window.quickCalls = calls
		window.quickEntry = {
			close: () => { calls.closed++ },
			resize: (width, height) => {
				calls.sizes.push([width, height])
				void window.applyQuickSize(width, height)
			},
			showMainWindow: () => { calls.main++ },
		}
	})
}

function parts(p) {
	return {
		overlay: p.locator('.quick-add-overlay'),
		input: legacy ? p.locator('.quick-actions.is-quick-add-mode input.input') : p.getByRole('textbox', { name: 'Task titles, one per line' }),
		select: p.getByRole('combobox', { name: 'Destination project' }),
		review: p.getByRole('dialog', { name: 'Review quick entry', exact: true }),
		preview: p.getByRole('button', { name: 'Preview tasks', exact: true }),
	}
}

async function enter(p) {
	const ui = parts(p)
	await p.goto(base + mode)
	try {
		if (legacy) {
			const reload = p.getByRole('button', { name: 'Reload page', exact: true })
			await expect(ui.input.or(reload)).toBeVisible({ timeout: 9000 })
			if (await reload.isVisible()) {
				await p.screenshot({ path: join(folder, 'legacy-startup-recovery.png') })
				await reload.click()
				console.log('legacy startup reported a missing asset; clicked its reload control once')
			}
			await expect(ui.overlay).toHaveCount(1, { timeout: 9000 })
			await expect(ui.input).toBeVisible({ timeout: 9000 })
		} else await expect(ui.overlay).toBeVisible({ timeout: 9000 })
	} catch (error) {
		await p.screenshot({ path: join(folder, 'missing-quick-window.png') })
		throw error
	}
	return ui
}

async function gate(p, title) {
	const ui = parts(p)
	await expect(ui.input).toBeFocused()
	await ui.input.fill(title)
	await ui.preview.click()
	await expect(ui.review).toBeVisible()
	return ui.review.getByRole('button', { name: 'Create · 1', exact: true })
}

const requestFor = (id) => api + '/projects/' + id + '/tasks'
const writesTo = (id) => (request) => new URL(request.url()).pathname === requestFor(id) && request.method() === 'POST'

async function nativeCreation(owner, source) {
	const p = await owner.ctx.newPage()
	await p.setViewportSize({ width: 680, height: 110 })
	await addNative(p)
	const ui = await enter(p)
	await expect(ui.input).toBeFocused()
	if (legacy) await expect(p.locator('.quick-actions.is-quick-add-mode .active-cmd')).toHaveText('New task')
	else await expect(ui.select).toHaveValue(String(source.id))
	await expect(p.locator('html')).toHaveAttribute(legacy ? 'class' : 'data-tone', legacy ? /theme-starlight/ : 'stars')
	for (const selector of ['html', 'body']) {
		await expect(p.locator(selector)).toHaveCSS('background-image', 'none')
		await expect(p.locator(selector)).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)')
	}
	await expect(p.getByRole('navigation', { name: 'Main navigation' })).toHaveCount(0)
	await expect.poll(() => p.evaluate(() => window.quickCalls.sizes.length)).toBeGreaterThan(0)
	if (!legacy) await expect(ui.preview).toBeInViewport()
	await p.screenshot({ path: join(folder, 'native-quick-composer.png'), omitBackground: true })
	const title = 'Native quick window task'
	let submit
	if (legacy) {
		await ui.input.fill(title)
		submit = ui.input
	} else {
		submit = await gate(p, title)
		await expect(submit).toBeEnabled()
		await expect(submit).toBeInViewport()
	}
	const [response] = await Promise.all([
		p.waitForResponse((response) => writesTo(source.id)(response.request())),
		submit.press('Enter'),
	])
	assert.equal(response.status(), 201)
	const task = await response.json()
	const stored = await owner.read('/tasks/' + task.id)
	assert.equal(stored.title, title)
	assert.equal(stored.project_id, source.id)
	await expect.poll(() => p.evaluate(() => window.quickCalls.closed)).toBe(1)
	await p.close()
	console.log(version, 'independent transparent star-themed window, focus, resize hook, real write and close hook PASS')
}

async function uncertainCreation(owner, source) {
	const p = await owner.ctx.newPage()
	await p.setViewportSize({ width: 320, height: 740 })
	await addNative(p, false)
	await enter(p)
	let receipt
	let writes = 0
	await p.route('**' + requestFor(source.id), async (route) => {
		if (!writesTo(source.id)(route.request())) return route.continue()
		writes++
		const actual = await route.fetch()
		assert.equal(actual.status(), 201)
		receipt = await actual.json()
		await route.abort('failed')
	})
	const title = 'Keep exactly one quick window task'
	const submit = await gate(p, title)
	await submit.click()
	const { review } = parts(p)
	await expect(review.getByRole('alert')).toContainText('Unconfirmed creation')
	await expect(review.getByText(title, { exact: true })).toBeVisible()
	await expect(submit).toHaveCount(0)
	await expect(review.getByRole('button', { name: 'Edit text', exact: true })).toHaveCount(0)
	await p.keyboard.press('Escape')
	const close = p.getByRole('dialog', { name: 'Close quick entry', exact: true })
	await close.getByRole('button', { name: 'Keep open', exact: true }).click()
	await expect(review.getByText(title, { exact: true })).toBeVisible()
	assert.equal(await p.evaluate(() => window.quickCalls.closed), 0)
	await p.screenshot({ path: join(folder, 'quick-unknown-receipt.png') })
	await review.getByRole('button', { name: 'Close window', exact: true }).click()
	await close.getByRole('button', { name: 'Confirm close', exact: true }).click()
	await expect.poll(() => p.evaluate(() => window.quickCalls.closed)).toBe(1)
	assert.equal(writes, 1)
	assert.equal((await owner.read('/tasks/' + receipt.id)).title, title)
	assert.ok(await p.evaluate((title) => [localStorage, sessionStorage].every((store) =>
		Array.from({ length: store.length }, (_, i) => store.getItem(store.key(i)) ?? '').every((value) => !value.includes(title))), title))
	await p.close()
	console.log(version, 'real creation with lost response, close confirmation and no replay or persistent draft PASS')
}

async function revokedAndFallback(owner) {
	const viewer = await actor(390, 844, 'mapper')
	const p = await viewer.ctx.newPage()
	const readOnly = await owner.create('/projects', { title: 'Read-only window project' })
	const revocable = await owner.create('/projects', { title: 'Window permission target' })
	const grant = (id, permission) => owner.create('/projects/' + id + '/users', { username: 'mapper', permission })
	await grant(readOnly.id, 0)
	await grant(revocable.id, 1)
	await viewer.preference({ language: 'en', default_project_id: revocable.id })
	const { input, select, review } = await enter(p)
	await expect(select.getByRole('option', { name: /Read-only window project/ })).toHaveCount(0)
	await viewer.send('/projects/' + readOnly.id + '/tasks', { status: 403, method: 'POST', data: { title: 'Forbidden entry' } })
	const submit = await gate(p, 'Revoked project may not be written')
	await owner.send('/projects/' + revocable.id + '/users/mapper', { status: 204, method: 'DELETE' })
	const [reply] = await Promise.all([
		p.waitForResponse((response) => writesTo(revocable.id)(response.request())),
		submit.click(),
	])
	assert.equal(reply.status(), 403)
	await expect(review.getByRole('alert')).toContainText('Could not save')
	await review.getByRole('button', { name: 'Edit text', exact: true }).click()
	await expect(input).toHaveValue('Revoked project may not be written')
	await p.keyboard.press('Escape')
	const close = p.getByRole('dialog', { name: 'Close quick entry', exact: true })
	await close.getByRole('button', { name: 'Confirm close', exact: true }).click()
	await expect(p).toHaveURL(base + '/')
	await expect(p.locator('html')).not.toHaveAttribute('data-quick-add', '')
	await expect(p.getByRole('heading', { name: 'Workspace', exact: true })).toBeVisible()
	await viewer.ctx.close()
	console.log(version, 'read-only choice excluded, real revocation rejected, fallback Escape preserves main app PASS')
}

async function signedOut() {
	const ctx = await context(320, 740)
	const p = await ctx.newPage()
	let projectReads = 0
	p.on('request', (request) => {
		if (new URL(request.url()).pathname === api + '/projects') projectReads++
	})
	const { overlay } = await enter(p)
	await expect(overlay.getByRole('status')).toContainText('Sign in to Astering to use quick entry')
	await expect(p.getByRole('textbox')).toHaveCount(0)
	assert.equal(projectReads, 0)
	await p.screenshot({ path: join(folder, 'quick-signed-out.png') })
	await overlay.getByRole('button', { name: 'Open Astering', exact: true }).click()
	await expect(p.getByRole('heading', { name: 'Sign in', exact: true })).toBeVisible()
	await expect(p.locator('html')).not.toHaveAttribute('data-quick-add', '')
	assert.equal(projectReads, 0)
	const native = await ctx.newPage()
	await native.setViewportSize({ width: 680, height: 110 })
	await addNative(native, false)
	const host = await enter(native)
	const open = host.overlay.getByRole('button', { name: 'Open Astering', exact: true })
	await expect(open).toBeInViewport()
	await open.click()
	assert.deepEqual(await native.evaluate(() => window.quickCalls), { closed: 1, main: 1, sizes: [] })
	await expect(native).toHaveURL(base + mode)
	await ctx.close()
	console.log(version, 'signed-out window has no project reads; explicit browser sign-in and native main-window hook PASS')
}

async function signOutFromMain(owner, source) {
	const p = await owner.ctx.newPage()
	await p.setViewportSize({ width: 390, height: 844 })
	const { input, overlay } = await enter(p)
	const draft = 'Close an old quick window when its account ends'
	await input.fill(draft)
	const main = await owner.ctx.newPage()
	await main.goto(base + '/')
	await main.locator('.identity').click()
	await main.getByRole('button', { name: 'Sign out', exact: true }).click()
	await expect(main.getByRole('heading', { name: 'Sign in', exact: true })).toBeVisible()
	await expect(overlay.getByRole('status')).toContainText('Sign in to Astering to use quick entry')
	await expect(input).toHaveCount(0)
	await expect(p.getByText(source.title, { exact: false })).toHaveCount(0)
	assert.ok(await p.evaluate((text) => [localStorage, sessionStorage].every((store) =>
		Array.from({ length: store.length }, (_, i) => store.getItem(store.key(i)) ?? '').every((value) => !value.includes(text))), draft))
	await main.close()
	await p.close()
	console.log(version, 'real sign-out in another page removes this window’s project choices and unsaved draft PASS')
}

try {
	const owner = await actor(680, 500, 'reader')
	const source = await owner.create('/projects', { title: 'Default quick window project' })
	await owner.preference({ language: 'en', default_project_id: source.id, frontend_settings: { color_schema: 'starlight' } })
	await nativeCreation(owner, source)
	if (!legacy) {
		await uncertainCreation(owner, source)
		await revokedAndFallback(owner)
		await signedOut()
		await signOutFromMain(owner, source)
	}
	await owner.ctx.close()
	assert.deepEqual(external, [])
} finally {
	await browser.close()
}
