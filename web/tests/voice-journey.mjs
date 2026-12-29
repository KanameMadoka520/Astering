import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { chromium, expect as baseExpect } from '@playwright/test'
import { install } from './android-website.mjs'

const config = JSON.parse(readFileSync(0, 'utf8'))
const { base, password, evidence, notes, clips } = config
assert.match(base, /^https?:\/\/127\.0\.0\.1:\d+$/)
assert.match(evidence, /^\/opt\/astering\/worklogs\/a3\/voice-journey-[a-z0-9_]+$/)
assert.match(config.microphone, /^\/tmp\/[\w-]+\/voice\.wav$/)
const origin = new URL(base)
const expect = baseExpect.configure({ timeout: 10000 })
const normalize = (text) => text.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '')
const browser = await chromium.launch({
	args: [
		'--autoplay-policy=no-user-gesture-required',
		'--use-fake-device-for-media-stream',
		'--use-fake-ui-for-media-stream',
		'--use-file-for-fake-audio-capture=' + config.microphone,
	],
})

async function open(locale, width, native = false, android = false) {
	const context = await browser.newContext({
		ignoreHTTPSErrors: origin.protocol === 'https:',
		serviceWorkers: 'block',
		locale,
		viewport: { width, height: android ? 820 : 800 },
		isMobile: width <= 390,
		hasTouch: width <= 390,
	})
	if (android) {
		assert.equal(origin.protocol, 'https:')
		await context.addInitScript(install, { origin: base, legacy: false, mode: 'native' })
	}
	await context.route('**/*', (route) =>
		new URL(route.request().url()).origin === base ? route.continue() : route.abort(),
	)
	await context.routeWebSocket(
		(url) => url.host !== origin.host,
		(socket) => socket.close(),
	)
	const login = await context.request.post(base + '/api/v2/login', {
		data: { username: 'mapper', password },
	})
	assert.equal(login.status(), 200)
	const headers = { Authorization: 'Bearer ' + (await login.json()).token }
	const user = await context.request.get(base + '/api/v2/user', { headers })
	assert.equal(user.status(), 200)
	const account = await user.json()
	const savedLanguage = account.settings?.language
	const languageKey = 'astering.ui.person.' + account.id + '.lang.'
	const language = ['zh-CN', 'en'].includes(savedLanguage) ? savedLanguage : 'auto'
	await context.addInitScript(
		({ clips, storageKey, locale, native }) => {
			localStorage.setItem(storageKey, locale)
			const rig = {
				captures: [],
				playing: 0,
				sentPCM: 0,
				audio: null,
				defer: false,
				deny: false,
				play: async (index) => {
					const { audio, destination } = rig.captures.at(-1)
					const bytes = Uint8Array.from(atob(clips[index]), (char) => char.charCodeAt(0))
					const source = audio.createBufferSource()
					source.buffer = await audio.decodeAudioData(bytes.buffer)
					source.connect(destination)
					rig.playing++
					source.addEventListener('ended', () => rig.playing--, { once: true })
					source.start()
				},
			}
			window.voiceRig = rig
			const send = WebSocket.prototype.send
			WebSocket.prototype.send = function (data) {
				if (new URL(this.url).pathname === '/api/v2/ai/speech/live' && data instanceof ArrayBuffer)
					rig.sentPCM += data.byteLength
				send.call(this, data)
			}
			const browserGet = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices)
			if (native) {
				navigator.mediaDevices.getUserMedia = async (...options) => {
					try {
						const stream = await browserGet(...options)
						for (const track of stream.getAudioTracks()) rig.captures.push({ track })
						return stream
					} catch (error) {
						rig.deviceError = error.name
						throw error
					}
				}
				return
			}
			navigator.mediaDevices.getUserMedia = async () => {
				if (rig.deny) {
					rig.deny = false
					throw new DOMException('Synthetic permission denial', 'NotAllowedError')
				}
				const audio = (rig.audio ??= new AudioContext())
				await audio.resume()
				const destination = audio.createMediaStreamDestination()
				const capture = { audio, destination, track: destination.stream.getAudioTracks()[0] }
				rig.captures.push(capture)
				if (rig.defer) {
					rig.defer = false
					await new Promise((resolve) => (rig.allow = resolve))
				}
				return destination.stream
			}
		},
		{ clips, storageKey: languageKey + language, locale, native },
	)
	const page = await context.newPage()
	page.setDefaultTimeout(10000)
	const sockets = []
	const requests = []
	const errors = []
	page.on('pageerror', (error) => errors.push(error.name))
	page.on('request', (request) => {
		const path = new URL(request.url()).pathname
		if (path.includes('/ai/')) requests.push([request.method(), path])
	})
	page.on('websocket', (socket) => {
		if (new URL(socket.url()).pathname !== '/api/v2/ai/speech/live') return
		const speech = {
			protocol: new URL(socket.url()).protocol,
			commands: [],
			events: [],
			finals: [],
			closed: false,
			captions: 0,
			notes: false,
		}
		sockets.push(speech)
		socket.on('framesent', ({ payload }) => {
			if (typeof payload !== 'string') return
			const { action, site_engine, turns, connection_id } = JSON.parse(payload)
			if (action === 'control') {
				speech.commands.push({ action, engine: site_engine, turns, personal: !!connection_id })
			} else if (action) speech.commands.push(action)
		})
		socket.on('framereceived', ({ payload }) => {
			if (typeof payload !== 'string') return
			const { type, final, id, text } = JSON.parse(payload)
			if ((type === 'transcript' || type === 'done') && typeof text === 'string') {
				speech.captions++
				speech.notes = text.includes('笔记')
			}
			if (type) speech.events.push(final ? type + ':final' : type)
			if (final) speech.finals.push(String(id))
		})
		socket.on('close', () => (speech.closed = true))
	})
	const trackStates = () => page.evaluate(() => window.voiceRig.captures.map(({ track }) => track.readyState))
	const sentPCM = () => page.evaluate(() => window.voiceRig.sentPCM)
	const panel = page.locator('dialog.voice-unit')
	const start = panel.locator('.v-start')
	const tap = (target) => (width <= 390 ? target.tap() : target.click())
	return { context, headers, page, panel, start, tap, trackStates, sentPCM, errors, sockets, requests }
}

