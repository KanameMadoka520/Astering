import assert from 'node:assert/strict'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { expect as baseExpect } from '@playwright/test'
import { api, base, browser, chats, engine, evidence, login, sameOrigin, users } from './arona-flow-lab.mjs'
import { microphone } from './arona-voice-rig.mjs'
import { silentWav } from './speech-provider-fixture.mjs'

const expect = baseExpect.configure({ timeout: 10_000 })
const legacy = process.env.ARONA_LEGACY_GESTURES === '1'
const mode = process.env.ARONA_PRIVATE_MODE
const transcribe = api + '/ai/transcribe'
const phrase = 'Recorded raw phrase.'
const box = 'Keep the typed draft.'
const flavor = legacy ? 'legacy' : 'candidate'

function legacyHTTP(page) {
	const chat = { id: 'chat', name: 'Chat fixture', protocol: 'openai-chat', kind: 'chat', model: 'fixture' }
	const speech = {
		id: 'speech',
		name: 'Speech fixture',
		protocol: 'openai-transcription',
		kind: 'transcription',
		model: 'whisper-1',
	}
	return Promise.all([
		page.route(base + api + '/ai/settings', (route) =>
			route.fulfill({
				json: {
					connections: [chat, speech].map((entry) => ({
						...entry,
						has_key: true,
						base_url: 'https://fixture.invalid/v1',
					})),
					assistant: 'chat',
					transcription: 'speech',
					cleanup: 'chat',
				},
			}),
		),
		page.route(base + transcribe, (route) => route.fulfill({ json: { text: phrase, original: phrase } })),
		page.route(base + api + '/ai/cleanup', (route) =>
			route.fulfill({ json: { text: phrase, original: phrase } }),
		),
	])
}

async function open(zh, touch) {
	const width = touch ? 390 : 1440
	const lang = zh ? 'zh-CN' : 'en'
	const context = await browser.newContext({
		baseURL: base,
		locale: lang,
		viewport: { width, height: 900 },
		hasTouch: touch,
		isMobile: touch,
		serviceWorkers: 'block',
		reducedMotion: 'reduce',
	})
	const page = await context.newPage()
	const errors = [],
		audio = [],
		writes = [],
		live = []
	page.on('pageerror', (error) => errors.push(error.name))
	page.on('websocket', (socket) => {
		if (new URL(socket.url()).pathname === api + '/ai/speech/live') live.push('speech')
	})
	page.on('request', (request) => {
		if (request.method() !== 'POST') return
		const path = new URL(request.url()).pathname
		if (path === transcribe) {
			const { filename, connection_id, cleanup, audio: body } = request.postDataJSON()
			const bytes = Buffer.from(body, 'base64')
			audio.push({
				filename,
				connection_id,
				cleanup,
				bytes: bytes.length,
				wave: bytes.toString('ascii', 0, 4) === 'RIFF',
			})
		} else if (path === api + '/ai/cleanup' || path.endsWith('/messages')) writes.push(path.split('/').at(-1))
	})
	try {
		await sameOrigin(context, errors)
		await context.routeWebSocket('**/*', (socket) => {
			if (new URL(socket.url()).origin === base.replace(/^http/, 'ws')) socket.connectToServer()
			else {
				errors.push('external WebSocket')
				void socket.close()
			}
		})
		const user = users[zh ? 1 : 0]
		const headers = await login(context, user)
		if (legacy) {
			await page.addInitScript(
				({ origin, token }) => {
					localStorage.setItem('API_URL', origin)
					localStorage.setItem('token', token)
					Object.assign(window, { API_URL: origin })
				},
				{ origin: base, token: headers.Authorization.slice('Bearer '.length) },
			)
			await legacyHTTP(page)
		}
		const made = await context.request.post(chats, { headers, data: { title: 'Microphone gestures' } })
		assert.equal(made.status(), 201)
		const { id } = await made.json()
		await made.dispose()
		await microphone(page, engine, { recorder: legacy })
		await page.goto(base + '/ai?chat=' + id)
		const composer = page.locator(legacy ? '.composer textarea' : '.ar-composer textarea')
		const form = page.locator('input[autocomplete=username]')
		await form.or(composer).first().waitFor()
		if (!legacy && (await form.isVisible())) {
			await form.fill(user.username)
			await page.locator('#password').fill(user.password)
			await page.locator('button[type=submit]').click()
		}
		const text = (en, cn) => (zh ? cn : en)
		const trigger = page.getByRole('button', {
			exact: true,
			name: legacy ? text('Start voice input', '开始语音输入') : text('Dictate', '语音输入'),
		})
		const tray = page.getByRole('dialog', { name: text('Dictation', '语音输入'), exact: true })
		await expect(trigger).toBeVisible()
		await composer.fill(box)
		return { context, page, composer, tray, trigger, text, width, audio, writes, live, errors, id, headers }
	} catch (error) {
		await page.screenshot({ path: join(evidence, `opening-${flavor}-${lang}-${width}.png`) }).catch(() => {})
		await context.close()
		throw error
	}
}

