import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { chromium, expect, firefox, webkit } from '@playwright/test'

const { base, password, output, engine, width, language, withSiteSource, voiceClip } = JSON.parse(readFileSync(0, 'utf-8'))
assert.match(base, /^http:\/\/127\.0\.0\.1:[0-9]+$/)
const browser = await { chromium, firefox, webkit }[engine].launch({
	executablePath: process.env.BROWSER_PATH,
})
const zh = language === 'zh-CN'
const mistakes = []
const path = '/user/settings/ai'
const text = (chinese, english) => (zh ? chinese : english)
const shareSettings = (page) => page.locator('[data-outgoing-shares]')
const settings = (page, method) =>
	page.waitForResponse(
		(res) => res.url().endsWith('/api/v2/ai/settings') && res.request().method() === method,
	)
const dialog = (page) => page.locator('dialog[open]')
const entry = (page, id) => page.locator(`[data-arona-connection=${id}]`)
const account = (sheet, user) => sheet.locator('.ar-recipient').filter({ hasText: new RegExp(`@${user}\\b`) })

async function login(username) {
	const context = await browser.newContext({
		viewport: { width, height: 780 },
		serviceWorkers: 'block',
		hasTouch: width < 500,
	})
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
	let delayedAuth
	function delaySubscription() {
		const { promise, resolve } = Promise.withResolvers()
		const pending = { promise, arrived: false, initial: false, changes: 0 }
		delayedAuth = pending
		return { pending, release: resolve }
	}
	if (withSiteSource && username === 'reader')
		await page.routeWebSocket('**/api/v2/ws', (client) => {
			const server = client.connectToServer()
			const pending = delayedAuth
			delayedAuth = undefined
			if (!pending) return
			client.onClose((code, reason) => {
				pending.closed = true
				server.close({ code, reason })
			})
			// Delay delivery of the authentic handshake. Preserve WS ordering
			// when the server already subscribes during the auth frame.
			server.onMessage((frame) => {
				const message = JSON.parse(frame.toString())
				if (!pending.arrived && message.action !== 'auth.success') {
					client.send(frame)
					return
				}
				if (message.action === 'auth.success')
					pending.initial = !!message.subscribed?.includes('ai.connections.changed')
				if (message.event === 'ai.connections.changed') pending.changes++
				pending.arrived = true
				void pending.promise.then(() => {
					if (!pending.closed) client.send(frame)
				})
			})
		})
	if (withSiteSource)
		await page.addInitScript((wav) => {
			window.microphoneProbes = 0
			if (wav) {
				window.testAudioSent = 0
				const send = WebSocket.prototype.send
				WebSocket.prototype.send = function (data) {
					if (new URL(this.url).pathname === '/api/v2/ai/speech/live' && data instanceof ArrayBuffer)
						window.testAudioSent += data.byteLength
					return send.call(this, data)
				}
			}
			navigator.mediaDevices.getUserMedia = async () => {
				window.microphoneProbes++
				if (!wav) throw new Error('The configuration test does not use a microphone')
				const audio = new AudioContext()
				await audio.resume()
				const destination = audio.createMediaStreamDestination()
				window.testTrack = destination.stream.getAudioTracks()[0]
				window.playPhrase = async () => {
					const source = audio.createBufferSource()
					const bytes = Uint8Array.from(atob(wav), (byte) => byte.charCodeAt(0))
					source.buffer = await audio.decodeAudioData(bytes.buffer)
					source.connect(destination)
					source.start()
				}
				return destination.stream
			}
		}, username === 'reader' ? voiceClip?.wav : undefined)
	page.on('pageerror', (err) => mistakes.push(err.name))
	let connected = false
	let listening = false
	let changes = 0
	let reads = 0
	let sockets = 0
	page.on('response', (res) => {
		if (res.request().method() === 'GET' && new URL(res.url()).pathname === '/api/v2/ai/settings') reads++
	})
	page.on('websocket', (socket) => {
		if (new URL(socket.url()).pathname !== '/api/v2/ws') return
		const current = ++sockets
		connected = false
		listening = false
		socket.on('framereceived', ({ payload }) => {
			if (typeof payload !== 'string') return
			const event = JSON.parse(payload)
			if (sockets === current && event.action === 'auth.success') {
				connected = true
				if (event.subscribed?.includes('ai.connections.changed')) listening = true
			}
			if (event.event === 'ai.connections.changed') changes++
		})
		socket.on('framesent', ({ payload }) => {
			if (typeof payload !== 'string') return
			const event = JSON.parse(payload)
			if (sockets === current && event.action === 'subscribe' && event.event === 'ai.connections.changed') listening = true
		})
		socket.on('close', () => {
			if (sockets === current) connected = listening = false
		})
	})
	await page.goto(base + path, { waitUntil: 'domcontentloaded' })
	const loaded = settings(page, 'GET')
	await page.locator('input[autocomplete=username]').fill(username)
	await page.locator('#password').fill(password)
	await page.locator('button[type=submit]').click()
	const response = await loaded
	assert.equal(response.status(), 200)
	const bearer = await response.request().headerValue('authorization')
	assert.ok(bearer?.startsWith('Bearer '))
	const subscribed = () => expect.poll(() => connected && listening, { timeout: 12_000 }).toBe(true)
	await subscribed()
	return { page, context, bearer, subscribed, delaySubscription, counters: () => ({ changes, reads, sockets }) }
}