async function recovery() {
	const run = await open('en', 390)
	const { context, page, panel, start, tap, trackStates, sentPCM, errors, sockets, requests } = run
	const offline = 'Could not finish recognition. Check the network or choose another connection.'
	const launch = page.getByRole('button', { name: 'Voice control', exact: true })
	const review = panel.locator('[data-review-first]')
	const approve = panel.locator('[data-approve-command]')
	const options = panel.getByRole('button', { name: 'Voice settings' })
	try {
		await page.goto(base + '/drive')
		await tap(launch)
		await tap(options)
		await tap(review)
		await tap(options)
		await tap(panel.locator('.v-mode button').nth(2))
		await tap(start)
		await expect(panel.getByRole('status')).toContainText('Ready')
		await expect.poll(trackStates).toEqual(['live'])
		assert.equal(sockets.length, 0)
		await context.setOffline(true)
		await expect.poll(() => page.evaluate(() => navigator.onLine)).toBe(false)
		console.log('Offline while ready, before any audio frame reached a socket')
		await expect.poll(trackStates, { timeout: 3000 }).toEqual(['ended'])
		await expect(panel.getByRole('alert')).toHaveText(offline)
		await tap(start)
		await expect(panel.getByRole('alert')).toHaveText(offline)
		assert.deepEqual(await trackStates(), ['ended'])
		await context.setOffline(false)
		await expect.poll(() => page.evaluate(() => navigator.onLine)).toBe(true)
		await page.evaluate(() => (window.voiceRig.deny = true))
		await tap(start)
		await expect(panel.getByRole('alert')).toHaveText(
			'Allow microphone access in browser or system settings.',
		)
		assert.deepEqual(await trackStates(), ['ended'])
		await page.evaluate(() => (window.voiceRig.defer = true))
		await tap(start)
		await expect.poll(trackStates).toEqual(['ended', 'live'])
		await expect(panel.getByRole('status')).toContainText('Connecting microphone')
		await tap(panel.getByRole('button', { name: 'Close voice panel' }))
		await expect(panel).not.toBeVisible()
		await page.evaluate(() => window.voiceRig.allow())
		await expect.poll(trackStates).toEqual(['ended', 'ended'])
		assert.equal(sockets.length, 0)

		await tap(launch)
		await tap(panel.locator('.v-mode button').nth(2))
		await tap(start)
		await expect(panel.getByRole('status')).toContainText('Ready')
		await page.evaluate(() => window.voiceRig.play(0))
		await expect(approve).toBeEnabled({ timeout: 18000 })
		assert.equal(
			normalize(await panel.locator('.v-line input[type=text]').inputValue()).replace(/吧$/u, ''),
			normalize(notes),
		)
		assert.equal(new URL(page.url()).pathname, '/drive')
		await expect.poll(trackStates).toEqual(['ended', 'ended', 'ended'])
		await tap(approve)
		await expect(page).toHaveURL(base + '/notes')
		await expect(page.locator('.notebook')).toBeVisible()
		await expect(panel.locator('.v-stop')).toBeVisible()
		await tap(panel.locator('.v-stop'))
		await expect.poll(trackStates).toEqual(['ended', 'ended', 'ended', 'ended'])
		assert.ok(sockets.some(({ events }) => events.includes('transcript:final')))
		assert.ok((await sentPCM()) > 0)
		assert.ok(!requests.some(([method, path]) => method === 'POST' && path.endsWith('/intent')))
		assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false)
		assert.deepEqual(errors, [])
		await page.screenshot({ path: join(evidence, 'recovery-en-390.png') })
		console.log(
			'recovery en 390 PASS silent offline, retry while offline, denial, late permission close, real PCM review, navigate and stop',
		)
	} catch (error) {
		await page.screenshot({ path: join(evidence, 'recovery-failure.png') }).catch(() => {})
		throw error
	} finally {
		await context.close()
	}
}

async function aliases() {
	const { context, page, errors, requests, sockets } = await open('en', 320)
	const alternate = await context.newPage()
	alternate.setDefaultTimeout(10000)
	async function editor(tab) {
		const panel = tab.locator('dialog.voice-unit')
		if (tab.url() === 'about:blank') await tab.goto(base + '/drive')
		else await panel.getByRole('button', { name: 'Close voice panel' }).tap()
		await tab.getByRole('button', { name: 'Voice control', exact: true }).tap()
		await panel.getByRole('button', { name: 'Voice settings' }).tap()
		const book = panel.locator('details').filter({ hasText: 'My shortcuts' })
		await book.locator('summary').tap()
		return book
	}
	async function prepare(book, name) {
		await book.getByRole('combobox', { name: 'Destination' }).selectOption('drive')
		await book.getByRole('textbox', { name: 'Shortcut' }).fill(name)
	}
	async function submit(tab, button, status) {
		const response = tab.waitForResponse(
			(r) => new URL(r.url()).pathname === '/api/v2/ai/navigation/aliases' && r.request().method() === 'POST',
		)
		await button.tap()
		assert.equal((await response).status(), status)
	}
	const localName = '青石小路'
	const remoteName = '周末班级'
	const lateName = '松影书架'
	try {
		const local = await editor(page)
		const remote = await editor(alternate)
		await prepare(local, localName)
		await prepare(remote, remoteName)
		await submit(alternate, remote.getByRole('button', { name: 'Add', exact: true }), 200)
		await expect(remote.getByText(remoteName, { exact: true })).toBeVisible()
		await submit(page, local.getByRole('button', { name: 'Add', exact: true }), 409)
		console.log('Real second tab revision caused 409 on first tab')
		await expect(local.getByText(remoteName, { exact: true })).toBeVisible({ timeout: 3500 })
		await expect(local.getByRole('textbox', { name: 'Shortcut' })).toHaveValue(localName)
		await expect(local.getByRole('alert')).toContainText('another session')
		await submit(page, local.getByRole('button', { name: 'Add', exact: true }), 200)
		await expect(local.getByText(localName, { exact: true })).toBeVisible()
		await expect(local.getByText(remoteName, { exact: true })).toBeVisible()

		const latestRemote = await editor(alternate)
		await prepare(latestRemote, lateName)
		await submit(alternate, latestRemote.getByRole('button', { name: 'Add', exact: true }), 200)
		await local.getByRole('button', { name: 'Remove shortcut ' + remoteName }).tap()
		await submit(page, local.getByRole('button', { name: 'Confirm removal' }), 409)
		await expect(local.getByText(lateName, { exact: true })).toBeVisible()
		await expect(local.getByText(remoteName, { exact: true })).toBeVisible()
		await local.getByRole('button', { name: 'Remove shortcut ' + remoteName }).tap()
		await submit(page, local.getByRole('button', { name: 'Confirm removal' }), 200)
		await expect(local.getByText(remoteName, { exact: true })).toHaveCount(0)
		await expect(local.getByText(localName, { exact: true })).toBeVisible()
		await expect(local.getByText(lateName, { exact: true })).toBeVisible()
		assert.equal(requests.filter(([method]) => method === 'POST').length, 4)
		assert.equal(sockets.length, 0)
		assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false)
		assert.deepEqual(errors, [])
		await page.screenshot({ path: join(evidence, 'aliases-en-320.png') })
		console.log(
			'aliases en 320 PASS real 409 on stale create and delete, keeps too-new edits and first tab draft, explicit retry',
		)
	} catch (error) {
		await page.screenshot({ path: join(evidence, 'aliases-failure.png') }).catch(() => {})
		throw error
	} finally {
		await context.close()
	}
}