const states = (page) => page.evaluate(() => window.recordingRig.tracks.map((track) => track.readyState))
async function record(controls, touch, priorTracks = 0) {
	const { page, tray, trigger, text } = controls
	const act = (button) => (touch ? button.tap() : button.click())
	await act(trigger)
	let stop
	if (legacy) {
		await expect(page.locator('.speech-input-control__state')).toBeVisible()
		stop = page.locator('.speech-input-control__mic')
	} else {
		await expect(tray).toBeVisible()
		assert.equal((await states(page)).length, priorTracks, 'Opening the panel must not access the microphone')
		await act(tray.getByRole('button', { name: text('Manual stop', '手动停止'), exact: true }))
		await act(tray.getByRole('button', { name: text('Start recording', '开始录音'), exact: true }))
		stop = tray.getByRole('button', { name: text('Stop and transcribe', '停止并识别'), exact: true })
	}
	await expect.poll(() => states(page)).toEqual([...Array(priorTracks).fill('ended'), 'live'])
	await expect(stop).toBeEnabled()
	await page.evaluate(() => window.recordingRig.play())
	const received = page.waitForResponse((response) => response.url() === base + transcribe)
	await act(stop)
	assert.equal((await received).status(), 200)
	await verifyRecording(controls, priorTracks + 1)
}

async function uploadWhenRecordingUnavailable(controls, touch) {
	const { page, trigger, text, audio, composer } = controls
	assert.equal(await page.evaluate(() => typeof MediaRecorder), 'undefined')
	await (touch ? trigger.tap() : trigger.click())
	await expect(
		page.getByText(
			text(
				'This browser cannot record audio. Please upload an audio file.',
				'当前浏览器不支持录音，请上传音频文件。',
			),
			{ exact: true },
		),
	).toBeVisible()
	await expect(composer).toHaveValue(box)
	assert.equal(audio.length, 0)
	await page.getByRole('button', { name: text('Voice options', '语音选项'), exact: true }).click()
	const filechooser = page.waitForEvent('filechooser')
	await page.getByRole('button', { name: text('Upload audio', '上传音频'), exact: true }).click()
	const received = page.waitForResponse((response) => response.url() === base + transcribe)
	await (await filechooser).setFiles({ name: 'fixture.wav', mimeType: 'audio/wav', buffer: silentWav() })
	assert.equal((await received).status(), 200)
	await verifyRecording(controls, 0)
	assert.equal(audio[0].filename, 'fixture.wav')
	assert.equal(audio[0].wave, true)
}

async function verifyRecording(controls, tracks) {
	const { page, composer, audio, writes, live } = controls
	await expect(composer).toHaveValue(box + (legacy ? '\n' : ' ') + phrase)
	await expect.poll(() => states(page)).toEqual(Array(tracks).fill('ended'))
	assert.equal(audio.length, 1)
	assert.equal(audio[0].cleanup, false)
	assert.ok(audio[0].bytes > 0)
	if (!legacy) {
		assert.equal(audio[0].connection_id, 'arona-file-speech')
		assert.equal(audio[0].filename, 'command.wav')
		assert.equal(audio[0].wave, true)
	}
	assert.deepEqual(live, [])
	assert.ok(!writes.includes('messages'))
	if (!legacy) assert.deepEqual(writes, [])
	const { context, headers, id } = controls
	const read = await context.request.get(chats + '/' + id, { headers })
	assert.equal(read.status(), 200)
	assert.equal((await read.json()).turns?.length ?? 0, 0)
	await read.dispose()
}