async function fits(page) {
	const widths = await page.evaluate(() => ({
		page: document.documentElement.scrollWidth,
		panel: document.querySelector('.ar-settings')?.scrollWidth ?? 0,
		view: innerWidth,
		dialog: document.querySelector('dialog[open]')?.getBoundingClientRect().right ?? 0,
	}))
	assert.ok(Math.max(widths.page, widths.panel, widths.dialog) <= widths.view + 1)
}

async function share(page, id, users) {
	await entry(page, id).locator('[data-share]').click()
	const sheet = dialog(page)
	const search = sheet.getByRole('searchbox')
	for (const user of users) {
		await search.fill(user)
		await account(sheet, user).getByRole('checkbox').check()
	}
	return sheet
}

async function sendShare(page, sheet, days) {
	const duration = sheet.getByLabel(text('共享期限', 'Duration'))
	await expect(duration).toHaveValue('30')
	await duration.selectOption(String(days))
	await sheet.locator('[data-review-share]').click()
	const saved = page.waitForResponse(
		(res) => res.url().endsWith('/api/v2/ai/connection-shares') && res.request().method() === 'POST',
	)
	await sheet.locator('[data-confirm-share]').click()
	assert.equal((await saved).status(), 201)
	await expect(
		sheet.getByRole('status').filter({
			hasText: text('已共享。', 'Access granted.'),
		}),
	).toBeVisible()
}

async function readRecipient(recipient) {
	const response = await recipient.context.request.get(base + '/api/v2/ai/settings', {
		headers: { Authorization: recipient.bearer },
		maxRedirects: 0,
	})
	assert.equal(response.status(), 200)
	const raw = await response.text()
	assert.ok(!/api_key|base_url|copy_key_from|\.invalid|share_controls/.test(raw))
	return JSON.parse(raw)
}