async function device(width = 1366, android = false) {
	const { context, page, panel, start, trackStates, sentPCM, errors, sockets } = await open(
		'en',
		width,
		true,
		android,
	)
	try {
		await context.grantPermissions(['microphone'], { origin: base })
		await page.goto(base + (width <= 390 ? '/' : '/drive'))
		const control = page.getByRole('button', { name: 'Voice control', exact: true })
		if (width <= 390) {
			await control.tap()
			await expect(start).toBeEnabled()
			assert.deepEqual(await trackStates(), [])
			await start.tap()
		} else {
			await expect(control).toHaveAttribute('aria-keyshortcuts', 'Alt+J')
			await control.click()
			await panel.getByRole('button', { name: 'Voice settings', exact: true }).click()
			await panel.locator('[data-auto-site]').check()
			await panel.getByRole('button', { name: 'Close voice panel', exact: true }).click()
			const search = page.getByRole('searchbox', { name: 'Search files' })
			await search.focus()
			await page.keyboard.press('Alt+j')
			await expect(panel).not.toBeVisible()
			await search.blur()
			const prevented = await page.evaluate(() => {
				const event = new KeyboardEvent('keydown', {
					key: 'j',
					code: 'KeyJ',
					altKey: true,
					bubbles: true,
					cancelable: true,
					isComposing: true,
				})
				return !document.body.dispatchEvent(event)
			})
			assert.equal(prevented, false)
			await expect(panel).not.toBeVisible()
			await page.keyboard.down('Alt')
			await page.keyboard.down('j')
			await page.keyboard.down('j')
			await page.keyboard.up('j')
			await page.keyboard.up('Alt')
			await expect(panel).toBeVisible()
			assert.deepEqual(await trackStates(), [])
			await start.press('Enter')
		}
		await expect(panel.locator('.v-signal.live')).toBeVisible()
		await page.screenshot({ path: join(evidence, 'device-listening-' + width + '.png') })
		await expect(page).toHaveURL(base + '/notes', { timeout: 18000 })
		await expect(page.locator('.notebook')).toBeVisible()
		if (android) {
			await page.waitForFunction(() => window.nativeJourney.calls.some((c) => c.action === 'session'))
			const actions = await page.evaluate(() => window.nativeJourney.calls.map((c) => c.action))
			assert.ok(actions.includes('clientInfo'))
			assert.ok(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth < 2))
			assert.equal(sockets[0].protocol, 'wss:')
			console.log('Android bridge + WSS; no document overflow', width)
		}
		await expect.poll(trackStates).toEqual(['ended'])
		assert.equal(sockets.length, 1)
		assert.ok((await sentPCM()) > 0 && sockets[0].events.includes('done'))
		assert.ok(sockets[0].captions > 1 && sockets[0].notes, 'Expect interim and final note transcript')
		await panel.getByRole('button', { name: 'Expand', exact: true }).click()
		await panel.getByRole('button', { name: 'Voice settings', exact: true }).click()
		await panel.locator('[data-voice-diagnostics]').click()
		await expect(panel.locator('.trace-row')).toHaveCount(1)
		await page.evaluate(() => {
			Object.defineProperty(navigator, 'clipboard', {
				configurable: true,
				value: { writeText: async (value) => (window.voiceJourneyTrace = value) },
			})
		})
		await panel.locator('[data-copy-trace]').click()
		const report = await page.evaluate(() => window.voiceJourneyTrace)
		const trace = JSON.parse(report).attempts[0]
		assert.equal(trace.source, 'balanced')
		assert.equal(trace.outcome, 'done')
		assert.equal(trace.path, 'direct')
		assert.ok(Number.isFinite(trace.routeMs))
		assert.ok(trace.responseMs >= trace.pauseMs + trace.asrMs)
		console.log('device command timings', width, JSON.stringify(trace))
		assert.ok(
			Number.isFinite(trace.asrMs) && Number.isFinite(trace.pauseMs) && Number.isFinite(trace.responseMs),
		)
		assert.ok(!report.includes('笔记') && !report.includes(base) && !report.includes('/notes'))
		await page.keyboard.press('Escape')
		await expect(panel).not.toBeVisible()
		assert.deepEqual(errors, [])
		await page.screenshot({ path: join(evidence, 'device-en-' + width + '.png') })
		console.log(
			width <= 390
				? 'device en PASS touch ' + width + ' actual Chromium media stream, mic closed and notes opened'
				: 'device en PASS Alt+J opens once, leaves editors and IME alone, keyboard starts real Chromium device PCM, stops and opens notes',
		)
	} catch (error) {
		await page.screenshot({ path: join(evidence, 'device-failure-' + width + '.png') }).catch(() => {})
		console.error('observed native device', await page.evaluate(() => window.voiceRig.deviceError))
		throw error
	} finally {
		await context.close()
	}
}

async function deviceTouch() {
	for (const width of [320, 390]) await device(width)
}
async function nativeTouch() {
	for (const width of [320, 390]) await device(width, true)
}
async function checkVoiceHeader(page, button, file) {
	await expect(button).toBeVisible()
	await button.tap({ trial: true })
	assert.equal(
		await button.evaluate((el) => {
			const { x, y, width, height } = el.getBoundingClientRect()
			return el.contains(document.elementFromPoint(x + width / 2, y + height / 2))
		}),
		true,
	)
	await page.screenshot({ path: join(evidence, file), animations: 'disabled' })
}