async function desktop(zh) {
	const controls = await open(zh, false)
	try {
		const upload =
			legacy &&
			engine === 'webkit' &&
			(await controls.page.evaluate(() => typeof MediaRecorder === 'undefined'))
		if (upload) await uploadWhenRecordingUnavailable(controls, false)
		else await record(controls, false)
		assert.deepEqual(controls.errors, [])
		console.log(
			upload ? 'PASS desktop upload after MediaRecorder unsupported' : 'PASS desktop HTTP dictation',
			flavor,
			engine,
			zh ? 'zh-CN' : 'en',
			`one nonempty recording, cleanup=false, no send or speech WS, separate cleanup requests=${controls.writes.length}`,
		)
	} catch (error) {
		await controls.page
			.screenshot({ path: join(evidence, `desktop-${flavor}-${zh ? 'zh' : 'en'}.png`) })
			.catch(() => {})
		throw error
	} finally {
		await controls.context.close()
	}
}

async function trackedPointerEvents(page) {
	await page.evaluate(() => {
		const events = []
		window.dictationPointers = events
		for (const type of [
			'pointerdown',
			'pointermove',
			'pointerup',
			'pointercancel',
			'gotpointercapture',
			'lostpointercapture',
		]) {
			addEventListener(
				type,
				(event) =>
					events.push({
						type,
						id: event.pointerId,
						primary: event.isPrimary,
						trusted: event.isTrusted,
						kind: event.pointerType,
					}),
				true,
			)
		}
	})
}

async function touchCancellation(controls) {
	const { page, context, trigger, composer, tray, audio } = controls
	const mic = legacy ? page.locator('.speech-input-control__mic') : trigger
	const cdp = await context.newCDPSession(page)
	const touch = (type, touchPoints = []) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints })
	const snapshot = () => page.evaluate(() => window.dictationPointers)
	const released = (size) => expect.poll(() => states(page)).toEqual(Array(size).fill('ended'))
	await trackedPointerEvents(page)
	const actions = ['swipe', 'second-contact', 'system-cancel', 'capture-lost', 'deferred']
	try {
		for (const [index, action] of actions.entries()) {
			await mic.click({ trial: true })
			const rect = await mic.boundingBox()
			const point = { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2, id: 1 }
			if (action === 'deferred') await page.evaluate(() => (window.recordingRig.defer = true))
			const offset = (await snapshot()).length
			await touch('touchStart', [point])
			if (action === 'deferred') {
				await expect.poll(() => page.evaluate(() => typeof window.recordingRig.allow)).toBe('function')
			} else {
				await expect.poll(() => states(page)).toEqual([...Array(index).fill('ended'), 'live'])
				await page.evaluate(() => window.recordingRig.play(0.25))
			}
			const primary = (await snapshot()).slice(offset).find((event) => event.type === 'pointerdown')
			assert.ok(primary?.primary && primary.trusted && primary.kind === 'touch')
			if (action === 'swipe') {
				await touch('touchMove', [{ ...point, x: point.x - 100 }])
			} else if (action === 'second-contact') {
				await touch('touchStart', [point, { x: point.x + 55, y: point.y - 20, id: 2 }])
				await expect
					.poll(async () =>
						(await snapshot())
							.slice(offset)
							.some((event) => event.type === 'pointerdown' && !event.primary && event.trusted),
					)
					.toBe(true)
				await released(index + 1)
			} else if (action === 'system-cancel') {
				await touch('touchCancel')
				await expect
					.poll(async () =>
						(await snapshot())
							.slice(offset)
							.some((event) => event.type === 'pointercancel' && event.id === primary.id && event.trusted),
					)
					.toBe(true)
			} else if (action === 'capture-lost') {
				// Pending capture must reach the native got event before it can be lost.
				await touch('touchMove', [{ ...point, y: point.y - 20 }])
				await expect
					.poll(async () =>
						(await snapshot())
							.slice(offset)
							.some(
								(event) => event.type === 'gotpointercapture' && event.id === primary.id && event.trusted,
							),
					)
					.toBe(true)
				assert.equal(await mic.evaluate((node, id) => node.hasPointerCapture(id), primary.id), true)
				await mic.evaluate((node, id) => node.releasePointerCapture(id), primary.id)
				await touch('touchMove', [{ ...point, y: point.y - 39 }])
				await expect
					.poll(async () =>
						(await snapshot())
							.slice(offset)
							.some(
								(event) => event.type === 'lostpointercapture' && event.id === primary.id && event.trusted,
							),
					)
					.toBe(true)
				await released(index + 1)
			}
			if (action !== 'system-cancel') await touch('touchEnd')
			if (action === 'deferred') await page.evaluate(() => window.recordingRig.allow())
			await released(index + 1)
			if (!legacy) await expect(tray).toBeHidden()
			await expect(composer).toHaveValue(box)
			assert.equal(audio.length, 0, action + ' caused an unexpected HTTP transcription')
			console.log('PASS trusted Chromium cancellation', flavor, action, 'tracks ended, draft unchanged')
		}
	} catch (error) {
		console.error('Recent pointer events', (await snapshot()).slice(-12))
		throw error
	} finally {
		await cdp.detach()
	}
	return actions.length
}

