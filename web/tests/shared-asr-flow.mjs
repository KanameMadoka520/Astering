import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { chromium, firefox, webkit, expect } from '@playwright/test'

const { site, password, chat, note, receiver, lecture, office, width, zh, legacy, verify_open, verify_active } = JSON.parse(
	readFileSync(0, 'utf8'),
)
const local = new URL(site)
assert.equal(local.hostname, '127.0.0.1')
assert.equal(local.origin, site)
assert.equal(local.protocol, 'http:')
const engine = process.env.ENGINE
const browser = await { chromium, firefox, webkit }[engine].launch({
	executablePath: process.env.BROWSER_PATH,
})
try {
	const context = await browser.newContext({
		viewport: { width, height: 844 },
		hasTouch: width < 500,
		locale: zh ? 'zh-CN' : 'en-US',
		serviceWorkers: 'block',
	})
	await context.route('**/*', (route) =>
		new URL(route.request().url()).origin === site ? route.continue() : route.abort(),
	)
	await context.routeWebSocket(
		(url) => url.host !== new URL(site).host,
		(socket) => socket.close(),
	)
	if (legacy) {
		const result = await context.request.post(site + '/api/v2/login', {
			data: { username: 'reader', password },
		})
		assert.equal(result.status(), 200)
		const { token } = await result.json()
		await context.addInitScript(
			({ origin, token }) => {
				if (location.origin !== origin) return
				localStorage.setItem('API_URL', origin)
				localStorage.setItem('token', token)
				Object.assign(window, { API_URL: origin })
			},
			{ origin: site, token },
		)
	}
	await context.addInitScript(
		({ wpe }) => {
			const observed = (window.asrFlow = { connections: [], bytes: 0, closed: 0, tracks: [], requested: 0, bound: [] })
			const send = WebSocket.prototype.send
			const seen = new WeakSet()
			WebSocket.prototype.send = function (data) {
				if (new URL(this.url).pathname === '/api/v2/ai/speech/live') {
					if (!seen.has(this)) {
						seen.add(this)
						this.addEventListener('close', () => observed.closed++)
					}
					if (typeof data === 'string') {
						const frame = JSON.parse(data)
						if (frame.action === 'start') {
							observed.connections.push(frame.connection_id)
							observed.bound.push({
								version: frame.connection_version?.length === 64,
								follows: frame.follow_default === true,
							})
						}
					} else if (data instanceof ArrayBuffer) observed.bytes += data.byteLength
				}
				return send.call(this, data)
			}
			const tone = (audio) => {
				const src = audio.createOscillator()
				const level = audio.createGain()
				src.type = 'triangle'
				src.frequency.value = 270
				level.gain.value = 0.46
				src.connect(level)
				src.start()
				return level
			}
			if (wpe) {
				const source = AudioContext.prototype.createMediaStreamSource
				AudioContext.prototype.createMediaStreamSource = function (stream) {
					const input = source.call(this, stream)
					return stream === observed.source?.out.stream && stream.active ? tone(this) : input
				}
			}
			Object.defineProperty(navigator, 'mediaDevices', {
				value: {
					getUserMedia: async () => {
						observed.requested++
						const ac = new AudioContext()
						const out = ac.createMediaStreamDestination()
						tone(ac).connect(out)
						observed.source = { ac, out }
						if (ac.state === 'suspended') await ac.resume()
						observed.tracks.push(out.stream.getAudioTracks()[0])
						return out.stream
					},
				},
			})
		},
		{ wpe: engine === 'webkit' },
	)
	const settings = await context.newPage()
	const page = await context.newPage()
	let subscribed = false
	let updates = 0
	let unexpectedUpdates = 0
	page.on('websocket', (socket) => {
		if (new URL(socket.url()).pathname !== '/api/v2/ws') return
		socket.on('framereceived', ({ payload }) => {
			if (typeof payload !== 'string') return
			const frame = JSON.parse(payload)
			if (frame.action === 'auth.success' && frame.subscribed?.includes('ai.connections.changed'))
				subscribed = true
			if (frame.event !== 'ai.connections.changed') return
			if (frame.data?.user_id === receiver && Object.keys(frame.data).length === 1) updates++
			else unexpectedUpdates++
		})
		socket.on('close', () => (subscribed = false))
	})
	const click = (node) => (width < 500 ? node.tap() : node.click())
	const route = '/user/settings/ai?tab=' + (legacy ? 'roles' : 'transcription')
	const role = settings.locator(
		legacy ? '[aria-describedby="ai-role-transcription-hint"]' : '[data-default-role=transcription]',
	)
	const panel = page.locator('dialog.voice-unit')
	const input = page.locator(legacy ? '.composer textarea' : '.ar-composer textarea')
	const chosen = panel
		.locator('label')
		.filter({ hasText: zh ? /^语音识别/ : /^Speech recognition/ })
		.locator('select')
	const observed = () =>
		page.evaluate(() => ({
			connections: window.asrFlow.connections,
			count: window.asrFlow.tracks.length,
			bytes: window.asrFlow.bytes,
			closed: window.asrFlow.closed,
			bound: window.asrFlow.bound,
		}))
	async function audioStarted(previous = 0) {
		try {
			await expect.poll(async () => (await observed()).bytes, { timeout: 10000 }).toBeGreaterThan(previous + 15500)
		} catch (error) {
			const { count, closed, connections } = await observed()
			const context = await page.evaluate(() => ({
				visible: !document.hidden,
				audio: window.asrFlow.source?.ac.state,
				tracks: window.asrFlow.tracks.map((track) => track.readyState),
				requested: window.asrFlow.requested,
			}))
			console.error(
				'Captured tracks, socket starts, socket closes',
				count,
				connections.length,
				closed,
				context,
			)
			throw error
		}
	}
	const button = (root, en, cn) => root.getByRole('button', { name: zh ? cn : en, exact: true })
	async function setDefault(id) {
		await settings.bringToFront()
		const endpoint = legacy ? '/api/v2/ai/settings' : '/api/v2/ai/settings/shared-choice'
		const response = settings.waitForResponse(
			(response) => response.url().endsWith(endpoint) && response.request().method() === 'POST',
		)
		await role.selectOption(id)
		if (legacy) await click(settings.locator('.model-roles [type=submit]'))
		const saved = await response
		assert.ok(saved.ok())
		assert.ok((await saved.json()).transcription === id)
		await expect(role).toHaveValue(id)
	}
	async function openDictation() {
		await page.bringToFront()
		await click(button(page.locator('.ar-composer'), 'Dictate', '语音输入'))
		await expect(panel).toBeVisible()
		const settingsButton = button(panel, 'Voice settings', '语音设置')
		await expect(settingsButton).toBeEnabled()
		if ((await settingsButton.getAttribute('aria-expanded')) === 'false') await click(settingsButton)
		await expect(chosen.locator('option').filter({ hasText: 'Office speech' })).toHaveCount(1)
	}
	const selectedId = async () => {
		const value = await chosen.inputValue()
		return value.startsWith('[') ? JSON.parse(value)[0] : value
	}
	async function closeDictation() {
		await click(button(panel, 'Close voice panel', '关闭语音面板'))
		await expect(panel).toHaveCount(0)
	}
	await settings.goto(site + route)
	if (!legacy) {
		await settings.locator('input[autocomplete=username]').fill('reader')
		await settings.locator('#password').fill(password)
		await click(settings.locator('button[type=submit]'))
	}
	await expect(role).toHaveValue('')
	await setDefault(lecture)
	await page.bringToFront()
	await page.goto(site + '/ai?chat=' + chat)
	const draft = zh ? '保留这份原稿' : 'Keep this draft'
	await input.fill(draft)
	if (legacy) {
		const mic = page.locator('.speech-input-control__mic')
		await expect(mic).toHaveAttribute('aria-disabled', 'false')
		await setDefault(office)
		const refreshed = page.waitForResponse(
			async (response) =>
				response.url().endsWith('/api/v2/ai/settings') &&
				response.request().method() === 'GET' &&
				response.ok() &&
				(await response.json()).transcription === office,
		)
		await page.bringToFront()
		// Headless .81 doesn't reliably refetch on tab activation. Reopen
		// the same saved conversation to exercise its normal cold entry.
		await page.reload()
		await refreshed
		await input.fill(draft)
		await click(mic)
		await audioStarted()
		await click(mic)
		await expect(input).toHaveValue(/星图 meeting/)
		await expect.poll(async () => (await observed()).closed).toBe(1)
		assert.ok((await observed()).connections.length === 1 && (await observed()).connections[0] === office)
		assert.ok((await input.inputValue()).startsWith(draft))
		console.log(
			'PASS .81 uses the new shared default on reopening the saved chat and appends the caption to its draft',
		)
	} else {
		await currentFlow()
	}

	async function currentFlow() {
		await openDictation()
		await expect.poll(async () => (await selectedId()) === lecture).toBe(true)
		if (verify_open) await expect.poll(() => subscribed).toBe(true)
		else await closeDictation()
		assert.equal((await observed()).count, 0)
		await setDefault(office)
		await page.bringToFront()
		if (verify_open) {
			const accept = panel.locator('[data-dictation-default]')
			try {
				await expect(panel.locator('[data-dictation-source-changed]')).toBeVisible()
			} catch (error) {
				console.error(
					'Source after refreshing the open panel is',
					(await selectedId()) === office ? 'new' : 'previous',
				)
				throw error
			}
			await expect(panel.locator('.v-start')).toHaveCount(0)
			assert.equal((await observed()).count, 0)
			await click(accept)
		} else await openDictation()
		const before = await selectedId()
		console.log(
			'After changing the default in another tab the selected source is',
			before === lecture ? 'previous' : before === office ? 'new' : 'other',
		)
		await expect.poll(async () => (await selectedId()) === office).toBe(true)
		await expect(input).toHaveValue(draft)
		assert.equal((await observed()).count, 0)
		await click(button(panel, 'Manual stop', '手动停止'))
		const attempts = verify_active ? 2 : 1
		if (verify_active) {
			await click(panel.locator('.v-start'))
			await audioStarted()
			await setDefault(lecture)
			await page.bringToFront()
			await expect.poll(async () => (await observed()).closed).toBe(1)
			await expect(panel.locator('[data-dictation-source-changed]')).toBeVisible()
			await expect(panel.locator('.v-start')).toHaveCount(0)
			await expect(input).toHaveValue(draft)
			const updated = page.waitForResponse(async (response) =>
				response.url().endsWith('/api/v2/ai/navigation/options') && response.ok() &&
				(await response.json()).default_speech === office,
			)
			await setDefault(office)
			await page.bringToFront()
			await updated
			await click(panel.locator('[data-dictation-default]'))
			console.log('PASS an active default-bound recording stops without writing or starting a replacement stream')
		}
		const previous = (await observed()).bytes
		await click(panel.locator('.v-start'))
		await audioStarted(previous)
		await click(button(panel, 'Stop and transcribe', '停止并识别'))
		await expect(input).toHaveValue(/星图 meeting/)
		await expect.poll(async () => (await observed()).closed).toBe(attempts)
		assert.deepEqual((await observed()).connections, Array(attempts).fill(office))
		assert.ok((await input.inputValue()).startsWith(draft))
		if (verify_open) assert.deepEqual((await observed()).bound, Array(attempts).fill({ version: true, follows: true }))
		console.log(
			'PASS the existing chat keeps the draft and dictates through the newly selected shared default',
		)
		await closeDictation()
		await setDefault('')
		await openDictation()
		await expect.poll(selectedId).toBe('')
		await expect(panel.locator('.v-start')).toHaveCount(0)
		const manual = chosen.locator('option').filter({ hasText: 'Lecture speech' })
		const manualIndex = () => manual.evaluate((option) => option.index)
		await chosen.selectOption({ index: await manualIndex() })
		await expect.poll(async () => (await selectedId()) === lecture).toBe(true)
		await closeDictation()
		await setDefault(office)
		await openDictation()
		await expect.poll(async () => (await selectedId()) === lecture).toBe(true)
		assert.equal((await observed()).count, attempts)
		if (verify_open) {
			await click(panel.locator('[data-dictation-default]'))
			await expect.poll(async () => (await selectedId()) === office).toBe(true)
			assert.equal((await observed()).count, attempts)
			await chosen.selectOption({ index: await manualIndex() })
			await expect.poll(async () => (await selectedId()) === lecture).toBe(true)
		}
		console.log('PASS clearing the default disarms dictation and a manually chosen source stays explicit')
		await expect.poll(() => subscribed).toBe(true)
		const owner = await browser.newContext()
		try {
			const result = await owner.request.post(site + '/api/v2/login', {
				data: { username: 'mapper', password },
			})
			assert.equal(result.status(), 200)
			const { token } = await result.json()
			const headers = { Authorization: 'Bearer ' + token }
			assert.ok(/^shared-[\w-]+$/.test(lecture))
			const grantURL = site + '/api/v2/ai/connection-shares'
			const oldGrantURL = grantURL + '/' + lecture.slice(7)
			const beforeRevoke = updates
			const revoked = await owner.request.delete(oldGrantURL, { headers })
			assert.equal(revoked.status(), 204)
			await expect.poll(() => updates).toBe(beforeRevoke + 1)
			const lectureOption = chosen.locator('option').filter({ hasText: 'Lecture speech' })
			await expect(lectureOption).toHaveCount(0)
			await expect(panel.locator('.v-start')).toHaveCount(0)

			const missing = await owner.request.delete(oldGrantURL, { headers })
			assert.equal(missing.status(), 404)
			const settings = await owner.request.get(site + '/api/v2/ai/settings', { headers })
			assert.equal(settings.status(), 200)
			const { share_controls } = await settings.json()
			const control = share_controls.find((entry) => entry.connection_id === 'lecture')
			assert.ok(control?.version)
			const granted = await owner.request.post(grantURL, {
				headers,
				data: {
					connection_id: 'lecture',
					version: control.version,
					recipients: [{ id: receiver, username: 'reader' }],
					days: 1,
					allow_automations: false,
				},
			})
			assert.equal(granted.status(), 201)
			await expect.poll(() => updates).toBe(beforeRevoke + 2)
			await expect(lectureOption).toHaveCount(1)
			const grantedKey = await lectureOption.getAttribute('value')
			assert.ok(grantedKey && JSON.parse(grantedKey)[0] !== lecture)
			await expect(panel.locator('.v-start')).toHaveCount(0)
		} finally {
			await owner.close()
		}
		assert.equal(unexpectedUpdates, 0)
		assert.equal((await observed()).count, attempts)
		await closeDictation()
		const notebook = await context.newPage()
		await notebook.goto(site + '/notes/' + note + '?section=transcript')
		const recorder = notebook.locator('.recorder')
		await click(button(recorder, 'Recording settings and diagnostics', '录音选项与连接详情'))
		const noteChoice = notebook.getByRole('combobox', {
			name: zh ? '实时识别连接' : 'Live speech connection',
		})
		await expect.poll(async () => (await noteChoice.inputValue()) === office).toBe(true)
		await click(button(notebook.getByRole('dialog'), 'Done', '完成'))
		await click(button(notebook, 'Voice control', '语音控制'))
		const command = notebook.locator('dialog.voice-unit')
		const commandChoice = command.getByRole('combobox', { name: zh ? '语音识别' : 'Speech recognition' })
		await expect(commandChoice).toHaveValue('')
		await expect(command.locator('.v-start')).toHaveCount(0)
		assert.equal(await notebook.evaluate(() => window.asrFlow.tracks.length), 0)
		console.log(
			'PASS revoke and regrant update the open panel, the new grant stays unarmed, a new note uses the new default, and control stays independent',
		)
	}
} finally {
	await browser.close()
}