async function sentences() {
	const { context, headers, page, panel, start, tap, trackStates, errors, sockets, requests } = await open(
		'zh-CN',
		390,
	)
	const opened = []
	page.on('framenavigated', (frame) => {
		if (!frame.parentFrame()) opened.push(new URL(frame.url()).pathname)
	})
	const play = (clip) => page.evaluate((index) => window.voiceRig.play(index), clip)
	const command = panel.getByRole('textbox', { name: '输入指令' })
	const conversations = base + '/api/v2/ai/conversations'
	const unsent = page.locator('.ar-composer textarea')
	const draftWords = '帮我创建任务，明天带蓝色讲义'
	const correction = '打开日历不对打开网盘'
	try {
		const other = await context.request.post(conversations, { headers, data: { title: '另一条声音会话' } })
		assert.equal(other.status(), 201)
		const otherId = (await other.json()).id
		await page.goto(base + '/notes')
		await tap(page.getByRole('button', { name: '语音控制', exact: true }))
		await tap(panel.locator('.v-mode button').nth(2))
		await tap(start)
		await expect(panel.getByRole('status')).toContainText('等待说话')
		await play(1)
		await expect(page).toHaveURL(base + '/drive', { timeout: 18000 })
		assert.ok(!opened.includes('/calendar'), 'the tentative destination was opened')
		await expect(panel.locator('.v-heard')).toContainText(/不对/)
		assert.equal(
			normalize(await panel.locator('.v-heard').textContent()).replace(/吧$/u, ''),
			normalize(correction),
		)
		await play(2)
		await expect(page).toHaveURL(base + '/notes', { timeout: 18000 })
		assert.deepEqual(
			sockets.map(({ finals }) => finals),
			[['1', '2']],
		)
		await expect.poll(trackStates).toEqual(['live'])
		await tap(panel.locator('.v-stop'))
		await expect.poll(trackStates).toEqual(['ended'])

		await tap(panel.getByRole('button', { name: '展开', exact: true }))
		await command.fill('新建任务，密码是例子')
		await command.press('Enter')
		await expect(panel.getByRole('alert')).toContainText('敏感信息')
		await expect(panel.locator('.v-heard, [data-voice-draft], [data-navigation-draft]')).toHaveCount(0)
		await expect(command).toHaveValue('')
		assert.ok(!(await panel.innerHTML()).includes('密码是例子'))
		await command.fill(draftWords)
		await command.press('Enter')
		await expect(panel.locator('[data-voice-draft]')).toBeVisible()
		assert.equal(new URL(page.url()).pathname, '/notes')
		await tap(panel.locator('[data-voice-draft]'))
		await expect(panel).not.toBeVisible()
		await expect(unsent).toHaveValue(draftWords)
		const id = new URL(page.url()).searchParams.get('chat')
		assert.ok(id && id !== otherId && !decodeURIComponent(page.url()).includes(draftWords))
		const dictate = page.getByRole('button', { name: '语音输入', exact: true })
		await tap(dictate)
		await tap(panel.locator('.v-mode button').nth(2))
		await tap(start)
		await expect(panel.getByRole('status')).toContainText('等待说话')
		await play(0)
		await expect
			.poll(async () => normalize(await unsent.inputValue()), { timeout: 16000 })
			.toMatch(new RegExp('^' + normalize(draftWords + notes) + '吧?$'))
		const withNotes = await unsent.inputValue()
		await expect(panel.getByRole('status').filter({ hasText: '已加入草稿' })).toBeVisible()
		await play(2)
		await expect
			.poll(async () => normalize(await unsent.inputValue()), { timeout: 16000 })
			.toMatch(new RegExp('^' + normalize(withNotes + 'Please open note') + 's?$'))
		const bilingual = await unsent.inputValue()
		await play(3)
		await expect
			.poll(async () => normalize((await unsent.inputValue()).slice(bilingual.length)), { timeout: 18000 })
			.toMatch(/今天下午.{4,15}材料.{2,20}计划/)
		const confirmed = await unsent.inputValue()
		assert.ok(confirmed.startsWith(bilingual))
		const listening = sockets.at(-1)
		assert.equal(sockets.length, 2)
		assert.deepEqual(listening.finals, ['1', '2', '3'])
		assert.deepEqual(listening.commands, [
			{ action: 'control', engine: 'balanced', turns: true, personal: false },
			'commit',
			'commit',
			'commit',
		])
		const beforeOffline = sockets.length
		const beforeCaptions = listening.captions
		await play(3)
		await expect.poll(() => listening.captions).toBeGreaterThan(beforeCaptions)
		assert.equal(sockets.length, beforeOffline)
		assert.deepEqual(listening.finals, ['1', '2', '3'])
		await context.setOffline(true)
		await expect(panel.getByRole('alert')).toContainText('请检查网络')
		await expect.poll(trackStates).toEqual(['ended', 'ended'])
		await expect(unsent).toHaveValue(confirmed)
		await context.setOffline(false)
		await expect.poll(() => page.evaluate(() => navigator.onLine)).toBe(true)
		await tap(start)
		await expect(panel.getByRole('status')).toContainText('等待说话')
		assert.deepEqual(await trackStates(), ['ended', 'ended', 'live'])
		await checkVoiceHeader(
			page,
			page.getByRole('button', { name: '对话历史', exact: true }),
			'sentences-header-390.png',
		)
		const beforeSwitch = sockets.length
		await play(3)
		await expect.poll(() => sockets.length).toBe(beforeSwitch + 1)
		await expect.poll(() => sockets.at(-1)?.events.includes('transcript')).toBe(true)
		await tap(page.getByRole('button', { name: '对话历史', exact: true }))
		await tap(page.getByRole('link', { name: /另一条声音会话/ }))
		await expect(page).toHaveURL(base + '/ai?chat=' + otherId)
		await expect(panel).not.toBeVisible()
		await expect.poll(trackStates).toEqual(['ended', 'ended', 'ended'])
		await expect(unsent).toHaveValue('')
		await tap(page.getByRole('button', { name: '对话历史', exact: true }))
		await tap(page.getByRole('link', { name: /语音草稿/ }))
		await expect(page).toHaveURL(base + '/ai?chat=' + id)
		await expect(unsent).toHaveValue(confirmed)
		for (const chat of [id, otherId]) {
			const response = await context.request.get(conversations + '/' + chat, { headers })
			assert.equal(response.status(), 200)
			assert.equal((await response.json()).turns?.length ?? 0, 0)
		}
		assert.ok(
			!requests.some(([method, path]) => method === 'POST' && /(?:intent|turns|dictation)$/.test(path)),
		)
		assert.ok(!requests.some(([, path]) => path.endsWith('/transcribe')), 'unexpected recognition fallback')
		assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false)
		assert.deepEqual(errors, [])
		await page.screenshot({ path: join(evidence, 'sentences-zh-390.png') })
		console.log(
			'sentences zh 390 PASS correction, two numbered navigation turns on one true socket, bilingual unsent draft, live network interruption and chat switch',
		)
	} catch (error) {
		await page.screenshot({ path: join(evidence, 'sentences-failure.png') }).catch(() => {})
		console.error('observed speech events', sockets, 'routes', opened)
		throw error
	} finally {
		await context.close()
	}
}

