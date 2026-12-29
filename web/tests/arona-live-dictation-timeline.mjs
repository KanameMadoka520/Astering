import assert from 'node:assert/strict'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { expect as baseExpect } from '@playwright/test'
import { microphone } from './arona-voice-rig.mjs'
import {
	api,
	base,
	browser,
	chats,
	engine,
	english,
	evidence,
	login,
	sameOrigin,
	users,
} from './arona-flow-lab.mjs'

const expect = baseExpect.configure({ timeout: 12_000 })
const width = engine === 'webkit' ? 390 : 320
const context = await browser.newContext({
	baseURL: base,
	locale: 'en',
	viewport: { width, height: 760 },
	isMobile: true,
	hasTouch: true,
	serviceWorkers: 'block',
})
const page = await context.newPage()
const recognizer = process.env.ARONA_SPEECH_MODE
assert.ok(recognizer?.endsWith('/speech/peer/mode'))
const issues = []
const writes = []
const button = (parent, name) => parent.getByRole('button', { name, exact: true })
const panel = page.getByRole('dialog', { name: 'Dictation', exact: true })
const caption = panel.locator('.v-heard')
const status = panel.getByRole('status')
const settings = button(panel, 'Voice settings')
const input = page.locator('#main-content .ar-composer textarea')
const username = page.locator('input[autocomplete=username]')
const once = '星图 meeting'
const original = 'Keep the typed notes.'
const edited = original + ' New text while the result is pending.'
const stats = () =>
	page.evaluate(() => ({
		tracks: window.recordingRig.tracks.map((track) => track.readyState),
		sessions: window.dictationSockets,
	}))
page.setDefaultTimeout(13_000)
page.on('pageerror', (error) => issues.push(error.name))
page.on('request', (request) => {
	if (request.method() !== 'POST') return
	const path = new URL(request.url()).pathname
	if ([api + '/ai/transcribe', api + '/ai/cleanup'].includes(path) || path.endsWith('/messages'))
		writes.push(path)
})

async function speak(number, draft, reconnect = false) {
	const slot = reconnect ? 1 : 0
	await writeFile(recognizer, reconnect ? 'hold-onset' : 'hold')
	await page.evaluate((reconnect) => window.recordingRig.play(0.75, 230, reconnect ? 690 : 230), reconnect)
	await expect
		.poll(async () => (await stats()).sessions[slot]?.frames.filter((frame) => !frame.final).length)
		.toBeGreaterThanOrEqual(number)
	const { sessions } = await stats()
	assert.equal(sessions.length, reconnect ? 2 : 1)
	const frames = sessions.at(-1).frames
	assert.equal(new Set(frames.filter((frame) => !frame.final).map((frame) => frame.id)).size, number)
	assert.equal(frames.filter((frame) => frame.final).length, number - 1)
	await expect(caption).toContainText('星图')
	await expect(input).toHaveValue(draft)
}

