import assert from 'node:assert/strict'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { expect as baseExpect } from '@playwright/test'
import { microphone } from './arona-voice-rig.mjs'
import { api, base, browser, chats, engine, english, evidence, login, sameOrigin, users } from './arona-flow-lab.mjs'

const expect = baseExpect.configure({ timeout: 12_000 })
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
const faults = []
const writes = []
const speech = []
const cleanup = []
const speechPath = api + '/ai/transcribe'
const cleanupPath = api + '/ai/cleanup'
const composer = page.locator('.ar-composer textarea')
const voice = page.getByRole('button', { name: 'Dictate', exact: true })
const panel = page.getByRole('dialog', { name: 'Dictation', exact: true })
const start = panel.getByRole('button', { name: 'Start recording', exact: true })
const stop = panel.getByRole('button', { name: 'Stop and transcribe', exact: true })
const settings = panel.getByRole('button', { name: 'Voice settings', exact: true })
const close = panel.getByRole('button', { name: 'Close voice panel', exact: true })
const alert = panel.getByRole('alert')
const report = page.locator('[data-tidy-status]')
const transcript = 'Recorded raw phrase.'
const improved = 'Edited recording transcript.'
const responseFrom = (path) => page.waitForResponse((response) =>
	response.url() === base + path && response.request().method() === 'POST')
const tracks = () => page.evaluate(() => window.recordingRig.tracks.map((track) => track.readyState))
let liveConnections = 0
page.setDefaultTimeout(13_000)
page.on('pageerror', (error) => issues.push(error.name))
page.on('websocket', (socket) => {
	if (new URL(socket.url()).pathname === api + '/ai/speech/live') liveConnections++
})
page.on('request', (request) => {
	if (request.method() !== 'POST') return
	const path = new URL(request.url()).pathname
	if (path === speechPath) {
		const { filename, connection_id, cleanup, audio } = request.postDataJSON()
		speech.push({ filename, connection_id, cleanup, wave: Buffer.from(audio, 'base64').subarray(0, 4).toString() })
	}
	if (path === cleanupPath) cleanup.push(request.postDataJSON())
	if (path.startsWith(chats + '/') && path.endsWith('/messages')) writes.push(request.postDataJSON().message)
})

async function loginForm() {
	const form = page.locator('input[autocomplete=username]')
	await form.or(composer).first().waitFor()
	if (await form.isVisible()) {
		await form.fill(users[0].username)
		await page.locator('#password').fill(users[0].password)
		await page.locator('button[type=submit]').click()
	}
	await expect(composer).toBeVisible()
}

async function startRecording() {
	if (!(await panel.isVisible())) await voice.click()
	await (mobile ? start.tap() : start.click())
	await expect(panel.getByRole('status')).toContainText('Ready')
}

async function record(state) {
	await writeFile(mode, state)
	const recognized = responseFrom(speechPath)
	await startRecording()
	await page.evaluate(() => window.recordingRig.play())
	await expect(panel.getByRole('status')).toContainText('Listening')
	await stop.click()
	assert.equal((await recognized).status(), 200)
	await expect(panel.getByText('Added to your draft, not sent.', { exact: false })).toBeVisible()
	await expect.poll(tracks).toEqual((await tracks()).map(() => 'ended'))
}