async function routing() {
	const { context, page, panel, start, tap, trackStates, sentPCM, errors, sockets } = await open('en', 1366)
	const moduleReady = Promise.withResolvers()
	try {
		await page.goto(base + '/drive')
		await page.route(/\/assets\/Dashboard-[\w-]+\.js$/, async (route) => {
			await moduleReady.promise
			await route.continue()
		})
		await tap(page.getByRole('button', { name: 'Voice control', exact: true }))
		await tap(panel.locator('.v-mode button').nth(2))
		await tap(start)
		await expect(panel.getByRole('status')).toContainText('Ready')
		await page.evaluate(() => window.voiceRig.play(0))
		await expect.poll(() => sockets.at(-1)?.events.includes('transcript')).toBe(true)
		assert.ok((await sentPCM()) > 0 && !sockets.at(-1).events.includes('transcript:final'))
		await tap(page.getByRole('link', { name: 'Astering', exact: true }))
		await expect(
			panel.getByRole('status', { name: '' }).filter({ hasText: 'Recognition paused' }),
		).toBeVisible()
		await expect.poll(() => sockets[0].closed).toBe(true)
		await expect.poll(() => page.evaluate(() => window.voiceRig.playing)).toBe(0)
		const sent = await sentPCM()
		await page.evaluate(() => window.voiceRig.play(0))
		await expect.poll(() => page.evaluate(() => window.voiceRig.playing)).toBe(0)
		assert.equal(await sentPCM(), sent)
		assert.equal(sockets.length, 1)
		await expect(page).toHaveURL(base + '/drive')
		const stay = page.locator('[data-navigation-state] button[aria-label="Stay here"]')
		await stay.click({ trial: true })
		await expect(page.locator('[data-navigation-state]')).toContainText('Workspace')
		assert.ok((await stay.boundingBox()).y > (await panel.boundingBox()).height)
		await page.screenshot({ path: join(evidence, 'routing-waiting.png') })
		moduleReady.resolve()
		await expect(page).toHaveURL(base + '/')
		console.log('Actual site recognizer had a partial before the user clicked home')
		await expect(panel.locator('.v-output')).toContainText('Previous phrase discarded')
		await expect.poll(() => sockets.at(-1).closed).toBe(true)
		assert.ok(!sockets.at(-1).events.includes('transcript:final'))
		await expect(page).toHaveURL(base + '/')
		assert.deepEqual(await trackStates(), ['live'])
		await expect(panel.getByRole('status').filter({ hasText: 'Ready' })).toBeVisible()
		// Native capture must pass a local quiet boundary before another command.
		await expect.poll(() => page.evaluate(() => window.voiceRig.playing)).toBe(0)
		await page.waitForTimeout(500)
		await page.evaluate(() => window.voiceRig.play(0))
		await expect(page).toHaveURL(base + '/notes', { timeout: 18000 })
		assert.deepEqual(
			sockets.map(({ finals }) => finals),
			[[], ['1']],
		)
		assert.deepEqual(await trackStates(), ['live'])
		await tap(panel.locator('.v-stop'))
		await expect.poll(trackStates).toEqual(['ended'])

		await tap(panel.getByRole('button', { name: 'Expand', exact: true }))
		await tap(panel.locator('.v-mode button').first())
		await tap(start)
		await expect(panel.getByRole('status')).toContainText('Ready')
		await page.evaluate(() => window.voiceRig.play(0))
		await expect.poll(() => sockets.length).toBe(3)
		await expect.poll(() => sockets[2].events.includes('transcript')).toBe(true)
		await tap(page.getByRole('link', { name: 'Astering', exact: true }))
		await expect(page).toHaveURL(base + '/')
		await expect(panel.getByRole('alert')).toContainText(/Recording stopped .*page change/)
		await expect.poll(trackStates).toEqual(['ended', 'ended'])
		await expect.poll(() => sockets[2].closed).toBe(true)
		assert.equal(sockets.length, 3)
		assert.ok(!sockets[2].events.includes('done'))
		assert.deepEqual(errors, [])
		await page.screenshot({ path: join(evidence, 'routing-en.png') })
		console.log(
			'routing en PASS drop old genuine partial, same mic recognizes the next phrase, single recording releases on route change',
		)
	} catch (error) {
		await page.screenshot({ path: join(evidence, 'routing-failure.png') }).catch(() => {})
		console.error('observed speech events', sockets, 'route', new URL(page.url()).pathname)
		throw error
	} finally {
		moduleReady.resolve()
		await context.close()
	}
}

async function account() {
	const { context, page, panel, start, tap, trackStates, errors, sockets } = await open('en', 390)
	try {
		await page.goto(base + '/drive')
		await page.evaluate(() => (window.voiceJourneyDocument = true))
		await tap(page.getByRole('button', { name: 'Voice control', exact: true }))
		await tap(panel.getByRole('button', { name: 'Voice settings' }))
		const recognizer = panel.locator('select').first()
		await expect(recognizer).toHaveValue('site/balanced')
		await recognizer.selectOption('site/clear')
		await expect(recognizer).toHaveValue('site/clear')
		await tap(panel.getByRole('button', { name: 'Voice settings' }))
		await tap(panel.locator('.v-mode button').nth(2))
		await tap(start)
		await expect(panel.getByRole('status')).toContainText('Ready')
		await expect.poll(trackStates).toEqual(['live'])
		await page.evaluate(() => window.voiceRig.play(0))
		await expect.poll(() => sockets.at(-1)?.events.includes('transcript')).toBe(true)
		await tap(page.locator('.identity'))
		await tap(page.getByRole('button', { name: 'Remember and switch', exact: true }))
		await expect(panel).not.toBeVisible()
		await expect.poll(trackStates).toEqual(['ended'])
		await expect.poll(() => sockets.at(-1).closed).toBe(true)
		const signIn = page.getByRole('button', { name: /Sign in|登录/ })
		await page.locator('input[autocomplete=username]').fill('reader')
		await page.locator('#password').fill(password)
		const next = page.waitForResponse(
			(r) => new URL(r.url()).pathname === '/api/v2/login' && r.request().method() === 'POST',
		)
		await tap(signIn)
		const login = await next
		assert.equal(login.status(), 200)
		assert.equal(await page.evaluate(() => window.voiceJourneyDocument), true)
		const account = await context.request.get(base + '/api/v2/user', {
			headers: { Authorization: 'Bearer ' + (await login.json()).token },
		})
		assert.equal(account.status(), 200)
		assert.equal((await account.json()).username, 'reader')
		await tap(page.getByRole('button', { name: /^(Voice control|语音控制)$/ }))
		await tap(panel.getByRole('button', { name: /^(Voice settings|语音设置)$/ }))
		await expect(panel.locator('select').first()).toHaveValue('site/balanced')
		await expect(panel.locator('.v-heard')).toHaveCount(0)
		await expect(panel.locator('[data-approve-command]')).toHaveCount(0)
		assert.equal(sockets.length, 1)
		assert.deepEqual(await trackStates(), ['ended'])
		assert.deepEqual(errors, [])
		await page.screenshot({ path: join(evidence, 'account-after-switch-390.png') })
		console.log(
			'account 390 PASS switched two actual accounts in one document, closed old speech transport and mic, new account uses its own source',
		)
	} catch (error) {
		await page.screenshot({ path: join(evidence, 'account-failure.png') }).catch(() => {})
		throw error
	} finally {
		await context.close()
	}
}

