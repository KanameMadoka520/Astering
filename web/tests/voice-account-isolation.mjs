import assert from 'node:assert/strict'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { expect as baseExpect, request } from '@playwright/test'
import { microphone } from './arona-voice-rig.mjs'
import { api, base, browser, chats, engine, english, evidence, sameOrigin, users } from './arona-flow-lab.mjs'

const expect = baseExpect.configure({ timeout: 12_000 })
const width = Number(process.env.VOICE_ACCOUNT_WIDTH)
assert.ok([390, 1366].includes(width))
const narrow = width < 400
const [first, second] = process.env.VOICE_ACCOUNT_CHATS.split(',')
assert.notEqual(first, second)
const taskPath = api + '/tasks/' + process.env.VOICE_ACCOUNT_TASK
const modeA = process.env.VOICE_ACCOUNT_FIRST_CHAT
const asrA = process.env.VOICE_ACCOUNT_FIRST_TRANSCRIPTION
assert.ok(modeA?.endsWith('/peer/mode') && asrA?.endsWith('/peer/mode'))

const context = await browser.newContext({
	baseURL: base,
	locale: 'en',
	viewport: { width, height: 900 },
	hasTouch: narrow,
	isMobile: narrow,
	serviceWorkers: 'block',
})
const observer = await request.newContext({ baseURL: base })
const page = await context.newPage()
const open = 'Read the north archive report.'
const update = 'Rename the north archive task after presenting the plan.'
const publicA = 'The north archive report is ready.'
const finalA = 'The north archive write has been verified.'
const draftA = 'North unsent material.'
const draftB = 'South station draft.'
const spokenB = 'South audible passage.'
const answerB = 'The south station report is ready.'
const traces = []
const issues = []
const posted = []
const assistantEvents = []
const activeAssistant = new Set()

const button = (parent, name) => parent.getByRole('button', { name, exact: true })
const interact = (locator) => (narrow ? locator.tap() : locator.click())
const panel = page.getByRole('dialog', { name: 'Dictation', exact: true })
const field = page.locator('#main-content .ar-composer textarea')
const settings = button(panel, 'Voice settings')
const start = button(panel, 'Start recording')
const read = panel.getByLabel('Read new replies in the open chat using a device voice')
const speech = panel.getByLabel('Speech recognition')
const userField = page.locator('input[autocomplete=username]')
const review = page.getByRole('dialog', { name: 'Review changes', exact: true })

page.setDefaultTimeout(12_000)
page.on('pageerror', (err) => issues.push(err.name))
page.on('request', (event) => {
	const path = new URL(event.url()).pathname
	if (event.method() === 'POST' && path.startsWith(chats + '/') && path.endsWith('/messages'))
		posted.push({ id: path.split('/').at(-2), text: event.postDataJSON().message })
	if (event.method() === 'POST' && [api + '/ai/transcribe', api + '/ai/cleanup'].includes(path))
		issues.push('whole-recording HTTP upload')
})
page.on('response', (response) => {
	const path = new URL(response.url()).pathname
	if (
		path.startsWith(chats + '/') &&
		path.endsWith('/events') &&
		response.status() === 200 &&
		response.headers()['content-type']?.startsWith('text/event-stream')
	) {
		activeAssistant.add(response.request())
		assistantEvents.push(path.split('/').at(-2))
	}
})
page.on('requestfinished', (event) => activeAssistant.delete(event))
page.on('requestfailed', (event) => activeAssistant.delete(event))

const playback = () => page.evaluate(() => window.voiceAccountPlayback.state)
const capture = () =>
	page.evaluate(() => ({
		tracks: window.recordingRig.tracks.map((track) => track.readyState),
		sockets: window.voiceAccountSockets,
	}))