try {
	const { page } = await login('mapper')
	const tab = page.locator('[data-sharing-tab]')
	await expect(tab).toBeVisible()
	await tab.click()
	const outgoing = shareSettings(page)
	await expect(outgoing).toBeVisible()
	await expect(outgoing.locator('[data-share-row]')).toHaveCount(0)
	await page.locator('[data-tab=chat]').click()
	const reader = await login('reader')
	const editor = await login('editor')
	for (const recipient of [reader, editor]) {
		await expect(recipient.page.locator('[data-sharing-tab]')).toHaveCount(0)
		await expect(shareSettings(recipient.page)).toHaveCount(0)
	}

	const sheet = await share(page, 'text', ['reader', 'editor'])
	const search = sheet.getByRole('searchbox')
	await expect(account(sheet, 'reader')).toHaveCount(0)
	await expect(sheet.locator('.ar-picked button')).toHaveCount(2)
	await search.fill('Fixture colleague')
	await expect(account(sheet, 'reader').getByRole('checkbox')).toBeChecked()
	await expect(account(sheet, 'editor').getByRole('checkbox')).toBeChecked()
	await expect(sheet.getByLabel(text('允许自动化调用', 'Allow automations'))).not.toBeChecked()
	if (width === 320) await page.setViewportSize({ width, height: 485 })
	await fits(page)
	await sendShare(page, sheet, 7)
	await expect(account(sheet, 'reader').locator('[data-revoke]')).toBeVisible()
	await expect(account(sheet, 'editor').locator('[data-revoke]')).toBeVisible()
	await page.keyboard.press('Escape')
	await expect(sheet).toHaveCount(0)
	await expect(entry(page, 'text').locator('[data-share]')).toContainText('2')
	if (width === 320) await page.setViewportSize({ width, height: 780 })

	for (const recipient of [reader, editor]) {
		const item = recipient.page.locator('.ar-shared')
		await expect(item).toContainText('Spectrum')
		await expect(item).toContainText('@mapper')
		await expect(item).toContainText(text('仅交互使用', 'Interactive only'))
		await expect(item.getByRole('button', { pressed: true })).toHaveCount(0)
		const record = await readRecipient(recipient)
		const [grant] = record.shared_connections
		const days = (Date.parse(grant.expires_at) - Date.now()) / 86_400_000
		assert.ok(days > 6.99 && days <= 7.01)
		assert.ok(!record.assistant && !record.cleanup && !grant.allow_automations)
	}
	let early
	if (withSiteSource) {
		await reader.page.goto(base + '/ai')
		const choose = reader.page.getByRole('button', { name: text('选择模型', 'Choose a model'), exact: true })
		await expect(reader.page.getByText(text('选一个可用的文字模型，再发送你的消息。', 'Choose an available chat model before sending.'))).toBeVisible()
		await expect(reader.page.getByRole('button', { name: text('发送', 'Send'), exact: true })).toBeDisabled()
		await choose.click()
		const profile = dialog(reader.page).getByRole('combobox', { name: text('模型连接', 'Model'), exact: true })
		await expect(profile).toHaveValue('')
		await expect(profile.locator('option:checked')).toHaveJSProperty('disabled', true)
		await expect(profile.locator('option[value^="shared-"]')).toContainText('mapper')
		await fits(reader.page)
		await reader.page.screenshot({ path: `${output}/shared-model-unselected-${width}.png`, animations: 'disabled' })
		early = reader.delaySubscription()
		await reader.page.goto(base + path)
		console.log('PASS a shared text model must be explicitly selected before the first send')
	}
	for (const role of [text('阿罗娜对话', 'Arona chat'), text('转录整理', 'Transcript cleanup')]) {
		const use = reader.page.locator('.ar-shared').getByRole('button', { name: new RegExp(role) })
		await use.click()
		await expect(use).toHaveAttribute('aria-pressed', 'true')
	}

	await page.locator('[data-tab=transcription]').click()
	const voiceTab = reader.page.locator('[data-tab=transcription]')
	if (withSiteSource) {
		await voiceTab.click()
		await expect(voiceTab).toHaveAttribute('aria-pressed', 'true')
		await reader.page.bringToFront()
		await expect.poll(() => reader.page.evaluate(() => document.visibilityState)).toBe('visible')
		await expect.poll(() => early.pending.arrived).toBe(true)
	}
	const beforeSpeech = reader.counters()
	const voice = await share(page, 'file', ['reader'])
	await expect(voice.getByLabel(text('允许自动化调用', 'Allow automations'))).toHaveCount(0)
	await sendShare(page, voice, 0)
	await page.keyboard.press('Escape')
	await expect(voice).toHaveCount(0)
	await expect(entry(page, 'file').locator('[data-share]')).toContainText('1')
	if (withSiteSource) {
		const speech = await readRecipient(reader)
		const shared = speech.shared_connections.find((entry) => entry.kind === 'transcription')
		assert.ok(shared, 'The speech grant is missing from the real settings response')
		// DevTools observes the real peer before Playwright releases the
		// ordered queue into the page. A new peer must already have the event.
		if (early.pending.initial) await expect.poll(() => early.pending.changes).toBe(1)
		else assert.equal(reader.counters().changes, beforeSpeech.changes)
		assert.equal(reader.counters().reads, beforeSpeech.reads)
		await expect(reader.page.locator('.ar-shared').filter({ hasText: 'Ridge Voice' })).toHaveCount(0)
		console.log('Confirmed subscriptions at authentication', early.pending.initial, 'queued', early.pending.changes)
		early.release()
		await reader.page.bringToFront()
		await expect.poll(() => reader.page.evaluate(() => document.visibilityState)).toBe('visible')
		await reader.subscribed()
		const card = reader.page.locator('.ar-shared').filter({ hasText: 'Ridge Voice' })
		try {
			await expect(card).toBeVisible({ timeout: 12_000 })
		} finally {
			const delta = reader.counters().reads - beforeSpeech.reads
			console.log('Settings responses after the delayed subscription', delta)
		}
		assert.equal(reader.counters().reads - beforeSpeech.reads, 1)
		assert.equal(reader.counters().sockets, beforeSpeech.sockets)
		const assigned = card.getByRole('button', { name: new RegExp(text('语音识别', 'Speech recognition')) })
		await assigned.click()
		await expect(assigned).toHaveAttribute('aria-pressed', 'true')
		const voiceId = shared.id
		assert.equal((await readRecipient(reader)).transcription, voiceId)
		const controlName = text('语音控制', 'Voice control')
		const control = reader.page.getByRole('button', { name: controlName, exact: true })
		const panel = reader.page.getByRole('dialog', { name: controlName, exact: true })
		const options = panel.getByRole('button', { name: text('语音设置', 'Voice settings'), exact: true })
		const chooser = panel.getByRole('combobox', { name: text('语音识别', 'Speech recognition'), exact: true })
		const close = panel.getByRole('button', { name: text('关闭语音面板', 'Close voice panel'), exact: true })
		async function openVoice() {
			await control.click()
			await expect(panel).toBeVisible()
			if (!(await chooser.isVisible())) await options.click()
			await expect(chooser).toBeEnabled()
		}
		await openVoice()
		await expect(chooser).toHaveValue('site/balanced')
		const personal = chooser.locator('option').filter({ hasText: 'Ridge Voice' })
		await expect(personal).toContainText('mapper')
		const selected = await personal.getAttribute('value')
		assert.equal(JSON.parse(selected)[0], voiceId)
		await chooser.selectOption(selected)
		await close.click()
		await openVoice()
		await expect(chooser).toHaveValue(selected)
		assert.equal(await reader.page.evaluate(() => window.microphoneProbes), 0)
		await fits(reader.page)
		await reader.page.screenshot({ path: `${output}/site-and-shared-voice-${width}.png`, animations: 'disabled' })
		console.log('PASS site voice remains the default until this user explicitly selects the shared source')
		await close.click()
		if (voiceClip) {
			const pending = reader.delaySubscription()
			await reader.page.reload()
			await expect(voiceTab).toBeVisible()
			const received = []
			reader.page.on('websocket', (socket) => {
				if (new URL(socket.url()).pathname !== '/api/v2/ai/speech/live') return
				socket.on('framereceived', ({ payload }) => {
					if (typeof payload !== 'string') return
					const { type, final } = JSON.parse(payload)
					if (type === 'transcript' && final) received.push('final')
				})
			})
			await openVoice()
			await chooser.selectOption('site/balanced')
			await panel.locator('[data-review-first]').check()
			const profile = panel.locator('[data-command-profile]')
			const sharedModel = profile.locator('option').filter({ hasText: 'mapper' })
			await expect(sharedModel).toHaveCount(1)
			await profile.selectOption(await sharedModel.getAttribute('value'))
			await expect.poll(() => pending.pending.arrived).toBe(true)
			const before = reader.counters()
			await panel.getByRole('button', { name: text('开始录音', 'Start recording'), exact: true }).click()
			const trackState = () => reader.page.evaluate(() => window.testTrack?.readyState)
			await expect.poll(trackState).toBe('live')
			await expect(panel.getByRole('status')).toContainText(text('准备就绪', 'Ready'))
			await reader.page.evaluate(() => window.playPhrase())
			await expect.poll(() => reader.page.evaluate(() => window.testAudioSent)).toBeGreaterThan(0)
			pending.release()
			await reader.subscribed()
			await expect.poll(() => reader.counters().reads - before.reads).toBe(1)
			assert.equal(await trackState(), 'live')
			const transcript = panel.locator('textarea.v-review')
			const words = (value) => value.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '').replace(/吧$/u, '')
			await expect.poll(async () => words(await transcript.inputValue()), { timeout: 15_000 }).toBe(words(voiceClip.phrase))
			await expect.poll(trackState).toBe('ended')
			assert.ok(received.includes('final'))
			assert.equal(reader.page.url(), base + path + '?tab=transcription')
			await close.click()
			console.log('PASS initial settings reconciliation preserved a live synthetic phrase through review')
		}
		await reader.page.locator('[data-tab=chat]').click()
	}

	await page.locator('[data-tab=chat]').click()
	await entry(page, 'text').locator('[data-edit]').click()
	await dialog(page).locator('input[name=name]').fill('Spectrum private rename')
	await dialog(page)
		.getByRole('checkbox', { name: text(/我已了解/, /I understand/) })
		.check()
	const renamed = settings(page, 'POST')
	await dialog(page).locator('[data-connection-save]').click()
	assert.equal((await renamed).status(), 200)
	await expect(entry(page, 'text').locator('[data-share]')).toContainText('2')
	await expect(reader.page.locator('.ar-shared')).toContainText('Spectrum private rename')

	await reader.page.getByRole('button', { name: text('添加连接', 'Add connection') }).click()
	const draft = dialog(reader.page).locator('input[name=name]')
	await draft.fill('Private unfinished draft')
	await expect(draft).toBeFocused()
	await tab.click()
	await expect(page).toHaveURL(/tab=sharing/)
	await expect(outgoing.locator('[data-share-row]')).toHaveCount(2)
	await expect(outgoing.locator('[data-grant-total]')).toContainText('3')
	const kind = outgoing.getByLabel(text('连接类别', 'Connection category'), { exact: true })
	await kind.selectOption('transcription')
	await expect(outgoing.locator('[data-share-row]')).toContainText('Ridge Voice')
	await expect(outgoing.locator('[data-share-row]')).toContainText(text('有效至手动撤销', 'Until revoked'))
	await kind.selectOption('all')
	const filter = outgoing.getByRole('searchbox')
	await filter.fill('LAB-TEXT')
	const row = outgoing.locator('[data-share-row]')
	await expect(row).toHaveCount(1)
	await expect(row).toContainText('Spectrum private rename')
	await filter.clear()
	await fits(page)

	await row.filter({ hasText: 'Spectrum' }).getByRole('button').click()
	const manager = dialog(page)
	const revoke = account(manager, 'reader').locator('[data-revoke]')
	await expect(account(manager, 'editor').locator('[data-revoke]')).toBeVisible()
	await revoke.click()
	await page.keyboard.press('Escape')
	await expect(revoke).toBeVisible()
	await revoke.click()
	const missed = reader.counters()
	if (voiceClip) {
		await reader.context.setOffline(true)
		await expect.poll(() => reader.page.evaluate(() => navigator.onLine)).toBe(false)
	}
	const deleted = page.waitForResponse(
		(res) => res.url().includes('/api/v2/ai/connection-shares/') && res.request().method() === 'DELETE',
	)
	await manager.locator('[data-confirm-share]').click()
	assert.equal((await deleted).status(), 204)
	await expect(revoke).toHaveCount(0)
	await expect(account(manager, 'editor').locator('[data-revoke]')).toBeVisible()
	await page.keyboard.press('Escape')
	await expect(manager).toHaveCount(0)
	await expect(outgoing.locator('[data-grant-total]')).toContainText('2')
	if (voiceClip) {
		assert.equal(reader.counters().changes, missed.changes)
		await expect(reader.page.locator('.ar-shared')).toHaveCount(1)
		await reader.context.setOffline(false)
		await reader.subscribed()
		console.log('PASS reconnect reconciles a revocation made while the recipient was offline')
	}
	await expect(draft).toHaveValue('Private unfinished draft')
	await expect(reader.page.locator('.ar-shared')).toHaveCount(0)
	const expired = text('共享的默认连接已不可用', 'A shared default is no longer available')
	await expect(dialog(reader.page).getByRole('status')).toContainText(expired)
	await expect(draft).toBeFocused()
	await fits(reader.page)
	await reader.page.screenshot({ path: `${output}/revoked-draft-${width}.png`, animations: 'disabled' })
	const readerAfter = await readRecipient(reader)
	assert.deepEqual(
		readerAfter.shared_connections.map(({ name }) => name),
		['Ridge Voice'],
	)
	assert.ok(!readerAfter.shared_connections[0].expires_at)
	const revokedId = readerAfter.assistant
	assert.match(revokedId, /^shared-/)
	const denied = await reader.context.request.post(base + '/api/v2/ai/settings/shared-choice', {
		headers: { Authorization: reader.bearer },
		data: { role: 'assistant', expected_id: revokedId, connection_id: revokedId },
		maxRedirects: 0,
	})
	assert.equal(denied.status(), 400)
	await draft.press('End')
	await reader.page.keyboard.insertText(' saved')
	const form = dialog(reader.page)
	await form.locator('input[name=endpoint]').fill('https://draft.example.invalid/v1')
	await form.locator('input[name=model]').fill('personal-model')
	const savedDraft = settings(reader.page, 'POST')
	await form.locator('[data-connection-save]').click()
	const verifiedDraft = await savedDraft
	assert.equal(verifiedDraft.status(), 200)
	const settingsAfter = await verifiedDraft.json()
	assert.deepEqual(settingsAfter.connections.map(({ name }) => name), ['Private unfinished draft saved'])
	assert.deepEqual(settingsAfter.shared_connections.map(({ name }) => name), ['Ridge Voice'])
	await expect(form).toHaveCount(0)
	await expect(reader.page.locator('[data-default-role=assistant] option:checked')).toContainText(
		text('已不可用，请重新选择', 'Unavailable · choose again'),
	)
	await expect(reader.page.getByRole('status').filter({ hasText: expired })).toBeVisible()
	const editorAfter = await readRecipient(editor)
	assert.deepEqual(
		editorAfter.shared_connections.map(({ name }) => name),
		['Spectrum private rename'],
	)
	assert.ok(!editorAfter.assistant && !editorAfter.cleanup)
	await editor.page.goto(base + path + '?tab=sharing')
	await expect(editor.page.locator('[data-default-role=assistant]')).toBeVisible()
	await expect(editor.page.locator('[data-sharing-tab]')).toHaveCount(0)
	await expect(shareSettings(editor.page)).toHaveCount(0)
	if (voiceClip) {
		const former = reader.delaySubscription()
		await reader.page.reload()
		await expect(reader.page.locator('[data-arona-connection]').filter({ hasText: 'Private unfinished draft saved' })).toBeVisible()
		await expect.poll(() => former.pending.arrived).toBe(true)
		const accountName = text('账户与显示', 'Account and display')
		const previousReads = reader.counters().reads
		await reader.page.getByRole('button', { name: accountName, exact: true }).click()
		await reader.page.getByRole('dialog', { name: accountName, exact: true })
			.getByRole('button', { name: text('退出登录', 'Sign out'), exact: true }).click()
		const username = reader.page.locator('input[autocomplete=username]')
		await expect(username).toBeVisible()
		await expect.poll(() => former.pending.closed).toBe(true)
		former.release()
		assert.equal(reader.counters().reads, previousReads)
		await username.fill('editor')
		await reader.page.locator('#password').fill(password)
		await reader.page.locator('button[type=submit]').click()
		await expect(username).toBeHidden()
		if (new URL(reader.page.url()).pathname !== path) await reader.page.goto(base + path)
		await expect(reader.page.locator('.ar-shared')).toContainText('Spectrum private rename')
		await expect(reader.page.getByText('Private unfinished draft saved')).toHaveCount(0)
		await reader.subscribed()
		console.log('PASS pending subscription closed at sign-out and the other account only sees its own model access')
	}
	await fits(page)
	await page.screenshot({ path: `${output}/outgoing-${width}.png`, animations: 'disabled' })
	assert.deepEqual(mistakes, [])
	console.log(
		'PASS two distinct recipients, scoped revocation and outgoing grant filters',
		engine,
		width,
		language,
	)
} finally {
	await browser.close()
}