try {
	await sameOrigin(context, issues)
	await context.routeWebSocket(
		(url) => url.host !== new URL(base).host,
		(socket) => {
			issues.push('external WebSocket')
			return socket.close()
		},
	)
	await english(page, users[0].uid)
	await microphone(page, engine)
	await page.addInitScript((speechPath) => {
		window.dictationSockets = []
		const watched = new WeakMap()
		const send = WebSocket.prototype.send
		WebSocket.prototype.send = function (data) {
			if (new URL(this.url).pathname === speechPath && !watched.has(this)) {
				const state = { closed: false, frames: [], pcm: 0 }
				watched.set(this, state)
				window.dictationSockets.push(state)
				this.addEventListener('close', () => {
					state.closed = true
				})
				this.addEventListener('message', (event) => {
					if (typeof event.data !== 'string') return
					const { type, id, final, text } = JSON.parse(event.data)
					if (type === 'transcript') state.frames.push({ id, final: final === true, text })
				})
			}
			if (watched.has(this) && data instanceof ArrayBuffer) watched.get(this).pcm += data.byteLength
			send.call(this, data)
		}
	}, api + '/ai/speech/live')
	const headers = await login(context, users[0])
	const response = await context.request.post(chats, {
		headers,
		data: { title: 'The delayed dictation notes' },
	})
	assert.equal(response.status(), 201)
	const detail = `${chats}/${(await response.json()).id}`
	await page.goto(base + '/ai?chat=' + detail.split('/').at(-1))
	await username.or(input).first().waitFor()
	if (await username.isVisible()) {
		await username.fill(users[0].username)
		await page.locator('#password').fill(users[0].password)
		await page.locator('button[type=submit]').click()
	}
	await input.fill(original)
	const cd = engine === 'chromium' ? await context.newCDPSession(page) : null
	if (cd) {
		await cd.send('Network.enable')
		await cd.send('Network.emulateNetworkConditions', {
			offline: false,
			latency: 150,
			downloadThroughput: 80_000,
			uploadThroughput: 48_000,
		})
	}
	await button(page, 'Dictate').press('Space')
	await expect(settings).toBeEnabled()
	await settings.tap()
	await expect(panel.getByLabel('Speech recognition').locator('option:checked')).toContainText(
		'Isolated live recognizer',
	)
	await settings.tap()
	await button(panel, 'Continuous').tap()
	await button(panel, 'Start recording').press('Enter')
	await expect(status).toContainText('Ready')
	await speak(1, original)
	await button(panel, 'Collapse').tap()
	await input.focus()
	await input.press('End')
	await page.keyboard.insertText(edited.slice(original.length))
	await expect(input).toHaveValue(edited)
	assert.equal(
		(await stats()).sessions[0].frames.some((frame) => frame.final),
		false,
	)
	assert.deepEqual(writes, [])
	await writeFile(recognizer, 'normal')
	const accepted = `${edited} ${once}`
	await expect(input).toHaveValue(accepted)
	await expect(panel.locator('.v-output')).toHaveText('Confirmed sentences added to your unsent draft.')
	const quietFrom = (await stats()).sessions[0].pcm
	await expect
		.poll(async () => (await stats()).sessions[0].pcm - quietFrom, { timeout: 1000 })
		.toBeGreaterThanOrEqual(14_400)
	await speak(2, accepted)
	await writeFile(recognizer, 'normal')
	const twice = `${accepted} ${once}`
	await expect(input).toHaveValue(twice)
	await button(panel, 'Expand').tap()
	await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
	await page.screenshot({ path: join(evidence, 'two-finals-in-the-same-draft.png') })

	// An extended pause releases the upstream connection, but keeps the mic
	// ready for the next utterance without another press of Start recording.
	await expect.poll(async () => (await stats()).sessions.map((session) => session.closed)).toEqual([true])
	assert.deepEqual((await stats()).tracks, ['live'])
	await expect(status.filter({ hasText: 'Ready' })).toBeVisible()
	await expect(input).toHaveValue(twice)
	await speak(1, twice, true)
	await writeFile(recognizer, 'normal')
	await expect(input).toHaveValue(`${twice} ${once}`)
	await button(panel, 'Stop and transcribe').tap()
	await expect
		.poll(async () => {
			const { tracks, sessions } = await stats()
			return { tracks, sockets: sessions.map((session) => session.closed) }
		})
		.toEqual({ tracks: ['ended'], sockets: [true, true] })
	const [first, resumed] = (await stats()).sessions
	for (const [socket, number] of [
		[first, 2],
		[resumed, 1],
	]) {
		assert.ok(socket.pcm > 12_000)
		const finals = socket.frames.filter((frame) => frame.final)
		assert.deepEqual(
			finals.map((frame) => frame.text),
			Array(number).fill(once),
		)
		assert.equal(new Set(finals.map((frame) => frame.id)).size, number)
	}
	assert.deepEqual(writes, [])
	assert.deepEqual(issues, [])
	const current = await context.request.get(detail, { headers })
	assert.equal(current.status(), 200)
	assert.deepEqual((await current.json()).turns, [])
	assert.equal(
		await page.evaluate(() =>
			[localStorage, sessionStorage].some((store) =>
				Object.values(store).some((value) => /Keep the typed notes|星图 meeting/.test(value)),
			),
		),
		false,
	)
	await page.screenshot({ path: join(evidence, 'third-final-after-idle-reconnect.png') })
	console.log(
		'PASS live draft editing, two finals before idle release, automatic resume, no send',
		engine,
		width,
	)
} catch (error) {
	await page.screenshot({ path: join(evidence, 'dictation-timeline-failure.png') }).catch(() => {})
	throw error
} finally {
	await writeFile(recognizer, 'normal')
	await browser.close()
}