async function quiet() {
	const { context, page, panel, start, tap, trackStates, sentPCM, errors, sockets, requests } = await open(
		'zh-CN',
		320,
	)
	const play = (clip) => page.evaluate((index) => window.voiceRig.play(index), clip)
	const paths = []
	page.on('framenavigated', (frame) => {
		if (!frame.parentFrame()) paths.push(new URL(frame.url()).pathname)
	})
	try {
		await page.goto(base + '/')
		await tap(page.getByRole('button', { name: '语音控制', exact: true }))
		await tap(panel.locator('.v-mode button').nth(2))
		await tap(start)
		await expect(panel.getByRole('status')).toContainText('等待说话')
		await play(1)
		await expect(page).toHaveURL(base + '/drive', { timeout: 18000 })
		assert.deepEqual(
			sockets.map(({ finals }) => finals),
			[['1']],
		)
		assert.ok((await sentPCM()) > 0)
		const now = await page.evaluate(() => performance.now())
		await page.waitForFunction((began) => performance.now() - began >= 7800, now, { timeout: 10000 })
		assert.deepEqual(await trackStates(), ['live'])
		assert.deepEqual(
			sockets.map(({ finals }) => finals),
			[['1']],
		)
		assert.equal(sockets[0].closed, false)
		await expect(page).toHaveURL(base + '/drive')
		await play(2)
		await expect(page).toHaveURL(base + '/notes', { timeout: 18000 })
		assert.deepEqual(
			sockets.map(({ finals }) => finals),
			[['1', '2']],
		)
		await expect.poll(() => sockets[0].closed, { timeout: 19000 }).toBe(true)
		assert.deepEqual(await trackStates(), ['live'])
		await expect(panel.getByRole('status').filter({ hasText: '等待说话' })).toBeVisible()
		await play(4)
		await expect(panel).not.toBeVisible({ timeout: 18000 })
		await expect.poll(trackStates).toEqual(['ended'])
		await expect.poll(() => sockets.at(-1)?.closed).toBe(true)
		assert.deepEqual(
			sockets.map(({ finals }) => finals),
			[['1', '2'], ['1']],
		)
		assert.deepEqual(
			paths.filter((path) => path !== '/'),
			['/drive', '/notes'],
		)
		assert.ok(!requests.some(([method, path]) => method === 'POST' && /intent|transcribe/.test(path)))
		assert.deepEqual(errors, [])
		console.log(
			'quiet zh 320 PASS actual corrective command, 7.8 s quiet reuse, idle socket release, new voice stop on same mic',
		)
	} catch (error) {
		await page.screenshot({ path: join(evidence, 'quiet-failure.png') }).catch(() => {})
		console.error('quiet paths and public socket status', paths, sockets)
		throw error
	} finally {
		await context.close()
	}
}

async function keyboard() {
	const { context, headers, page, panel, sockets, trackStates, errors } = await open('en', 1366)
	const input = panel.getByRole('textbox', { name: 'Type a command' })
	const choices = panel.locator('.v-body > ol button')
	const notesPath = base + '/api/v2/notes'
	try {
		const byTitle = new Map()
		for (const title of ['North instrument log', 'East instrument log']) {
			const note = await context.request.post(notesPath, {
				headers,
				data: { title, content: 'Synthetic log.' },
			})
			assert.equal(note.status(), 201)
			byTitle.set(title, (await note.json()).id)
		}
		const sent = []
		page.on('request', (request) => {
			const url = new URL(request.url())
			if (url.pathname === '/api/v2/notes/lookup') sent.push({ search: url.search, method: request.method() })
		})
		await page.goto(base + '/')
		await expect(page.getByRole('button', { name: 'Voice control', exact: true })).toBeVisible()
		await page.keyboard.press('Alt+J')
		await expect(input).toBeFocused()
		await input.fill('打开我今天写的笔记')
		await input.press('Enter')
		await expect(choices).toHaveCount(2)
		const chosen = choices.last()
		const title = (
			await chosen
				.locator('span')
				.first()
				.evaluate((node) => node.firstChild.textContent)
		).trim()
		assert.ok(byTitle.has(title))
		await expect(input).toBeFocused()
		await input.evaluate((node) => {
			node.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, isComposing: true, key: 'ArrowDown' }))
		})
		await expect(input).toBeFocused()
		await input.press('ArrowDown')
		await expect(choices.first()).toBeFocused()
		await page.keyboard.press('ArrowUp')
		await expect(input).toBeFocused()
		await page.keyboard.press('ArrowDown')
		await page.keyboard.press('ArrowDown')
		await expect(chosen).toBeFocused()
		await expect(page).toHaveURL(base + '/')
		await page.keyboard.press('Enter')
		await expect(page).toHaveURL(base + '/notes/' + byTitle.get(title))
		assert.deepEqual(sent, [{ search: '', method: 'POST' }])
		assert.deepEqual(await trackStates(), [])
		assert.deepEqual(sockets, [])
		assert.deepEqual(errors, [])
		console.log(
			'keyboard en PASS Alt+J focuses entry, real note list, IME leaves focus alone, arrows and Enter choose',
		)
	} catch (error) {
		await page.screenshot({ path: join(evidence, 'keyboard-failure.png') }).catch(() => {})
		throw error
	} finally {
		await context.close()
	}
}

async function passage() {
	const { context, headers, page, panel, tap, sockets, trackStates, errors } = await open('zh-CN', 390)
	const api = base + '/api/v2'
	const launch = page.getByRole('button', { name: '语音控制', exact: true })
	const command = panel.getByRole('textbox', { name: '输入指令' })
	const match = page.locator('.match[data-segment]')
	try {
		const settings = await context.request.patch(api + '/user/settings/general', {
			headers,
			data: { timezone: 'UTC' },
		})
		assert.ok(settings.ok())
		const yesterday = new Date(Date.now() - 86400000).toISOString().slice(0, 10)
		async function create(title) {
			const answer = await context.request.post(api + '/notes', { headers, data: { title } })
			assert.ok(answer.ok())
			return (await answer.json()).id
		}
		async function add(note, hour, text) {
			const answer = await context.request.post(`${api}/notes/${note}/segments/import`, {
				headers,
				data: {
					client_id: randomUUID(),
					recording_id: randomUUID(),
					text,
					start_ms: 0,
					end_ms: 900,
					recording_offset_ms: 0,
					recording_started_at: yesterday + 'T' + hour + ':15:00Z',
					timezone: 'UTC',
				},
			})
			assert.ok(answer.ok())
		}
		const classId = await create('Workshop')
		const teamId = await create('Team meeting')
		await add(classId, '09', '基础力学第一讲')
		await add(classId, '14', '新内容')
		await add(classId, '15', '基础力学第二讲')
		await add(teamId, '20', '年度考核')
		await add(classId, '10', '晚到的分句')
		const requests = []
		page.on('request', (request) => {
			const url = new URL(request.url())
			if (url.pathname.startsWith('/api/v2/')) requests.push([request.method(), url.pathname, url.search])
		})
		await page.goto(base + '/')
		await tap(launch)
		await command.fill('昨天下午我说到基础力学的那段录音')
		await command.press('Enter')
		await expect(page).toHaveURL(
			(url) => url.pathname === '/notes/' + classId && url.searchParams.get('section') === 'transcript',
		)
		await expect(match).toContainText('基础力学第二讲')
		await expect(match).toBeInViewport({ ratio: 0.95 })
		await expect
			.poll(() =>
				match.locator('p').evaluate((node) => {
					const rect = node.getBoundingClientRect()
					return node.contains(document.elementFromPoint(rect.left + 5, rect.top + rect.height / 2))
				}),
			)
			.toBe(true)
		await expect(page.getByRole('region', { name: '原始分段' }).locator('input:checked')).toHaveCount(0)
		await page.screenshot({ path: join(evidence, 'passage-highlight-390.png') })
		if (await panel.isVisible()) await tap(panel.getByRole('button', { name: '关闭语音面板' }))
		await tap(launch)
		await command.fill('上一次录音的内容在哪')
		await command.press('Enter')
		await expect(page).toHaveURL(
			(url) => url.pathname === '/notes/' + teamId && url.searchParams.has('segment'),
		)
		await expect(match).toContainText('年度考核')
		assert.deepEqual(
			requests.filter(([, path]) => path.endsWith('/notes/lookup')),
			[
				['POST', '/api/v2/notes/lookup', ''],
				['POST', '/api/v2/notes/lookup', ''],
			],
		)
		assert.ok(!requests.some(([, path]) => /navigation\/intent|\/speech\/|\/transcribe/.test(path)))
		assert.deepEqual(await trackStates(), [])
		assert.deepEqual(sockets, [])
		assert.deepEqual(errors, [])
		console.log(
			'passage zh 390 PASS account-time match and last actual recording delivered from real Notes without audio capture',
		)
	} catch (error) {
		await page.screenshot({ path: join(evidence, 'passage-failure.png') }).catch(() => {})
		throw error
	} finally {
		await context.close()
	}
}