async function dispatchedWebKitCancellation({ page, trigger, tray, composer, audio }) {
	const mic = legacy ? page.locator('.speech-input-control__mic') : trigger
	// WPE exposes trusted taps through Playwright, but no touch-down/move/cancel sequence.
	// Only the capture bookkeeping is injected here. The page handles normal DOM events and real recordings.
	await mic.evaluate((button) => {
		const captured = new Set()
		button.setPointerCapture = (id) => captured.add(id)
		button.hasPointerCapture = (id) => captured.has(id)
		button.releasePointerCapture = (id) => captured.delete(id)
	})
	const actions = ['pointercancel', 'lostpointercapture']
	for (const [index, type] of actions.entries()) {
		const pointerId = index + 10
		const pointer = { pointerId, pointerType: 'touch', isPrimary: true, button: 0, bubbles: true }
		await mic.dispatchEvent('pointerdown', pointer)
		await expect.poll(() => states(page)).toEqual([...Array(index).fill('ended'), 'live'])
		await page.evaluate(() => window.recordingRig.play(0.25))
		if (type === 'lostpointercapture')
			await mic.evaluate((button, id) => button.releasePointerCapture(id), pointerId)
		await mic.dispatchEvent(type, pointer)
		await mic.dispatchEvent('click', { button: 0, detail: 1 })
		await expect.poll(() => states(page)).toEqual(Array(index + 1).fill('ended'))
		if (!legacy) await expect(tray).toBeHidden()
		await expect(composer).toHaveValue(box)
		assert.equal(audio.length, 0)
		console.log(
			'PASS dispatched WebKit cancellation',
			flavor,
			type,
			'tracks ended, synthetic follow-up click suppressed',
		)
	}
	return actions.length
}

async function mobile() {
	const controls = await open(false, true)
	try {
		const upload =
			legacy &&
			engine === 'webkit' &&
			(await controls.page.evaluate(() => typeof MediaRecorder === 'undefined'))
		if (upload) await uploadWhenRecordingUnavailable(controls, true)
		else {
			const prior =
				engine === 'chromium'
					? await touchCancellation(controls)
					: await dispatchedWebKitCancellation(controls)
			assert.deepEqual(controls.writes, [])
			await record(controls, true, prior)
		}
		assert.ok(await controls.page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
		assert.deepEqual(controls.errors, [])
		console.log(
			upload
				? 'PASS touch upload after MediaRecorder unsupported'
				: 'PASS touch recording after cancellation',
			flavor,
			engine,
			controls.width,
		)
	} catch (error) {
		await controls.page.screenshot({ path: join(evidence, `touch-${flavor}.png`) }).catch(() => {})
		throw error
	} finally {
		await controls.context.close()
	}
}

try {
	if (!legacy) {
		assert.ok(mode?.endsWith('/peer/mode'))
		await writeFile(mode, 'record-gesture')
	}
	await desktop(false)
	await desktop(true)
	await mobile()
} finally {
	if (!legacy) await writeFile(mode, 'stop')
	await browser.close()
}
