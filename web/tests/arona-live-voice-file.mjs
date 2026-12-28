import assert from 'node:assert/strict'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { expect } from '@playwright/test'
import { api, base, browser, chats, engine, english, evidence, login, sameOrigin, users } from './arona-flow-lab.mjs'

const mobile = engine === 'webkit'
const width = mobile ? 320 : 1440
const context = await browser.newContext({
	baseURL: base, locale: 'en', viewport: { width, height: 900 },
	isMobile: mobile, hasTouch: mobile, serviceWorkers: 'block',
})
const page = await context.newPage()
const mode = process.env.ARONA_PRIVATE_MODE
assert.ok(mode?.endsWith('/peer/mode'))
const issues = []
const transcript = 'Recorded raw phrase.'
const improved = 'Edited recording transcript.'
const composer = page.locator('.ar-composer textarea')
const panel = page.locator('.voice-unit')
const voice = page.locator('.ar-composer .dictation-control')
const settings = panel.getByRole('button', { name: 'Voice settings', exact: true })
const tidy = panel.locator('[data-auto-cleanup]')
const report = page.locator('[data-tidy-status]')
const speechPath = api + '/ai/transcribe'
const tidyPath = api + '/ai/cleanup'
const messageWrites = []
const speechRequests = []
const tidyRequests = []
let liveConnections = 0
page.setDefaultTimeout(13_000)
page.on('pageerror', (error) => issues.push(error.name))
page.on('websocket', (socket) => {
	if (/\/(speech|transcription|navigation)\//.test(new URL(socket.url()).pathname)) liveConnections++
})
page.on('request', (request) => {
	if (request.method() !== 'POST') return
	const path = new URL(request.url()).pathname
	if (path === speechPath) speechRequests.push(request.postDataJSON())
	if (path === tidyPath) tidyRequests.push(request.postDataJSON())
	if (path.startsWith(chats + '/') && path.endsWith('/messages')) messageWrites.push(request.postDataJSON())
})

// A protocol fixture, with no identifiable recording content.
function wav() {
	const frames = 6400
	const rate = 16000
	const bytes = Buffer.alloc(44 + frames * 2)
	bytes.write('RIFF', 0)
	bytes.writeUInt32LE(bytes.length - 8, 4)
	bytes.write('WAVEfmt ', 8)
	bytes.writeUInt32LE(16, 16)
	bytes.writeUInt16LE(1, 20)
	bytes.writeUInt16LE(1, 22)
	bytes.writeUInt32LE(rate, 24)
	bytes.writeUInt32LE(rate * 2, 28)
	bytes.writeUInt16LE(2, 32)
	bytes.writeUInt16LE(16, 34)
	bytes.write('data', 36)
	bytes.writeUInt32LE(frames * 2, 40)
	for (let frame = 0; frame < frames; frame++) bytes.writeInt16LE(40 * (frame % 25) - 480, 44 + frame * 2)
	return bytes
}

const audio = wav()
const responseFrom = (path) => page.waitForResponse((response) => response.url() === base + path
	&& response.request().method() === 'POST')
async function options() {
	if (!(await panel.isVisible())) await voice.click()
	await expect(settings).toBeEnabled()
	if ((await settings.getAttribute('aria-expanded')) !== 'true') await settings.click()
	await expect(panel.getByRole('combobox', { name: 'Speech recognition' }).locator('option:checked'))
		.toContainText('Isolated audio file model')
}
async function upload(state) {
	await writeFile(mode, state)
	const recognized = responseFrom(speechPath)
	const chooser = page.waitForEvent('filechooser')
	await panel.getByRole('button', { name: 'Transcribe an audio file', exact: true }).click()
	await (await chooser).setFiles({ name: 'local-labelled-sample.wav', mimeType: 'audio/wav', buffer: audio })
	assert.equal((await recognized).status(), 200)
	await expect(panel.getByText('Draft ready, not sent.', { exact: false })).toBeVisible()
}

try {
	await sameOrigin(context, issues)
	await english(page, users[0].uid)
	await page.addInitScript(() => {
		window.fixtureMicrophoneRequests = 0
		Object.defineProperty(navigator.mediaDevices, 'getUserMedia', {
			value: () => {
				window.fixtureMicrophoneRequests++
				return Promise.reject(new DOMException('Laboratory microphone blocked', 'NotAllowedError'))
			},
		})
	})
	const headers = await login(context, users[0])
	const created = await context.request.post(chats, { headers, data: { title: 'The other chat' } })
	assert.equal(created.status(), 201)
	const { id: otherId } = await created.json()
	assert.ok(otherId)
	await page.goto(base + '/ai')
	const form = page.locator('input[autocomplete=username]')
	await form.or(composer).first().waitFor()
	if (await form.isVisible()) {
		await form.fill(users[0].username)
		await page.locator('#password').fill(users[0].password)
		await page.locator('button[type=submit]').click()
	}

	await composer.fill('Draft before file upload.')
	await options()
	await expect(tidy).not.toBeChecked()
	await upload('no-cleanup')
	await expect(composer).toHaveValue(`Draft before file upload. ${transcript}`)
	assert.equal(tidyRequests.length, 0)
	assert.equal(messageWrites.length, 0)

	await composer.fill('Keep the original introduction.')
	await options()
	await tidy.check()
	const firstCleanup = responseFrom(tidyPath)
	await upload('hold-cleanup')
	await expect(composer).toHaveValue(`Keep the original introduction. ${transcript}`)
	await expect(report).toContainText('Tidying up. You can still edit or send.')
	await expect.poll(() => tidyRequests.length).toBe(1)
	await page.screenshot({ path: join(evidence, 'voice-file-first-raw.png') })
	await writeFile(mode, 'release-hold-cleanup')
	assert.equal((await firstCleanup).status(), 200)
	await expect(composer).toHaveValue(`Keep the original introduction. ${improved}`)
	await report.getByRole('button', { name: 'Undo', exact: true }).click()
	await expect(composer).toHaveValue(`Keep the original introduction. ${transcript}`)

	await composer.fill('My new draft.')
	await options()
	await expect(tidy).toBeChecked()
	const secondCleanup = responseFrom(tidyPath)
	await upload('hold-edited')
	await expect(composer).toHaveValue(`My new draft. ${transcript}`)
	await expect.poll(() => tidyRequests.length).toBe(2)
	await composer.fill('I edited this while the model was working.')
	await writeFile(mode, 'release-hold-edited')
	assert.equal((await secondCleanup).status(), 200)
	await expect(report).toContainText('Your edits are safe. Expand to copy the suggestion.')
	await report.getByText('View suggestion', { exact: true }).click()
	await expect(report.getByRole('textbox', { name: 'Suggested text' })).toHaveValue(improved)
	await expect(composer).toHaveValue('I edited this while the model was working.')
	await page.screenshot({ path: join(evidence, 'voice-file-late-suggestion.png') })

	await composer.fill('Keep the raw result.')
	await options()
	const rejected = responseFrom(tidyPath)
	await upload('fail-cleanup')
	assert.ok((await rejected).status() >= 400, 'the real cleanup endpoint should report the failed upstream')
	await expect(report).toContainText('Could not finish. Original text kept.')
	await expect(composer).toHaveValue(`Keep the raw result. ${transcript}`)
	assert.equal(messageWrites.length, 0)
	assert.equal(liveConnections, 0)
	assert.equal(await page.evaluate(() => window.fixtureMicrophoneRequests), 0)
	assert.equal(speechRequests.length, 4)
	for (const request of speechRequests) {
		assert.equal(request.filename, 'recording.wav')
		assert.equal(request.connection_id, 'arona-file-speech')
		assert.equal(request.cleanup, false)
		assert.deepEqual(Buffer.from(request.audio, 'base64'), audio)
	}
	assert.deepEqual(tidyRequests, Array.from({ length: 3 }, () => ({ text: transcript, expected_id: 'arona-fixture' })))
	await page.screenshot({ path: join(evidence, 'voice-file-cleanup-error.png') })
	const sent = `Keep the raw result. ${transcript} I added this by hand.`
	await composer.fill(sent)
	await page.getByRole('button', { name: 'Send', exact: true }).click()
	await expect(page.getByText('I received the edited transcript.', { exact: true })).toBeVisible()
	assert.deepEqual(messageWrites.map(({ message }) => message), [sent])
	console.log('PASS actual WAV upload avoids microphone and filename sharing; cleanup respects opt-in, edits and failure; explicit send once', engine, width)

	// Forward the genuine cleanup request independently so the fixture can return
	// a real reply even after the browser aborts the request for the old composer.
	const originalId = new URL(page.url()).searchParams.get('chat')
	assert.ok(originalId)
	assert.notEqual(otherId, originalId)
	let lateStatus
	let browserDelivery = false
	let documentNavigations = 0
	page.on('request', (request) => {
		if (request.isNavigationRequest() && request.frame() === page.mainFrame()) documentNavigations++
	})
	await page.route(base + tidyPath, async (route) => {
		const response = await route.fetch().catch(() => undefined)
		lateStatus = response?.status() ?? 0
		if (!response) return
		// Browser-specific cancellation can either reject this fulfillment or
		// discard it after it has already been accepted by Playwright.
		await route.fulfill({ response }).catch(() => {})
		browserDelivery = true
	}, { times: 1 })
	async function selectChat(id) {
		const row = page.locator(`.ar-entry a[href*="${id}"]`)
		const directory = page.getByRole('complementary', { name: 'Conversations', exact: true })
		if (!(await directory.isVisible())) await page.getByRole('button', { name: 'Conversation history', exact: true }).click()
		await row.click()
		await expect.poll(() => new URL(page.url()).searchParams.get('chat')).toBe(id)
	}
	await composer.fill('Draft in the first chat.')
	await options()
	await tidy.check()
	await upload('hold-switch')
	await expect(report).toContainText('Tidying up. You can still edit or send.')
	await expect.poll(() => tidyRequests.length).toBe(4)
	await expect(composer).toHaveValue(`Draft in the first chat. ${transcript}`)
	await panel.getByRole('button', { name: 'Close voice panel', exact: true }).click()
	await expect(report).toContainText('Tidying up. You can still edit or send.')
	await selectChat(otherId)
	await expect(composer).toHaveValue('')
	await composer.fill('This belongs only to the other chat.')
	assert.equal(lateStatus, undefined)
	await writeFile(mode, 'release-hold-switch')
	await expect.poll(() => lateStatus).toBe(200)
	await expect.poll(() => browserDelivery).toBe(true)
	await expect(report).toHaveCount(0)
	await expect(composer).toHaveValue('This belongs only to the other chat.')
	await page.screenshot({ path: join(evidence, 'voice-file-switched-chat.png') })
	await selectChat(originalId)
	await expect(composer).toHaveValue(`Draft in the first chat. ${transcript}`)
	await expect(report).toHaveCount(0)
	await selectChat(otherId)
	await expect(composer).toHaveValue('This belongs only to the other chat.')
	assert.equal(documentNavigations, 0)
	assert.equal(messageWrites.length, 1)
	assert.deepEqual(issues, [])
	console.log('PASS real late cleanup cannot change either draft after switching conversations in the same page', engine, width)
} catch (error) {
	await page.screenshot({ path: join(evidence, 'voice-file-failure.png') }).catch(() => {})
	throw error
} finally {
	await writeFile(mode, 'stop')
	await browser.close()
}