async function decline() {
	const { context, headers, page, panel, start, tap, trackStates, errors, sockets, requests } = await open(
		'zh-CN',
		390,
	)
	const play = (clip) => page.evaluate((index) => window.voiceRig.play(index), clip)
	const lookups = []
	page.on('request', (req) => {
		const url = new URL(req.url())
		if (url.pathname === '/api/v2/notes' && req.method() === 'GET') {
			lookups.push(url.searchParams.get('q'))
		}
	})
	try {
		for (const words of ['First classroom', 'Second classroom']) {
			const note = await context.request.post(base + '/api/v2/notes', {
				headers,
				data: { title: '研究计划', content: words },
			})
			assert.ok(note.ok())
		}
		await page.goto(base + '/')
		await tap(page.getByRole('button', { name: '语音控制', exact: true }))
		await tap(panel.locator('.v-mode button').nth(2))
		await tap(start)
		await expect(panel.getByRole('status')).toContainText('等待说话')
		await play(5)
		await expect(panel.locator('.v-body > ol button')).toHaveCount(2, { timeout: 18000 })
		assert.ok(lookups.includes('研究计划'))
		await expect(page).toHaveURL(base + '/')
		await play(6)
		await expect.poll(() => sockets[0]?.finals.length).toBe(2)
		await expect(panel.locator('.v-output')).toContainText('已取消本次候选。')
		await expect(panel.locator('.v-body > ol button')).toHaveCount(0)
		assert.deepEqual(await trackStates(), ['live'])
		await expect(page).toHaveURL(base + '/')
		await play(7)
		await expect(page).toHaveURL(base + '/drive', { timeout: 18000 })
		await play(4)
		await expect(panel).not.toBeVisible({ timeout: 18000 })
		await expect.poll(trackStates).toEqual(['ended'])
		assert.deepEqual(
			sockets.map(({ finals }) => finals),
			[['1', '2', '3', '4']],
		)
		assert.ok(!requests.some(([method, path]) => method === 'POST' && /intent|transcribe/.test(path)))
		assert.deepEqual(errors, [])
		console.log(
			'decline zh 390 PASS genuine ambiguous note, local rejection kept same mic and socket, explicit stop closed',
		)
	} catch (error) {
		await page.screenshot({ path: join(evidence, 'decline-failure.png') }).catch(() => {})
		console.error('synthetic title lookup', lookups, await panel.locator('.v-heard').allTextContents())
		console.error('decline public socket status', sockets)
		throw error
	} finally {
		await context.close()
	}
}

async function dock() {
	const { context, page, panel, start, tap, trackStates, errors, sockets, requests } = await open('en', 320)
	const play = (clip) => page.evaluate((index) => window.voiceRig.play(index), clip)
	const floating = page.getByRole('dialog', { name: 'Arona panel', exact: true })
	const launch = page.getByRole('button', { name: 'Open Arona panel', exact: true })
	const draft = floating.locator('.ar-composer textarea')
	try {
		await page.goto(base + '/drive')
		await tap(launch)
		await floating.getByRole('button', { name: 'Dictate', exact: true }).press('Space')
		const settings = panel.getByRole('button', { name: 'Voice settings', exact: true })
		await expect(settings).toBeEnabled()
		await tap(settings)
		const source = panel.getByLabel('Speech recognition')
		await expect(source).toHaveValue('site/balanced')
		await expect(source.locator('option:checked')).toHaveText('Site · Balanced · Live')
		await tap(settings)
		await tap(panel.locator('.v-mode button').nth(2))
		await start.press('Enter')
		await expect(panel.getByRole('status')).toContainText('Ready')
		await play(0)
		await expect
			.poll(async () => normalize(await draft.inputValue()), { timeout: 16000 })
			.toMatch(new RegExp('^' + normalize(notes) + '吧?$'))
		const confirmed = await draft.inputValue()
		assert.equal(sockets.length, 1)
		const [wire] = sockets
		assert.deepEqual(wire.finals, ['1'])
		assert.deepEqual(wire.commands, [
			{ action: 'control', engine: 'balanced', turns: true, personal: false },
			'commit',
		])
		const original = await draft.elementHandle()
		await checkVoiceHeader(
			page,
			floating.getByRole('button', { name: 'Minimize', exact: true }),
			'dock-header-320.png',
		)
		await checkVoiceHeader(
			page,
			floating.getByRole('button', { name: 'Conversation history', exact: true }),
			'dock-history-320.png',
		)
		const captions = wire.captions
		await play(3)
		await expect.poll(() => wire.captions).toBeGreaterThan(captions)
		assert.equal(sockets.length, 1)
		assert.deepEqual(wire.finals, ['1'])
		await expect(draft).toHaveValue(confirmed)
		await tap(floating.getByRole('button', { name: 'Minimize', exact: true }))
		await expect(floating).not.toBeVisible()
		await expect(panel).not.toBeVisible()
		await expect.poll(trackStates).toEqual(['ended'])
		await expect.poll(() => wire.closed).toBe(true)
		assert.deepEqual(wire.finals, ['1'])
		await tap(launch)
		await expect(draft).toHaveValue(confirmed)
		assert.ok(await draft.evaluate((node, before) => node === before, original))
		await original.dispose()
		assert.deepEqual(await trackStates(), ['ended'])
		await floating.getByRole('button', { name: 'Dictate', exact: true }).press('Enter')
		await expect(start).toBeVisible()
		assert.deepEqual(await trackStates(), ['ended'])
		assert.equal(sockets.length, 1)
		await start.press('Enter')
		await expect(panel.getByRole('status')).toContainText('Ready')
		await play(3)
		await expect.poll(() => sockets[1]?.captions ?? 0).toBeGreaterThan(0)
		assert.deepEqual(sockets[1].finals, [])
		await page.keyboard.press('Escape')
		await expect(panel).not.toBeVisible()
		await expect(floating).toBeVisible()
		await expect.poll(trackStates).toEqual(['ended', 'ended'])
		await expect.poll(() => sockets[1].closed).toBe(true)
		assert.deepEqual(sockets[1].finals, [])
		await expect(draft).toHaveValue(confirmed)
		await floating.getByRole('button', { name: 'Dictate', exact: true }).press('Space')
		await start.press('Enter')
		await expect(panel.getByRole('status')).toContainText('Ready')
		await play(0)
		await expect.poll(() => page.evaluate(() => window.voiceRig.playing)).toBe(0)
		await panel.getByRole('button', { name: 'Stop and transcribe', exact: true }).press('Enter')
		await expect.poll(trackStates).toEqual(['ended', 'ended', 'ended'])
		await expect.poll(() => sockets[2]?.finals).toEqual(['1'])
		await expect.poll(() => sockets[2].closed).toBe(true)
		await expect
			.poll(async () => normalize(await draft.inputValue()))
			.toMatch(new RegExp('^' + normalize(confirmed + notes) + '吧?$'))
		assert.ok(
			!requests.some(([method, path]) => method === 'POST' && /messages|intent|transcribe/.test(path)),
		)
		assert.deepEqual(errors, [])
		await page.screenshot({ path: join(evidence, 'dock-confirmed-draft-320.png') })
		console.log(
			'dock en 320 PASS site turns reuse one socket, keyboard start/stop and Escape/minimize preserve confirmed draft',
		)
	} catch (error) {
		await page.screenshot({ path: join(evidence, 'dock-dictation-failure.png') }).catch(() => {})
		console.error('dock public socket status', sockets)
		throw error
	} finally {
		await context.close()
	}
}