async function as(person) {
	const result = await observer.post(api + '/login', {
		data: { username: person.username, password: person.password },
		maxRedirects: 0,
	})
	assert.equal(result.status(), 200)
	const { token } = await result.json()
	return async (path, status = [200]) => {
		const response = await observer.get(path, { headers: { Authorization: 'Bearer ' + token } })
		assert.ok(
			status.includes(response.status()),
			'isolated observer HTTP ' + path + ' → ' + response.status(),
		)
		if (response.status() === 200) return response.json()
	}
}
async function signIn(person, remembered = false) {
	await expect(userField).toBeVisible()
	const response = page.waitForResponse(
		(response) =>
			response.request().method() === 'POST' &&
			new URL(response.url()).pathname ===
				(remembered ? api + '/user/account-sessions/switch' : api + '/login'),
	)
	if (remembered) {
		await interact(button(page.locator('.remember'), person.username))
	} else {
		await userField.fill(person.username)
		await page.locator('#password').fill(person.password)
		await interact(button(page, 'Sign in'))
	}
	assert.equal((await response).status(), 200)
	await expect(userField).toBeHidden()
	await expect.poll(() => page.evaluate(() => window.voiceAccountInstance)).toBe('one-document')
}
async function openChat(id) {
	if (new URL(page.url()).pathname !== '/ai') {
		if (narrow) {
			await interact(button(page, 'Open navigation'))
			await interact(
				page
					.getByRole('dialog', { name: 'Navigation', exact: true })
					.getByRole('link', { name: 'Arona', exact: true }),
			)
		} else {
			await interact(page.getByRole('link', { name: 'Arona', exact: true }).first())
		}
	}
	const sidebar = page.getByRole('complementary', { name: 'Conversations', exact: true })
	const selection = page.locator('.ar-entry a[href*="' + id + '"]')
	if (!(await selection.isVisible())) {
		const recent = page.getByRole('button', { name: /^Recording notebook/ })
		await recent.or(button(page, 'Conversation history')).first().waitFor()
		if (await recent.isVisible()) await interact(recent)
		else {
			if (!(await sidebar.isVisible())) await interact(button(page, 'Conversation history'))
			await interact(selection)
		}
	} else await interact(selection)
	await expect(page).toHaveURL(base + '/ai?chat=' + id)
	await expect(field).toBeVisible()
}
async function openSpeech(source) {
	await interact(button(page, 'Dictate'))
	await expect(settings).toBeEnabled()
	if ((await settings.getAttribute('aria-expanded')) !== 'true') await interact(settings)
	await expect(speech.locator('option:checked')).toContainText(source)
}
async function record() {
	await interact(settings)
	await interact(button(panel, 'Continuous'))
	await interact(start)
	await expect(panel.getByRole('status')).toContainText('Ready')
}
async function send(id) {
	const accepted = page.waitForResponse(
		(response) =>
			response.request().method() === 'POST' && response.url() === base + chats + '/' + id + '/messages',
	)
	await interact(button(page, 'Send'))
	assert.equal((await accepted).status(), 201)
}
async function remember() {
	if (narrow) {
		await interact(button(page, 'Conversation history'))
		await interact(button(page.getByRole('dialog', { name: 'History', exact: true }), 'Open Astering menu'))
	}
	const origin = narrow ? page.getByRole('dialog', { name: 'Navigation', exact: true }) : page
	await interact(button(origin, 'Account and display'))
	const accepted = page.waitForResponse(
		(response) =>
			response.request().method() === 'POST' &&
			new URL(response.url()).pathname === api + '/user/account-sessions/remember',
	)
	await interact(
		button(page.getByRole('dialog', { name: 'Account and display', exact: true }), 'Remember and switch'),
	)
	assert.equal((await accepted).status(), 200)
	await expect(userField).toBeVisible()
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
	await english(page, users[1].uid)
	await microphone(page, engine)
	await page.addInitScript((speechPath) => {
		window.voiceAccountSockets = []
		const watched = new WeakSet()
		const original = WebSocket.prototype.send
		WebSocket.prototype.send = function (data) {
			if (new URL(this.url).pathname === speechPath && !watched.has(this)) {
				watched.add(this)
				const state = { closed: false, partials: 0, finals: 0 }
				window.voiceAccountSockets.push(state)
				this.addEventListener('close', () => {
					state.closed = true
				})
				this.addEventListener('message', (event) => {
					if (typeof event.data !== 'string') return
					const frame = JSON.parse(event.data)
					if (frame.type === 'transcript') {
						if (frame.final) state.finals++
						else state.partials++
					}
				})
			}
			original.call(this, data)
		}
		const firstUtteranceEnd = { handler: undefined }
		const state = { spoken: [], stopped: 0, playing: '' }
		window.voiceAccountPlayback = {
			state,
			releaseOldCallback: () => firstUtteranceEnd.handler?.(),
		}
		Object.defineProperty(window, 'speechSynthesis', {
			value: {
				getVoices: () => [
					{ lang: 'en-US', default: true, localService: false },
					{ lang: 'en-US', default: false, localService: true },
				],
				speak: (utterance) => {
					if (!state.spoken.length) firstUtteranceEnd.handler = utterance.onend
					state.spoken.push({ text: utterance.text, local: utterance.voice.localService })
					state.playing = utterance.text
				},
				cancel: () => {
					state.stopped++
					state.playing = ''
				},
			},
		})
		window.SpeechSynthesisUtterance = class {
			constructor(text) {
				this.text = text
			}
		}
	}, api + '/ai/speech/live')
	const owner = await as(users[0])
	const reader = await as(users[1])
	const last = async (side, id) => (await side(chats + '/' + id)).turns?.at(-1)

	traces.push('first account starts real final-reply playback before its first switch')
	await page.goto(base + '/ai')
	// This marker is assigned after the first navigation. The init script alone
	// would reset it and could miss a full document reload during the switches.
	await page.evaluate(() => {
		window.voiceAccountInstance = 'one-document'
	})
	await signIn(users[0])
	await openChat(first)
	await openSpeech('North recognizer')
	await expect(read).not.toBeChecked()
	await read.check()
	await interact(button(panel, 'Close voice panel'))
	await field.fill(open)
	await writeFile(modeA, 'hold-initial')
	await send(first)
	await expect(page.getByText(publicA, { exact: true })).toBeVisible()
	assert.equal((await last(owner, first)).status, 'running')
	assert.deepEqual((await playback()).spoken, [])
	await writeFile(modeA, 'initial-reply')
	await expect.poll(async () => (await playback()).playing).toBe(publicA)
	await field.fill(draftA)
	await remember()
	await expect.poll(playback).toEqual({ spoken: [{ text: publicA, local: true }], stopped: 1, playing: '' })
	await signIn(users[1])
	await openChat(second)
	await expect(field).toHaveValue('')
	await expect(page.getByText(publicA, { exact: true })).toHaveCount(0)
	await openSpeech('South recognizer')
	await expect(read).not.toBeChecked()
	await interact(button(panel, 'Close voice panel'))

	traces.push('return to the remembered first account and run a genuinely reviewed tool')
	await remember()
	await signIn(users[0], true)
	await openChat(first)
	await expect(field).toHaveValue('')
	await expect(page.getByText(publicA, { exact: true })).toBeVisible()
	// A reopened history cannot inherit writes from the account default.
	// Re-authorize the scoped template before testing real tool approval.
	const restricted = page.locator('[data-profile-restricted]')
	await expect(restricted).toContainText('Chat only')
	await interact(button(restricted, 'Choose a profile'))
	const config = page.locator('.ar-config[open]')
	const select = config.locator('select:has(option[value="custom-account-switch"])')
	await select.selectOption('custom-account-switch')
	await expect(select.locator('option:checked')).toHaveText('North review')
	await interact(button(config, 'Done'))
	await expect(config).toHaveCount(0)
	await expect(restricted).toHaveCount(0)
	await expect(page.locator('.ar-profile')).toContainText('North review')
	await field.fill(update)
	await expect(button(page, 'Send')).toBeEnabled()
	await send(first)
	await interact(button(page, 'Review changes'))
	const pending = (await last(owner, first)).result.pending
	assert.equal(pending.tool, 'update_task')
	assert.equal((await owner(taskPath)).title, 'North archive survey')
	const reviewed = page.waitForResponse(
		(response) =>
			response.url() === base + chats + '/' + first + '/review' && response.request().method() === 'POST',
	)
	await interact(button(review, 'Approve'))
	assert.equal((await reviewed).status(), 201)
	await expect(page.getByText('Verifying the north archive tool result.', { exact: true })).toBeVisible()
	const committed = await last(owner, first)
	assert.equal(committed.status, 'running')
	assert.deepEqual(
		committed.result.operations.filter((op) => op.verified).map((op) => op.id),
		[pending.id],
	)
	assert.equal((await owner(taskPath)).title, 'North archive verification')
	await field.fill(draftA)
	await openSpeech('North recognizer')
	await expect(read).toBeChecked()
	await writeFile(asrA, 'hold')
	await record()
	await page.evaluate(() => window.recordingRig.play(0.48))
	await expect(panel.locator('.v-heard')).toContainText('星图')
	await expect.poll(capture).toMatchObject({
		tracks: ['live'],
		sockets: [{ closed: false, partials: 1, finals: 0 }],
	})

	traces.push('switch to the remembered second account with real first account ASR and chat still pending')
	await remember()
	await expect(panel).toBeHidden()
	await expect.poll(capture).toMatchObject({
		tracks: ['ended'],
		sockets: [{ closed: true, partials: 1, finals: 0 }],
	})
	await expect.poll(() => activeAssistant.size).toBe(0)
	await signIn(users[1], true)
	await openChat(second)
	await expect(field).toHaveValue('')
	await expect(page.getByText(/north archive/i)).toHaveCount(0)
	await reader(chats + '/' + first, [404])
	await reader(taskPath, [403, 404])
	assert.equal(await last(reader, second), undefined)
	await field.fill(draftB)
	await openSpeech('South recognizer')
	await expect(read).not.toBeChecked()
	await expect(panel.locator('.v-heard')).toHaveCount(0)
	await record()
	await writeFile(asrA, 'normal')
	await writeFile(modeA, 'finish')
	await expect.poll(async () => (await last(owner, first)).status).toBe('completed')
	assert.ok((await last(owner, first)).result.reply.includes(finalA))
	await expect(field).toHaveValue(draftB)
	await expect(page.getByText(/north archive/i)).toHaveCount(0)
	assert.deepEqual((await playback()).spoken, [{ text: publicA, local: true }])
	assert.equal((await capture()).sockets[0].finals, 0)

	traces.push(
		'second account accepts only its own real recognition, sends one private reply and plays it locally',
	)
	await page.evaluate(() => window.recordingRig.play(0.48))
	await expect(field).toHaveValue(draftB + ' ' + spokenB)
	await interact(button(panel, 'Close voice panel'))
	await expect.poll(async () => (await capture()).tracks).toEqual(['ended', 'ended'])
	await expect.poll(async () => (await capture()).sockets[1].closed).toBe(true)
	await send(second)
	await expect(page.getByText(answerB, { exact: true })).toBeVisible()
	await expect.poll(async () => (await last(reader, second)).status).toBe('completed')
	assert.deepEqual((await playback()).spoken, [{ text: publicA, local: true }])
	await interact(button(page, 'Read reply aloud'))
	await expect.poll(async () => (await playback()).playing).toBe(answerB)
	await page.evaluate(() => window.voiceAccountPlayback.releaseOldCallback())
	await expect.poll(playback).toEqual({
		spoken: [
			{ text: publicA, local: true },
			{ text: answerB, local: true },
		],
		stopped: 1,
		playing: answerB,
	})
	await interact(button(page, 'Stop reading'))
	await expect.poll(async () => (await playback()).stopped).toBe(2)

	assert.equal(await page.evaluate(() => window.voiceAccountInstance), 'one-document')
	assert.equal((await last(owner, first)).result.operations.filter((op) => op.verified).length, 1)
	assert.equal((await owner(taskPath)).title, 'North archive verification')
	assert.equal((await reader(chats + '/' + second)).turns.length, 1)
	assert.deepEqual(
		await page.evaluate(() =>
			[localStorage, sessionStorage].map((store) =>
				Object.values(store).some((value) => /north unsent material|north audible passage/i.test(value)),
			),
		),
		[false, false],
	)
	assert.deepEqual(posted, [
		{ id: first, text: open },
		{ id: first, text: update },
		{ id: second, text: draftB + ' ' + spokenB },
	])
	assert.deepEqual(new Set(assistantEvents), new Set([first, second]))
	assert.equal((await capture()).sockets[1].finals, 1)
	assert.deepEqual(issues, [])
	await page.screenshot({ path: join(evidence, 'second-account-only.png') })
	const result = {
		width,
		sameDocument: true,
		rememberedSwitches: 2,
		assistantTurns: posted.length,
		firstAccountWrites: 1,
		oldDraftReachedStorage: false,
		recognized: await capture(),
		localTtsCalls: (await playback()).spoken.length,
		localTtsStops: (await playback()).stopped,
		traces,
	}
	await writeFile(join(evidence, 'result.json'), JSON.stringify(result, null, 2) + '\n')
	console.log(
		'PASS real remembered cross-account switches, microphone release, separate ASR and model peers, verified write and delayed reply, no old draft or playback crossing the boundary',
	)
} catch (error) {
	console.error('Reached phases:', traces, '\n', error.stack)
	if (!(await userField.count()))
		await page.screenshot({ path: join(evidence, 'switch-failure.png') }).catch(() => {})
	throw error
} finally {
	await writeFile(asrA, 'normal')
	await writeFile(modeA, 'finish')
	await observer.dispose()
	await context.close()
	await browser.close()
}
