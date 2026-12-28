import assert from 'node:assert/strict'
import { stat } from 'node:fs/promises'
import { join } from 'node:path'
import { chromium, firefox, webkit, expect as baseExpect } from '@playwright/test'

const {
	LAB_ORIGIN: base,
	LAB_DATABASE: db,
	APP_EVIDENCE: folder,
	APP_VERSION: variant,
	SYNTHETIC_LAB_LOGIN: password,
	LAB_EXPORT: destination,
	ENGINE: engine,
} = process.env
assert.ok(!process.env.DATABASE_URL && password && folder && destination)
assert.match(db, /^rehearsal_[0-9a-f]{12}_b$/)
assert.match(base, /^http:\/\/127\.0\.0\.1:\d+$/)
assert.ok(['legacy', 'candidate'].includes(variant))
const legacy = variant === 'legacy'
const width = { chromium: 1366, firefox: 320, webkit: 390 }[engine]
const expect = baseExpect.configure({ timeout: 13_000 })
const browser = await { chromium, firefox, webkit }[engine].launch({
	executablePath: process.env.BROWSER_PATH,
})
const context = await browser.newContext({
	locale: 'en',
	viewport: { width, height: width === 320 ? 640 : 844 },
	hasTouch: width < 500,
	isMobile: engine === 'webkit',
	acceptDownloads: true,
	serviceWorkers: 'block',
})
const api = base + '/api/v2'
const here = '/user/settings/data-export'
const direct = '/user/export/download'
const endpoint = '/api/v2/user/export'
const page = await context.newPage()
const errors = []
const writes = []
let progress = 'setup'
const capture = async (name) => page.screenshot({ path: join(folder, name + '.png'), animations: 'disabled' })
const pw = page.locator(legacy ? '#currentPasswordDataExport' : '.integral form input[type=password]')
const request = page.getByRole('button', { name: legacy ? /request/i : 'Request export', exact: !legacy })
const download = page.getByRole('button', { name: legacy ? 'Download' : 'Download ZIP', exact: true })
const click = async (button) => (width < 500 ? button.tap() : button.click())
async function login(username) {
	const result = await context.request.post(api + '/login', { data: { username, password } })
	assert.equal(result.status(), 200)
	const { token } = await result.json()
	assert.ok(token)
	return token
}
async function create(path, body, token) {
	const r = await context.request.post(api + path, {
		data: body,
		headers: { Authorization: 'Bearer ' + token },
	})
	assert.equal(r.status(), 201, path)
	return r.json()
}
async function submit(kind, button, secret) {
	await pw.fill(secret)
	if (!legacy) await expect(page.locator('.integral form [role=alert]')).toHaveCount(0)
	const replies = page.waitForResponse(
		(r) => new URL(r.url()).pathname === endpoint + '/' + kind && r.request().method() === 'POST',
	)
	await click(button)
	const response = await replies
	if (!legacy) await expect(pw).toHaveValue('')
	return response
}
async function retryField(response) {
	assert.equal(response.status(), 403)
	await expect(pw).toHaveAttribute('aria-invalid', 'true')
	await expect(pw).toHaveAccessibleDescription('Verification failed. Enter your current password again.')
	await expect(pw).toBeFocused()
	await expect(page.locator('.integral form [role=alert]')).toBeInViewport({ ratio: 1 })
}
try {
	page.setDefaultTimeout(13_000)
	const other = await login('mapper')
	await create('/notes', { title: 'private-foreign-sentinel', content: 'private-foreign-sentinel' }, other)
	const token = await login('reader')
	const headers = { Authorization: 'Bearer ' + token }
	const project = await create('/projects', { title: 'Export browser owner' }, token)
	await create('/projects/' + project.id + '/tasks', { title: 'Sample item' }, token)
	await create('/notes', { title: 'Sample article', content: 'My field record' }, token)
	if (legacy)
		await context.addInitScript(
			({ base, token }) => {
				localStorage.setItem('API_URL', base)
				localStorage.setItem('token', token)
			},
			{ base, token },
		)
	await context.route('**/*', (route) => {
		const req = route.request()
		const u = new URL(req.url())
		if (u.origin !== base) return route.abort()
		if (req.method() === 'POST' && u.pathname.startsWith(endpoint + '/'))
			writes.push(u.pathname.slice(endpoint.length + 1))
		return route.continue()
	})
	page.on('pageerror', (e) => errors.push(e.name))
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
	progress = 'disclosure'
	await page.goto(base + here, { waitUntil: 'domcontentloaded' })
	const root = page.locator(legacy ? '.settings-page' : '.integral')
	await expect(root).toContainText('Compass writing')
	await expect(root).toContainText('Arona conversations')
	await expect(root).toContainText('Drive files')
	await expect(pw).toBeVisible()
	if (!legacy) {
		await expect(request).toBeDisabled()
		await expect(page.locator('.integral .stats')).toHaveCount(0)
	}
	await capture('disclosure')
	progress = 'wrong password'
	const denied = await submit('request', request, 'not-the-password')
	assert.ok([400, 401, 403, 412].includes(denied.status()))
	if (!legacy) await retryField(denied)
	await expect(
		page.locator(legacy ? '.global-notification .vue-notification.error' : '.integral [role=alert]').first(),
	).toBeVisible()
	const read = async () => {
		const r = await context.request.get(api + '/user/export', { headers })
		assert.equal(r.status(), 200)
		return await r.json()
	}
	assert.ok(!(await read())?.id)
	progress = 'request'
	const submitted = await submit('request', request, password)
	assert.ok(submitted.ok())
	if (legacy)
		await expect(page.locator('.global-notification .vue-notification.success').first()).toBeVisible()
	await expect.poll(async () => (await read())?.id ?? 0, { timeout: 30_000 }).toBeGreaterThan(0)
	const archive = await read()
	assert.ok(archive.size > 0)
	await page.reload({ waitUntil: 'domcontentloaded' })
	if (legacy) await click(page.getByRole('link', { name: 'Download', exact: true }))
	else {
		await expect(download).toBeVisible()
		await page.goto(base + direct, { waitUntil: 'domcontentloaded' })
	}
	await expect(page).toHaveURL(base + direct)
	await expect(
		page.getByRole('heading', {
			name: legacy ? 'Download your exported Astering data' : 'Download archive',
			exact: true,
		}),
	).toBeVisible()
	await expect(download).toBeVisible()
	if (!legacy) {
		const stream = page.locator('.integral form input[type=checkbox]')
		if (await stream.count()) await stream.uncheck()
		const deniedDownload = await submit('download', download, 'not-the-password')
		await retryField(deniedDownload)
		assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1), false)
	}
	await capture('download')
	progress = 'download'
	const pending = page.waitForEvent('download')
	const result = await submit('download', download, password)
	assert.ok(result.ok())
	if (!legacy) assert.match(result.headers()['cache-control'] ?? '', /no-store/)
	const file = await pending
	assert.equal(file.suggestedFilename(), 'astering-export.zip')
	await file.saveAs(destination)
	assert.equal((await stat(destination)).size, archive.size)
	assert.deepEqual(
		writes,
		legacy ? ['request', 'request', 'download'] : ['request', 'request', 'download', 'download'],
	)
	assert.deepEqual(errors, [])
	console.log(
		'PASS',
		variant,
		engine,
		width,
		'exclusions, rejected password, export, direct link, name, byte size and exact submit counts',
	)
} catch (e) {
	// Do not include an authenticated request, password or bearer token in diagnostics.
	console.log(
		'FAIL',
		variant,
		engine,
		progress,
		e.name,
		e.stack
			?.split('\n')
			.filter((l) => l.includes('account-export.mjs:'))
			.join('\n'),
		errors,
		writes,
	)
	await capture('failure').catch(() => {})
	process.exitCode = 1
} finally {
	await context.close()
	await browser.close()
}