async function hold() {
	const { context, page, panel, start, tap, trackStates, errors, sockets, requests } = await open('en', 320)
	const floating = page.getByRole('dialog', { name: 'Arona panel', exact: true })
	const trigger = floating.getByRole('button', { name: 'Dictate', exact: true })
	const draft = floating.locator('.ar-composer textarea')
	const cdp = await context.newCDPSession(page)
	const touch = (type, touchPoints = []) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints })
	async function press() {
		await trigger.scrollIntoViewIfNeeded()
		const box = await trigger.boundingBox()
		assert.ok(box)
		const point = { x: box.x + box.width / 2, y: box.y + box.height / 2 }
		await touch('touchStart', [point])
		return point
	}
	async function listen(index, tracks) {
		await expect.poll(trackStates).toEqual(tracks)
		await expect(panel.getByRole('status')).toContainText('Release to insert')
		await page.evaluate(() => window.voiceRig.play(0))
		await expect.poll(() => sockets[index]?.events.includes('transcript')).toBe(true)
		assert.deepEqual(sockets[index].finals, [])
	}
	try {
		await page.goto(base + '/drive')
		await tap(page.getByRole('button', { name: 'Open Arona panel', exact: true }))
		await expect(draft).toHaveValue('')
		await tap(trigger)
		await expect(start).toBeVisible()
		assert.deepEqual(await trackStates(), [])
		await tap(panel.getByRole('button', { name: 'Close voice panel', exact: true }))

		await press()
		await listen(0, ['live'])
		// A partial transcript can arrive mid-word. Keep holding until
		// the entire source has played, as a user finishing the phrase would.
		await page.waitForFunction(() => window.voiceRig.playing === 0)
		await expect(draft).toHaveValue('')
		await touch('touchEnd')
		await expect
			.poll(async () => normalize(await draft.inputValue()))
			.toMatch(new RegExp(`^${normalize(notes)}吧?$`))
		const confirmed = await draft.inputValue()
		await expect(panel).not.toBeVisible()
		await expect.poll(trackStates).toEqual(['ended'])
		await expect.poll(() => sockets[0].closed).toBe(true)
		assert.equal(sockets[0].finals.length, 1)

		const point = await press()
		await listen(1, ['ended', 'live'])
		await touch('touchMove', [{ ...point, y: point.y - 100 }])
		await touch('touchEnd')
		await expect(panel).not.toBeVisible()
		await expect.poll(trackStates).toEqual(['ended', 'ended'])
		await expect.poll(() => sockets[1].closed).toBe(true)
		assert.deepEqual(sockets[1].finals, [])
		await expect(draft).toHaveValue(confirmed)

		await page.evaluate(() => (window.voiceRig.defer = true))
		await press()
		await expect.poll(() => page.evaluate(() => typeof window.voiceRig.allow)).toBe('function')
		await touch('touchEnd')
		await page.evaluate(() => window.voiceRig.allow())
		await expect(panel).not.toBeVisible()
		await expect.poll(trackStates).toEqual(['ended', 'ended', 'ended'])
		await expect(draft).toHaveValue(confirmed)
		assert.equal(sockets.length, 2)
		assert.ok(
			!requests.some(([method, path]) => method === 'POST' && /messages|intent|transcribe/.test(path)),
		)
		assert.deepEqual(errors, [])
		console.log(
			'hold en 320 PASS release appended once, swipe and late permission discarded, all tracks ended',
		)
	} catch (error) {
		await page.screenshot({ path: join(evidence, 'hold-dictation-failure.png') }).catch(() => {})
		console.error('hold public socket status', sockets)
		throw error
	} finally {
		await cdp.detach()
		await context.close()
	}
}

async function answers() {
	const { handsFree } = await import('./voice-answers.mjs')
	await handsFree({ ...(await open('zh-CN', 390)), base, evidence, samples: config.answers, expect })
}
try {
	const cases = {
		answers,
		recovery,
		aliases,
		device,
		deviceTouch,
		nativeTouch,
		sentences,
		routing,
		account,
		quiet,
		dock,
		keyboard,
		passage,
		decline,
		hold,
	}
	const failures = []
	for (const name of config.cases) {
		assert.ok(Object.hasOwn(cases, name))
		try {
			await cases[name]()
		} catch (error) {
			failures.push(name)
			console.error(name, error)
		}
	}
	assert.deepEqual(failures, [], 'failed voice journeys')
} finally {
	await browser.close()
}
