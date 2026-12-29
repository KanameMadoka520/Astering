/** Run through browser_cutover_drive.py against its disposable loopback edge. */
import assert from 'node:assert/strict'
import { createInterface } from 'node:readline'
import { join } from 'node:path'
import { chromium, expect as playwrightExpect, request } from '@playwright/test'

const { LAB_ORIGIN: home, LAB_LOGIN, DRIVE_EVIDENCE: evidence, DRIVE_CUTOVER_MODE } = process.env
assert.ok(home === 'http://127.0.0.1:13456' && LAB_LOGIN && evidence && !process.env.DATABASE_URL)
const baseline = DRIVE_CUTOVER_MODE === 'baseline'
const expect = playwrightExpect.configure({ timeout: 12_000 })
const browser = await chromium.launch()
const context = await browser.newContext({
	locale: 'en-US',
	viewport: { width: 390, height: 844 },
	hasTouch: true,
	isMobile: true,
	serviceWorkers: 'block',
})
const api = await request.newContext({ baseURL: home + '/api/v2/' })
const lines = createInterface({ input: process.stdin, terminal: false })
const endpoint = '/api/v2/drive/files'
const browserCalls = []
const external = []
let phase
let legacy
let candidate
let dialog
let headers
let browserSID
const visibleReceipt = Promise.withResolvers()
const releaseResponse = Promise.withResolvers()
const afterRollback = new Map()
const fixture = (name, value) => ({
	name: `cutover-${name}.txt`,
	mimeType: 'text/plain',
	buffer: Buffer.from(value),
})
const old = fixture('legacy-unknown', 'Already stored by the .81 file handler.')
const first = fixture('confirmed', 'The user saw this receipt.')
const uncertain = fixture('unconfirmed', 'Stored by Rust before the response is lost.')
const waiting = fixture('queued', 'Queued behind the file with an uncertain result.')
const rejected = fixture('maintenance-rejected', 'Never reached the service while it was down.')

function isDrive(request, method) {
	const url = new URL(request.url())
	return url.origin === home && url.pathname === endpoint && request.method() === method
}
context.on('request', (request) => {
	if (isDrive(request, 'POST')) browserCalls.push(phase)
})
await context.route('**/*', (route) => {
	const url = new URL(route.request().url())
	if (url.origin === home) return route.continue()
	if (!['blob:', 'data:'].includes(url.protocol)) external.push(url.origin)
	return route.abort()
})
await context.routeWebSocket('**/*', (socket) => {
	if (new URL(socket.url()).host === new URL(home).host) socket.connectToServer()
	else {
		external.push('WebSocket')
		socket.close()
	}
})

const button = (where, name) => where.getByRole('button', { name, exact: true })
const shot = (page, name) => page.screenshot({ path: join(evidence, name + '.png'), animations: 'disabled' })
const item = (file) => dialog.locator('li').filter({ hasText: file.name })
const action = (name) => button(dialog, name)
const check = () => action('Check Drive for these files')
const repeat = (file) => button(item(file), 'Upload this file again anyway')
const retry = () => action('Retry files not uploaded')
function driveInput(page, old) {
	return page.locator((old ? '.drive-browser' : '.drive-ui.browser') + ' input[type=file]')
}
function pendingRead(page, status, file) {
	return page.waitForResponse(
		(response) =>
			isDrive(response.request(), 'GET') &&
			response.status() === status &&
			new URL(response.url()).searchParams.get('search') === file.name,
	)
}
async function unavailable(response) {
	assert.equal(response.status(), 503)
	assert.equal(response.headers()['cache-control'], 'no-store')
	assert.equal(response.headers()['retry-after'], '10')
	assert.match((await response.json()).message, /Check changes before trying again/)
}
async function files(file, trash = false) {
	const response = await api.get('drive/files', {
		headers,
		params: { search: file.name, trash },
		maxRedirects: 0,
	})
	assert.equal(response.status(), 200)
	return ((await response.json()).files ?? []).filter((item) => item.file.name === file.name)
}
async function original(file) {
	const [entry, ...rest] = await files(file)
	assert.ok(entry && !rest.length, `one original for ${file.name}`)
	const response = await api.get(`drive/files/${entry.file_id}/download`, { headers, maxRedirects: 0 })
	assert.equal(response.status(), 200)
	assert.deepEqual(await response.body(), file.buffer)
	return entry.file_id
}
async function changeLocation(file, action) {
	const [entry] = await files(file, action === 'restore')
	assert.equal(entry.file_id, afterRollback.get(file))
	const response = await api.patch(`drive/files/${entry.file_id}`, {
		headers,
		data: { action, revision: entry.revision },
		maxRedirects: 0,
	})
	assert.equal(response.status(), 200)
}
async function choose(payloads) {
	await driveInput(candidate).setInputFiles(payloads)
	dialog = candidate.getByRole('dialog', { name: 'Upload to Drive' })
	await expect(action('Start upload')).toBeVisible()
}
async function sameDocument() {
	assert.equal(await candidate.evaluate(() => window.cutoverDrive), 'original')
}
async function startup(page, ready) {
	const reload = page
		.getByRole('button', { name: /^(Reload (?:this )?page|重新加载(?:页面)?)$/ })
		.filter({ visible: true })
	await expect(ready.or(reload).first()).toBeVisible()
	if (await reload.isVisible()) await reload.tap()
	await expect(ready).toBeVisible()
}

