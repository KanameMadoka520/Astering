/** A saved calendar item, a missing chunk and a real editor on an offline page. */
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { chromium, firefox, webkit, request, expect as baseExpect } from '@playwright/test'
import { viewOrigin } from './view-origin.mjs'
import { workerVersion } from './worker-version.mjs'
const {
	LAB_ORIGIN: target,
	LAB_DATABASE: db,
	APP_EVIDENCE: folder,
	APP_VERSION: variant,
	SYNTHETIC_LAB_LOGIN: password,
	ENGINE: engine,
} = process.env
assert.ok(!process.env.DATABASE_URL && password && folder)
assert.match(db, /^rehearsal_[0-9a-f]{12}_b$/)
assert.match(target, /^http:\/\/127\.0\.0\.1:\d+$/)
assert.ok(['legacy', 'candidate'].includes(variant))
const legacy = variant === 'legacy'
delete process.env.SYNTHETIC_LAB_LOGIN
const expect = baseExpect.configure({ timeout: 13500 })
const browser = await { chromium, firefox, webkit }[engine].launch({
	executablePath: process.env.BROWSER_PATH,
})
const proxy = await viewOrigin(target)
const base = proxy.origin
let project
const title = 'Lunar relay'
async function start(width, worker, shared = false) {
	const context = await browser.newContext({
		locale: 'en',
		timezoneId: 'UTC',
		viewport: { width, height: width < 700 ? 812 : 840 },
		hasTouch: width < 700,
		isMobile: width < 700 && engine !== 'firefox',
		serviceWorkers: worker ? 'allow' : 'block',
	})
	const login = await context.request.post(base + '/api/v2/login', {
		data: { username: 'navigator', password },
	})
	assert.equal(login.status(), 200)
	const { token } = await login.json()
	assert.ok(token)
	const headers = { Authorization: 'Bearer ' + token }
	// Never sign a second account into the page's cookie jar. A fresh
	// page starts with its refresh cookie, not the fixture bearer token.
	let owner = headers
	if (shared) {
		const client = await request.newContext()
		try {
			const response = await client.post(base + '/api/v2/login', { data: { username: 'reader', password } })
			const partner = await response.json()
			assert.ok(response.ok() && partner.token)
			owner = { Authorization: 'Bearer ' + partner.token }
		} finally {
			await client.dispose()
		}
	}
	async function create(path, data) {
		const res = await context.request.post(base + '/api/v2/' + path, { headers: owner, data })
		assert.ok(res.ok(), 'fixture status ' + res.status())
		const { id } = await res.json()
		assert.ok(Number.isSafeInteger(id) && id > 0)
		return id
	}
	if (!shared) project ??= await create('projects', { title: 'Small station' })
	const shelf = shared ? await create('projects', { title: 'Shared station' }) : project
	const members = base + '/api/v2/projects/' + shelf + '/users'
	if (shared) {
		const share = await context.request.post(members, {
			headers: owner,
			data: { username: 'navigator', permission: 1 },
		})
		assert.ok(share.ok(), 'grant status ' + share.status())
	}
	const id = await create('projects/' + shelf + '/tasks', {
		title: title + ' ' + width,
		description: '<p>First entry</p>',
		start_date: '2040-06-01T10:00:00Z',
		end_date: '2040-06-01T11:00:00Z',
	})
	if (legacy)
		await context.addInitScript(
			({ token, base }) => {
				if (location.origin === base) {
					localStorage.setItem('API_URL', base)
					localStorage.setItem('token', token)
				}
			},
			{ token, base },
		)
	const page = await context.newPage()
	page.setDefaultTimeout(15500)
	const errors = [],
		external = [],
		writes = []
	let documents = 0
	page.on('pageerror', (err) => {
		errors.push(err.name)
		console.log('page error', err.name)
	})
	page.on('requestfailed', (req) => {
		if (['script', 'stylesheet'].includes(req.resourceType()))
			console.log('asset request failed', new URL(req.url()).pathname, req.failure()?.errorText)
	})
	page.on('request', (req) => {
		const url = new URL(req.url())
		if (req.resourceType() === 'document') documents++
		if (['https:', 'http:'].includes(url.protocol) && url.origin !== base) external.push(req.resourceType())
		if (!['GET', 'HEAD', 'OPTIONS'].includes(req.method()) && /^\/api\/v2\/tasks\//.test(url.pathname))
			writes.push([url.pathname, req.method()])
	})
	const shot = (name) =>
		page.screenshot({ path: join(folder, width + '-' + name + '.png'), animations: 'disabled' })
	const stored = async () => {
		const res = await context.request.get(base + '/api/v2/tasks/' + id, { headers })
		assert.equal(res.status(), 200)
		return (await res.json()).description
	}
	async function finish(name, expectedDocs = 1) {
		assert.deepEqual(errors, [])
		assert.deepEqual(external, [])
		assert.equal(documents, expectedDocs)
		console.log('PASS', variant, engine, width, name)
		await context.close()
	}
	async function modify(action) {
		const url = base + '/api/v2/tasks/' + id
		const res =
			action === 'revoke'
				? await context.request.delete(members + '/navigator', { headers: owner })
				: await context.request.patch(url, {
						headers: { ...owner, 'Content-Type': 'application/json-patch+json' },
						data: [{ op: 'replace', path: '/description', value: '<p>Updated by owner</p>' }],
					})
		assert.ok(res.ok(), action + ' status ' + res.status())
		if (action === 'revoke') assert.equal((await context.request.get(url, { headers })).status(), 403)
	}
	return { context, page, id, shelf, stored, shot, finish, writes, modify }
}
async function tunnel(width) {
	const { context, page, id, stored, shot, finish, writes } = await start(width, false)
	await page.goto(base + '/tasks/' + id, { waitUntil: 'domcontentloaded' })
	const edit = legacy
		? '.task-view .details.content.description .tiptap button.done-edit'
		: 'dialog[open] [data-edit-description]'
	await page.locator(edit).first().click()
	const editor = page.locator(
		legacy
			? '.task-view .details.content.description .tiptap__editor .tiptap.ProseMirror'
			: 'dialog[open] .description .tiptap[contenteditable=true]',
	)
	await expect(editor).toBeVisible()
	const draft = 'One entry before the tunnel · ' + width
	await editor.fill(draft)
	const status = page
		.locator(legacy ? '[role=status]' : '.mast .offline')
		.filter(legacy ? { hasText: 'You are offline.' } : {})
	const before = page.url()
	await context.setOffline(true)
	await expect(status).toBeVisible()
	await expect(editor).toContainText(draft)
	assert.equal(page.url(), before)
	await editor.press('End')
	await page.keyboard.insertText(' and one inside')
	await expect(editor).toContainText('and one inside')
	if (!legacy) {
		await expect(page.getByRole('button', { name: 'Save description', exact: true })).toBeDisabled()
		await expect(page.locator('dialog.detail[open] .tools').first()).toHaveJSProperty('inert', true)
		await expect(page.locator('.description .compare')).toHaveCount(0)
		if (width === 390) await page.waitForTimeout(5250)
		assert.equal(writes.length, 0)
		await expect(editor).toContainText('and one inside')
	}
	await shot('offline-edit')
	await context.setOffline(false)
	await expect(status).toHaveCount(0)
	await expect(editor).toContainText('and one inside')
	assert.equal(page.url(), before)
	if (!legacy) {
		await expect(page.getByRole('button', { name: 'Save description', exact: true })).toBeEnabled()
		await expect(page.locator('dialog.detail[open] .tools').first()).toHaveJSProperty('inert', false)
		await expect(page.locator('.description')).toContainText('Back online')
		if (width === 390) await page.waitForTimeout(5250)
	}
	assert.equal(writes.length, 0)
	await (
		legacy
			? page.locator('.task-view .description').getByRole('button', { name: 'Save', exact: true })
			: page.getByRole('button', { name: 'Save description', exact: true })
	)
		.first()
		.click()
	await expect.poll(stored).toContain(draft + ' and one inside')
	assert.equal(writes.length, 1)
	await finish('tunnel retained editor + one real write and readback')
}
async function changed(action) {
	const width = action === 'revoke' ? 390 : 1366
	const { context, page, id, shelf, stored, shot, finish, writes, modify } = await start(width, false, true)
	const identity = page.waitForResponse((response) => new URL(response.url()).pathname === '/api/v2/user')
	await page.goto(base + '/tasks/' + id, { waitUntil: 'domcontentloaded' })
	assert.equal((await (await identity).json()).username, 'navigator')
	await page.locator('dialog[open] [data-edit-description]').click()
	const editor = page.locator('dialog[open] .description .tiptap[contenteditable=true]')
	const draft = 'Shared working text ' + action
	await editor.fill(draft)
	await context.setOffline(true)
	await expect(page.locator('.mast .offline')).toBeVisible()
	await editor.press('End')
	await page.keyboard.insertText(' during outage')
	await expect(editor).toContainText(draft + ' during outage')
	const local = () =>
		page.evaluate(
			(id) =>
				Object.keys(localStorage).some(
					(key) => key.startsWith('editorDraft-v2:') && key.endsWith(':task-description-' + id),
				),
			id,
		)
	assert.equal(await local(), true)
	await modify(action)
	if (action === 'revoke') {
		const started = Promise.withResolvers()
		const release = Promise.withResolvers()
		let taskHeld = false
		let taskRead
		const views = new RegExp(`^/api/v2/projects/${shelf}/views/\\d+/(?:buckets/)?tasks$`)
		const task = (url) =>
			url.origin === base && url.pathname === `/api/v2/tasks/${id}` && url.searchParams.has('expand')
		const catalog = (url) =>
			url.pathname === '/api/v2/projects' && url.searchParams.get('expand') === 'permissions'
		const projectReads = (url) => url.origin === base && (catalog(url) || views.test(url.pathname))
		const keepTaskPending = async (route) => {
			if (route.request().method() !== 'GET') return route.fallback()
			const first = !taskHeld
			taskHeld = true
			started.resolve()
			await release.promise
			if (!first) return route.fallback()
			try {
				// Unmounting the detail can cancel its fetch. Check the real server reply even then.
				const response = await route.fetch({ timeout: 5000, maxRedirects: 0 })
				await route.fulfill({ response }).catch(() => {})
				taskRead = { status: response.status() }
			} catch (error) {
				taskRead = { error }
			}
		}
		const letProjectFinishFirst = async (route) => {
			if (route.request().method() === 'GET') await started.promise
			await route.fallback()
		}
		await page.route(task, keepTaskPending)
		await page.route(projectReads, letProjectFinishFirst)
		try {
			const [projectRead] = await Promise.all([
				page.waitForResponse(async (response) => {
					const url = new URL(response.url())
					if (!taskHeld || response.request().method() !== 'GET' || !projectReads(url)) return false
					if (views.test(url.pathname)) return [403, 404].includes(response.status())
					if (!response.ok()) return false
					const data = await response.json()
					return (
						[0, 1].includes(data.total_pages) &&
						Array.isArray(data.items) &&
						!data.items.some(({ id }) => id === shelf)
					)
				}),
				context.setOffline(false),
				expect(page.locator('.mast .offline')).toHaveCount(0),
			])
			await expect(page.locator('dialog.detail[open]')).toHaveCount(0)
			await expect(page.getByText(title + ' ' + width, { exact: true })).toHaveCount(0)
			await expect(page.getByText('First entry', { exact: true })).toHaveCount(0)
			await expect(page.getByText(draft, { exact: false })).toHaveCount(0)
			release.resolve()
			await expect.poll(() => taskRead, { message: 'Released task read should complete' }).toBeDefined()
			if (taskRead.error) throw taskRead.error
			assert.ok([403, 404].includes(taskRead.status), 'Task detail read returned ' + taskRead.status)
			await expect.poll(local).toBe(false)
			await expect(page.locator('dialog.detail[open]')).toHaveCount(0)
			console.log('project read before task denial', projectRead.status(), taskRead.status)
		} finally {
			started.resolve()
			release.resolve()
			await page.unroute(projectReads, letProjectFinishFirst)
			await page.unroute(task, keepTaskPending)
		}
	} else {
		await context.setOffline(false)
		await expect(page.locator('.mast .offline')).toHaveCount(0)
		await expect(page.locator('.description .compare')).toContainText('Updated by owner')
		await expect(editor).toContainText(draft + ' during outage')
		await expect(page.getByRole('button', { name: 'Use reviewed draft' })).toBeEnabled()
		assert.ok((await stored()).includes('Updated by owner'))
	}
	await shot(action)
	assert.deepEqual(writes, [])
	await finish('tunnel + owner ' + action + ' + no replay')
}
async function calendar(width, kind, worker) {
	const { context, page, id, shot, finish, writes } = await start(width, worker)
	const route = '/calendar?view=agenda&date=2040-06-01&project=' + project
	await page.goto(base + route, { waitUntil: 'domcontentloaded' })
	const event = page
		.locator((legacy ? '.calendar-agenda-events' : '.agenda-list') + ' [data-task-id="' + id + '"]')
		.first()
	await expect(event).toBeVisible()
	const backdrop = page.url()
	if (worker) {
		const marker = await context.request.get(base + '/web-version.json', { timeout: 5000 })
		assert.equal(marker.status(), 200, 'calendar worker build marker')
		const { version: expected } = await marker.json()
		assert.ok(typeof expected === 'string' && expected, 'calendar worker build version')
		let observed
		try {
			// Firefox can report `activating` for a controller that already answers messages.
			await page.waitForFunction(
				() => navigator.serviceWorker?.controller?.scriptURL === new URL('/sw.js', location.origin).href,
				undefined,
				{ polling: 100 },
			)
			observed = await page.evaluate(workerVersion)
			assert.equal(observed, expected, 'calendar page is controlled by the served build')
		} finally {
			const state = await page
				.evaluate(async () => {
					const sw = navigator.serviceWorker
					if (!sw) return { registration: 'unavailable' }
					const reg = await Promise.race([
						sw.getRegistration('/'),
						new Promise((resolve) => setTimeout(() => resolve(null), 800)),
					])
					return {
						document: document.readyState,
						controller: sw.controller?.state ?? null,
						registration: reg === null ? 'timed out' : reg ? 'found' : 'missing',
						active: reg?.active?.state ?? null,
						waiting: reg?.waiting?.state ?? null,
						installing: reg?.installing?.state ?? null,
					}
				})
				.catch((error) => ({ error: error.name }))
			console.log('calendar worker', width, { expected, observed, ...state })
		}
	}
	const pattern = legacy
		? /^\/assets\/TaskDetailView-[\w-]+\.js$/
		: new RegExp('^/assets/DetailFields-[\\w-]+\\.' + kind + '$')
	const failure = proxy.fail(pattern, 100)
	await event.click()
	const popup = page.locator(legacy ? 'dialog.task-detail-view-modal[open]' : 'dialog.detail[open]')
	const retry = page.locator(legacy ? '.chunk-load-recovery' : '[data-retry-fields]')
	await expect(retry).toBeVisible()
	assert.ok(failure.hits > 0)
	if (legacy) {
		assert.equal(page.url(), backdrop)
		await shot('old-failure')
		proxy.fail(pattern, 0)
		await retry.getByRole('button', { name: 'Retry navigation', exact: true }).click()
		await expect(retry.getByRole('button', { name: 'Retry navigation', exact: true })).toHaveCount(0)
		await retry.getByRole('button', { name: 'Refresh page…', exact: true }).click()
		await retry.getByRole('button', { name: 'Confirm refresh', exact: true }).click()
		await expect(event).toBeVisible()
		await event.click()
	} else {
		await expect(popup).toContainText(title + ' ' + width)
		assert.equal(new URL(page.url()).searchParams.get('task'), String(id))
		assert.ok(failure.hits <= 3, 'unbounded recovery attempts')
		await shot('detail-unavailable-' + kind)
		const resumed = proxy.fail(pattern, 0)
		await retry.click()
		await expect(popup.locator('[data-edit-description]')).toBeVisible()
		assert.ok(resumed.hits > 0)
		await shot('detail-recovered-' + kind)
		console.log('assets', kind, worker ? 'controlled' : 'uncontrolled', failure.hits, resumed.hits)
		const date = kind === 'css'
		const name = date ? 'Due date' : 'Edit task'
		const part = date ? /^\/assets\/DueDate-[\w-]+\.css$/ : /^\/assets\/Properties-[\w-]+\.js$/
		const issue = proxy.fail(part, 100)
		const trigger = popup.getByRole('button', { name, exact: true })
		assert.ok((await trigger.boundingBox()).height >= (width < 700 ? 40 : 32))
		await expect(trigger).toHaveCSS('display', /^(inline-)?flex$/)
		await trigger.click()
		const button = popup.locator(date ? '[data-retry-date]' : '[data-retry-property]')
		await expect(button).toBeVisible()
		assert.ok(issue.hits >= 1 && issue.hits <= 3)
		const ok = proxy.fail(part, 0)
		await button.click()
		const panel = page.getByRole('dialog', { name, exact: true })
		await expect(panel).toBeVisible()
		assert.ok(ok.hits > 0)
		await page.keyboard.press('Escape')
		await expect(panel).toHaveCount(0)
	}
	await expect(popup).toBeVisible()
	await expect(popup).toContainText(title + ' ' + width)
	await page.keyboard.press('Escape')
	await expect(popup).toHaveCount(0)
	await expect(page).toHaveURL(backdrop)
	await expect(event).toBeVisible()
	assert.deepEqual(writes, [])
	await finish('calendar + ' + kind + ' failure + retry + original backdrop', legacy ? 2 : 1)
}
try {
	if (!legacy) {
		await changed('update')
		await changed('revoke')
	}
	await tunnel(1366)
	await tunnel(390)
	await calendar(1366, 'js', false)
	if (!legacy) {
		await calendar(390, 'js', true)
		await calendar(375, 'css', false)
		await calendar(320, 'css', true)
	}
} catch (error) {
	for (const ctx of browser.contexts())
		for (const page of ctx.pages()) {
			console.log('failed path', new URL(page.url()).pathname)
			await page.screenshot({ path: join(folder, 'interrupted.png') }).catch(() => {})
		}
	throw error
} finally {
	await browser.close()
	proxy.close()
}
