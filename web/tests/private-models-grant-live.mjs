import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { chromium, expect, firefox, webkit } from '@playwright/test'

const { base, password, output, engine, width, sample } = JSON.parse(readFileSync(0, 'utf-8'))
assert.match(base, /^http:\/\/127\.0\.0\.1:[0-9]+$/)
const browser = await { chromium, firefox, webkit }[engine].launch({
	executablePath: process.env.BROWSER_PATH,
})
const changes = []
const mistakes = []
let liveReady = false
let subscribed = false
const path = '/user/settings/ai?tab=transcription'

async function login(username) {
	const context = await browser.newContext({ viewport: { width, height: 780 }, serviceWorkers: 'block' })
	await context.route('**/*', (route) => {
		if (new URL(route.request().url()).origin === base) return route.continue()
		mistakes.push('external request')
		return route.abort()
	})
	await context.routeWebSocket(
		(url) => url.host !== new URL(base).host,
		(socket) => {
			mistakes.push('external socket')
			void socket.close()
		},
	)
	const page = await context.newPage()
	page.setDefaultTimeout(13_000)
	page.on('pageerror', (err) => mistakes.push(err.name))
	page.on('websocket', (socket) => {
		if (new URL(socket.url()).pathname !== '/api/v2/ws') return
		socket.on('framesent', ({ payload }) => {
			if (username !== 'reader' || typeof payload !== 'string') return
			const message = JSON.parse(payload)
			if (message.action === 'subscribe' && message.event === 'ai.connections.changed') subscribed = true
		})
		socket.on('framereceived', ({ payload }) => {
			if (username !== 'reader' || typeof payload !== 'string') return
			const event = JSON.parse(payload)
			if (event.action === 'auth.success') {
				liveReady = true
				if (event.subscribed?.includes('ai.connections.changed')) subscribed = true
			}
			if (event.event === 'ai.connections.changed') changes.push(username)
		})
	})
	await page.goto(base + path, { waitUntil: 'domcontentloaded' })
	const settings = page.waitForRequest(
		(req) => req.url().endsWith('/api/v2/ai/settings') && req.method() === 'GET',
	)
	await page.locator('input[autocomplete=username]').fill(username)
	await page.locator('#password').fill(password)
	await page.locator('button[type=submit]').click()
	await expect(page.locator('[data-default-role=transcription]')).toBeVisible()
	const bearer = await (await settings).headerValue('authorization')
	assert.ok(bearer?.startsWith('Bearer '))
	return { page, context, bearer }
}

try {
	const owner = await login('mapper')
	const reader = await login('reader')
	await expect.poll(() => liveReady && subscribed, { timeout: 12_000 }).toBe(true)
	const clientStart = await reader.page.evaluate(() => performance.timeOrigin)
	const provider = owner.page.locator('[data-arona-connection=file]')
	const dialog = owner.page.locator('dialog[open]')
	await provider.locator('[data-share]').click()
	await dialog.locator('input[type=search]').fill('reader')
	const account = dialog.locator('.ar-recipient').filter({ hasText: '@reader' })
	await account.locator('input[type=checkbox]').check()
	const duration = dialog.getByLabel('Duration')
	await expect(duration).toHaveValue('30')
	await duration.selectOption('0')
	await dialog.locator('[data-review-share]').click()
	await dialog.locator('[data-confirm-share]').click()
	await expect(account.locator('[data-revoke]')).toBeVisible()
	await expect.poll(() => changes.length).toBeGreaterThan(0)
	const grant = reader.page.locator('.ar-shared')
	await expect(grant).toContainText('Ridge · Voice')
	await expect(grant).toContainText('@mapper')
	await expect(grant).toContainText('Until revoked')
	await expect(grant).toContainText('Interactive only')
	await expect(grant).not.toContainText('.invalid')
	await expect(grant.locator('[data-share]')).toHaveCount(0)
	const choose = grant.getByRole('button')
	await choose.click()
	await expect(choose).toHaveAttribute('aria-pressed', 'true')
	const selection = reader.page.locator('[data-default-role=transcription]')
	const id = await selection.inputValue()
	assert.ok(id.startsWith('shared-'))

	async function speech() {
		return reader.context.request.post(base + '/api/v2/ai/transcribe', {
			headers: { Authorization: reader.bearer },
			maxRedirects: 0,
			data: { ...sample, connection_id: id, cleanup: false },
		})
	}
	const allowed = await speech()
	assert.equal(allowed.status(), 200)
	const given = await allowed.json()
	assert.equal(given.text, 'test input')
	assert.ok(given.endpoint.startsWith('shared:'))

	const opening = reader.page.locator('[data-arona-connection=reader-voice]')
	await opening.locator('[data-edit]').click()
	const personal = reader.page.locator('dialog[open]')
	const field = personal.locator('input[name=name]')
	await field.fill('Unfinished personal speech')
	const before = changes.length
	await account.locator('[data-revoke]').click()
	const revoked = owner.page.waitForResponse(
		(response) =>
			response.url().includes('/api/v2/ai/connection-shares/') && response.request().method() === 'DELETE',
	)
	await dialog.locator('[data-confirm-share]').click()
	assert.equal((await revoked).status(), 204)
	await expect.poll(() => changes.length).toBeGreaterThan(before)
	await expect(field).toHaveValue('Unfinished personal speech')
	const denied = await speech()
	assert.equal(denied.status(), 400)
	assert.ok(!(await denied.text()).includes('test input'))
	await personal.locator('[data-connection-save]').click()
	await expect(personal).toHaveCount(0)
	await expect(opening).toContainText('Unfinished personal speech')
	await expect(grant).toHaveCount(0)
	await expect(selection.locator('option:disabled')).toContainText('Unavailable · choose again')
	await selection.selectOption('reader-voice')
	await expect(selection).toHaveValue('reader-voice')
	await expect(selection.locator('option:disabled')).toHaveCount(0)
	assert.equal(await reader.page.evaluate(() => performance.timeOrigin), clientStart)
	await reader.page.screenshot({ path: `${output}/provider-revoked-${width}.png`, animations: 'disabled' })

	await dialog.getByRole('button', { name: 'Close', exact: true }).last().click()
	await provider.locator('[data-test-connection]').click()
	const runTest = dialog.locator('[data-test-now]')
	await expect(runTest).toBeDisabled()
	const file = dialog.locator('[data-speech-file]')
	await file.setInputFiles({
		name: sample.filename,
		mimeType: 'audio/wav',
		buffer: Buffer.from(sample.audio, 'base64'),
	})
	await runTest.click()
	await expect(dialog.locator('[data-check-result]')).toContainText('test input')
	await file.setInputFiles({
		name: 'next.wav',
		mimeType: 'audio/wav',
		buffer: Buffer.from(sample.audio, 'base64'),
	})
	await expect(dialog.locator('[data-check-result]')).toHaveCount(0)
	await dialog.getByRole('button', { name: 'Close', exact: true }).last().click()
	await provider.locator('[data-edit]').click()
	await dialog.getByLabel('Disable and clear matching defaults').check()
	await dialog.locator('[data-connection-save]').click()
	await expect(dialog).toHaveCount(0)
	await expect(owner.page.locator('[data-default-role=transcription]')).toHaveValue('')
	console.log(
		'PASS provider diagnostics sent only selected synthetic file, second file cleared result, disable cleared default',
	)
	assert.deepEqual(mistakes, [])
	console.log(
		'PASS private speech once, grant and revoke on real websocket, stale use rejected, personal draft and fallback retained',
		engine,
		width,
	)
} finally {
	await browser.close()
}