async function run(step) {
	if (step === 'open-81') {
		const login = await api.post('login', { data: { username: 'mapper', password: LAB_LOGIN } })
		assert.equal(login.status(), 200)
		headers = { Authorization: 'Bearer ' + (await login.json()).token }
		const language = await api.patch('user/settings/general', {
			headers: { ...headers, 'content-type': 'application/merge-patch+json' },
			data: { language: 'en' },
		})
		assert.ok([200, 204, 304].includes(language.status()))
		legacy = await context.newPage()
		legacy.setDefaultTimeout(12_000)
		await legacy.goto(home + '/login')
		const username = legacy.locator('#username')
		await startup(legacy, username)
		await username.fill('mapper')
		await legacy.locator('input[type=password]').first().fill(LAB_LOGIN)
		const loggedIn = legacy.waitForResponse(
			(response) => new URL(response.url()).pathname === '/api/v2/login' && response.status() === 200,
		)
		await legacy.locator('.login-submit').tap()
		const { token } = await (await loggedIn).json()
		browserSID = JSON.parse(Buffer.from(token.split('.')[1], 'base64url')).sid
		assert.ok(browserSID)
		await expect(legacy.locator('input[type=password]')).toBeHidden()
		await legacy.goto(home + '/drive')
		await startup(legacy, legacy.locator('.drive-browser'))
		await legacy.route('**/api/v2/drive/files', async (route) => {
			if (!isDrive(route.request(), 'POST')) return route.continue()
			const upstream = await route.fetch({ maxRedirects: 0, maxRetries: 0 })
			assert.equal(upstream.status(), 200)
			return route.abort()
		})
		await driveInput(legacy, true).setInputFiles(old)
		await expect(legacy.locator('.drive-upload-failed')).toContainText(old.name)
		await expect(button(legacy, 'Retry failed files')).toBeVisible()
		afterRollback.set(old, await original(old))
		assert.deepEqual(browserCalls, ['open-81'])
		await shot(legacy, '390-legacy-committed-but-reported-failed')
		console.error('LEGACY: real commit, lost receipt, ordinary Retry failed files, one stored original')
	} else if (step === 'maintenance-1') {
		await unavailable(await api.get('info'))
	} else if (step === 'move-3') {
		candidate = await context.newPage()
		candidate.setDefaultTimeout(12_000)
		await candidate.goto(home + '/drive')
		await startup(candidate, candidate.locator('.drive-ui.browser'))
		await candidate.evaluate(() => (window.cutoverDrive = 'original'))
		let chain = 0
		await candidate.route('**/api/v2/drive/files', async (route) => {
			if (!isDrive(route.request(), 'POST') || ++chain !== 2) return route.continue()
			const upstream = await route.fetch({ maxRedirects: 0, maxRetries: 0 })
			assert.equal(upstream.status(), 200)
			visibleReceipt.resolve((await upstream.json()).file_id)
			await releaseResponse.promise
			return route.abort()
		})
		await choose([first, uncertain, waiting])
		await action('Start upload').tap()
		const uploaded = await visibleReceipt.promise
		afterRollback.set(first, await original(first))
		afterRollback.set(uncertain, await original(uncertain))
		assert.equal(afterRollback.get(uncertain), uploaded)
		assert.deepEqual(await files(waiting), [])
		assert.deepEqual(browserCalls, ['open-81', 'move-3', 'move-3'])
	} else if (step === 'maintenance-2') {
		await unavailable(await api.get('info'))
		const third = baseline
			? candidate.waitForResponse((response) => isDrive(response.request(), 'POST'))
			: undefined
		releaseResponse.resolve()
		await expect(action('Done')).toBeVisible()
		await expect(dialog.getByRole('status').first()).toHaveText('Confirmed uploads 1 / 3')
		await expect(item(uncertain)).toContainText('No reliable receipt')
		await sameDocument()
		if (baseline) {
			await unavailable(await third)
			await expect(item(waiting)).toContainText('No reliable receipt')
			await expect(check()).toHaveCount(0)
			await expect(retry()).toHaveCount(0)
			assert.deepEqual(browserCalls, ['open-81', 'move-3', 'move-3', 'maintenance-2'])
			await shot(candidate, '390-candidate-baseline-all-remaining-unknown')
			console.error(
				'BASELINE: continued POST during maintenance, neither unknown row can be checked or retried in place',
			)
		} else {
			await expect(item(waiting)).toContainText('Not uploaded')
			await expect(retry()).toBeVisible()
			await expect(repeat(uncertain)).toHaveCount(0)
			const [response] = await Promise.all([pendingRead(candidate, 503, uncertain), check().tap()])
			await unavailable(response)
			await expect(dialog.getByRole('alert')).toBeVisible()
			await expect(repeat(uncertain)).toHaveCount(0)
			assert.deepEqual(browserCalls, ['open-81', 'move-3', 'move-3'])
			await shot(candidate, '390-candidate-batch-paused-during-maintenance')
		}
	} else if (step === 'back-81') {
		for (const [file, id] of afterRollback) assert.equal(await original(file), id)
		assert.deepEqual(await files(waiting), [])
		if (baseline) {
			await action('Done').tap()
			await choose(uncertain)
			const result = candidate.waitForResponse((response) => isDrive(response.request(), 'POST'))
			await action('Start upload').tap()
			assert.equal((await result).status(), 200)
			await expect(dialog.getByRole('status')).toHaveText('Uploaded 1 / 1')
			assert.equal((await files(uncertain)).length, 2)
			console.error('BASELINE: reopening the uploader for the same local file adds a second copy')
			return
		}
		await sameDocument()
		await Promise.all([pendingRead(candidate, 200, uncertain), check().tap()])
		await expect(item(uncertain)).toContainText('Drive files with this name and size')
		await expect(item(uncertain)).toContainText('These matches do not confirm this upload.')
		await expect(item(uncertain)).toContainText('#' + afterRollback.get(uncertain))
		await expect(repeat(uncertain)).toBeVisible()
		await shot(candidate, '390-candidate-matching-file-still-unconfirmed')
		const [inspected] = await Promise.all([
			candidate.waitForEvent('popup'),
			item(uncertain)
				.getByRole('link', { name: `Open file #${afterRollback.get(uncertain)} in a new tab` })
				.tap(),
		])
		await startup(inspected, inspected.locator('.drive-browser'))
		await expect(inspected.getByText(uncertain.name, { exact: true }).first()).toBeVisible()
		await inspected.close()
		await sameDocument()
		await changeLocation(uncertain, 'trash')
		await check().tap()
		await expect(
			item(uncertain).getByRole('link', {
				name: `Open Trash in a new tab to check file #${afterRollback.get(uncertain)}`,
			}),
		).toHaveAttribute('href', '/drive?show=trash')
		await changeLocation(uncertain, 'restore')
		const posted = candidate.waitForResponse((response) => isDrive(response.request(), 'POST'))
		await retry().tap()
		assert.equal((await posted).status(), 200)
		await expect(dialog.getByRole('status').first()).toHaveText('Confirmed uploads 2 / 3')
		afterRollback.set(waiting, await original(waiting))
		await action('Done').tap()
		await choose(uncertain)
		await action('Start upload').tap()
		await expect(item(uncertain)).toContainText('An earlier upload of this file needs checking.')
		await expect(repeat(uncertain)).toHaveCount(0)
		await action('Done').tap()
		await choose(rejected)
		assert.deepEqual(browserCalls, ['open-81', 'move-3', 'move-3', 'back-81'])
	} else if (step === 'maintenance-3') {
		const result = candidate.waitForResponse((response) => isDrive(response.request(), 'POST'))
		await action('Start upload').tap()
		await unavailable(await result)
		await expect(item(rejected)).toContainText('No reliable receipt')
		await expect(repeat(rejected)).toHaveCount(0)
		await expect(retry()).toHaveCount(0)
	} else if (step === 'resume-81') {
		await sameDocument()
		assert.deepEqual(await files(rejected), [])
		await Promise.all([pendingRead(candidate, 200, rejected), check().tap()])
		await expect(item(rejected)).toContainText(
			'No Drive files in the checked results match this name and size.',
		)
		assert.deepEqual(browserCalls, ['open-81', 'move-3', 'move-3', 'back-81', 'maintenance-3'])
		await shot(candidate, '390-candidate-no-match-before-manual-retry')
		const result = candidate.waitForResponse((response) => isDrive(response.request(), 'POST'))
		await repeat(rejected).tap()
		assert.equal((await result).status(), 200)
		await expect(dialog.getByRole('status')).toHaveText('Uploaded 1 / 1')
		afterRollback.set(rejected, await original(rejected))
		for (const [file, id] of afterRollback) assert.equal(await original(file), id)
		assert.deepEqual(browserCalls, ['open-81', 'move-3', 'move-3', 'back-81', 'maintenance-3', 'resume-81'])
		await shot(candidate, '390-candidate-manual-retry-confirmed')
		console.error('PASS no automatic replay, no extra originals, same-document manual retry after true 503')
	} else {
		assert.equal(step, 'permission-3')
		await action('Done').tap()
		await choose(uncertain)
		await action('Start upload').tap()
		await expect(item(uncertain)).toContainText('An earlier upload of this file needs checking.')
		assert.equal(
			(await api.delete('user/sessions/' + encodeURIComponent(browserSID), { headers })).status(),
			204,
		)
		// If the live session event has not arrived, the owner-scoped check
		// must still go through the real authorization and renewal path.
		await candidate.evaluate(() => {
			;[...document.querySelectorAll('button')]
				.find((button) => button.textContent.trim() === 'Check Drive for these files')
				?.click()
		})
		const username = candidate.locator('input[autocomplete=username]')
		await expect(username).toBeVisible({ timeout: 35_000 })
		await expect(dialog).toHaveCount(0)
		await username.fill('visitor')
		await candidate.locator('#password').fill(LAB_LOGIN)
		await candidate.locator('button[type=submit]').tap()
		await expect(username).toBeHidden()
		const restricted = pendingRead(candidate, 200, uncertain)
		await candidate.goto(home + '/drive?search=' + encodeURIComponent(uncertain.name))
		await startup(candidate, candidate.locator('.drive-ui.browser'))
		assert.deepEqual((await (await restricted).json()).files ?? [], [])
		await expect(dialog).toHaveCount(0)
		await expect(candidate.getByText(uncertain.name, { exact: true })).toHaveCount(0)
		assert.equal(await original(uncertain), afterRollback.get(uncertain))
		assert.deepEqual(browserCalls, ['open-81', 'move-3', 'move-3', 'back-81', 'maintenance-3', 'resume-81'])
		await shot(candidate, '390-candidate-revoked-selection-not-reused')
		console.error('PASS actual session revocation and second account cannot reuse the prior selection')
	}
	assert.deepEqual(external, [])
}

try {
	for await (const step of lines) {
		phase = step
		console.error(`Drive phase ${step}`)
		await run(step)
		console.log('ok')
		if ((baseline && step === 'back-81') || step === 'permission-3') break
	}
} catch (error) {
	const page = candidate ?? legacy
	if (page) await shot(page, '390-failure-' + phase).catch(() => undefined)
	throw error
} finally {
	releaseResponse.resolve()
	lines.close()
	await api.dispose()
	await browser.close()
}