try {
	await sameOrigin(context, issues)
	await english(page, users[0].uid)
	const headers = await login(context, users[0])
	const created = await context.request.post(chats, { headers, data: { title: 'Recorded dictation' } })
	assert.equal(created.status(), 201)
	const { id } = await created.json()
	await microphone(page, engine)
	await page.goto(base + '/ai?chat=' + id)
	await loginForm()
	await composer.fill('Keep my draft.')
	await voice.click()
	await expect(settings).toBeEnabled()
	await settings.click()
	await expect(panel.getByRole('combobox', { name: 'Speech recognition' }).locator('option:checked'))
		.toContainText('Isolated audio file model')
	await settings.click()
	await panel.getByRole('button', { name: 'Manual stop', exact: true }).click()
	for (const [kind, hint] of [
		['NotFoundError', /No microphone was found/],
		['NotReadableError', /The microphone could not start/],
		['NotAllowedError', /Allow microphone access/],
	]) {
		await page.evaluate((kind) => { window.recordingRig.fault = kind }, kind)
		await (mobile ? start.tap() : start.click())
		await expect(alert).toBeVisible()
		const actual = await alert.textContent()
		if (!hint.test(actual)) faults.push([kind, actual])
		await expect(composer).toHaveValue('Keep my draft.')
		assert.deepEqual(await tracks(), [])
		assert.equal(speech.length, 0)
	}
	await page.evaluate(() => { window.recordingRig.fault = '' })
	await startRecording()
	await page.evaluate(() => window.recordingRig.disconnect())
	await expect(alert).toContainText('input was interrupted')
	await expect(composer).toHaveValue('Keep my draft.')
	await expect.poll(tracks).toEqual(['ended'])
	assert.equal(speech.length, 0)

	await record('record-recovery')
	await expect(composer).toHaveValue('Keep my draft. ' + transcript)
	await expect(alert).toHaveCount(0)
	assert.equal(writes.length, 0)
	assert.equal(cleanup.length, 0)
	await page.screenshot({ path: join(evidence, 'recorded-dictation-device-recovery.png') })
	console.log('PASS browser audio device loss stopped capture and retry sent real PCM without changing the existing draft')

	await composer.fill('Before cleanup.')
	await writeFile(mode, 'record-edit')
	await settings.click()
	await panel.getByRole('button', { name: 'Tidy the entire draft', exact: true }).click()
	await expect(composer).toHaveValue('Before cleanup.')
	await expect(report).toContainText('Tidying up. You can still edit or send.')
	await expect.poll(() => cleanup.length).toBe(1)
	await close.click()
	await composer.fill('My newer draft from the keyboard.')
	const edited = responseFrom(cleanupPath)
	await writeFile(mode, 'release-record-edit')
	assert.equal((await edited).status(), 200)
	await expect(report).toContainText('Your edits are safe. Expand to copy the suggestion.')
	await report.getByText('View suggestion', { exact: true }).click()
	await expect(report.getByRole('textbox', { name: 'Suggested text' })).toHaveValue(improved)
	await expect(composer).toHaveValue('My newer draft from the keyboard.')
	await page.screenshot({ path: join(evidence, 'recorded-dictation-late-suggestion.png') })

	await composer.fill('')
	await voice.click()
	await expect(settings).toBeEnabled()
	await settings.click()
	await panel.locator('[data-auto-cleanup]').check()
	let lateStatus
	await page.route(base + cleanupPath, async (route) => {
		const response = await route.fetch().catch(() => undefined)
		lateStatus = response?.status() ?? 0
		if (response) await route.fulfill({ response }).catch(() => {})
	}, { times: 1 })
	await record('record-send')
	await expect(composer).toHaveValue(transcript)
	await expect(report).toContainText('Tidying up. You can still edit or send.')
	await expect.poll(() => cleanup.length).toBe(2)
	await close.click()
	const sent = transcript + ' Keep my additional instruction.'
	await composer.fill(sent)
	await page.getByRole('button', { name: 'Send', exact: true }).click()
	await expect(page.getByText('The original instructions were delivered.', { exact: true })).toBeVisible()
	assert.equal(lateStatus, undefined)
	await writeFile(mode, 'release-record-send')
	await expect.poll(() => lateStatus).toBe(200)
	await expect(composer).toHaveValue('')
	await expect(report).toHaveCount(0)
	assert.deepEqual(writes, [sent])
	assert.deepEqual(speech, Array.from({ length: 2 }, () => ({
		filename: 'command.wav', connection_id: 'arona-file-speech', cleanup: false, wave: 'RIFF',
	})))
	assert.deepEqual(cleanup, [
		{ text: 'Before cleanup.', expected_id: 'arona-fixture' },
		{ text: transcript, expected_id: 'arona-fixture' },
	])
	assert.equal(liveConnections, 0)
	assert.deepEqual(issues, [])
	const stored = await context.request.get(chats + '/' + id, { headers })
	assert.equal(stored.status(), 200)
	const saved = (await stored.json()).turns
	assert.deepEqual(saved.map(({ prompt, status }) => ({ prompt, status })), [{ prompt: sent, status: 'completed' }])
	console.log('PASS real recorded fallback and delayed cleanup preserve user edits, and explicit send saves one original transcript', engine, width)
	assert.deepEqual(faults, [], 'each browser microphone failure needs its own actionable status')
} catch (error) {
	console.error('Synthetic microphone calls:', await page.evaluate(() => window.recordingRig?.requested))
	await page.screenshot({ path: join(evidence, 'recorded-dictation-failure.png') }).catch(() => {})
	throw error
} finally {
	await writeFile(mode, 'stop')
	await browser.close()
}
