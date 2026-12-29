import assert from 'node:assert/strict'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { expect as baseExpect } from '@playwright/test'
import { microphone } from './arona-voice-rig.mjs'
import { api, base, browser, chats, engine, evidence, login, sameOrigin, users } from './arona-flow-lab.mjs'

const width = Number(process.env.ARONA_DICTATION_WIDTH)
assert.ok([320, 1440].includes(width))
const narrow = width === 320
const words = (zh, en) => (narrow ? zh : en)
const recognizer = process.env.ARONA_SPEECH_MODE
const finalPhrase = process.env.ARONA_VOICE_PREVIEW_PHRASE
assert.ok(recognizer?.endsWith('/speech/peer/mode') && finalPhrase)
const expect = baseExpect.configure({ timeout: 12_000 })
const context = await browser.newContext({
	baseURL: base,
	locale: words('zh-CN', 'en'),
	viewport: { width, height: narrow ? 740 : 930 },
	isMobile: narrow && engine !== 'firefox',
	hasTouch: narrow,
	serviceWorkers: 'block',
})
const page = await context.newPage()
const errors = []
const requests = []
const streams = []
const button = (parent, name) => parent.getByRole('button', { name, exact: true })
const panel = page.getByRole('dialog', { name: words('语音输入', 'Dictation'), exact: true })
const input = page.locator('#main-content .ar-composer textarea')
const username = page.locator('input[autocomplete=username]')
const firstFinal = '星图 meeting'
const seed = '计划'
const complete = `${seed} ${firstFinal} ${finalPhrase}`
const track = () => page.evaluate(() => window.recordingRig.tracks.map((track) => track.readyState))

// Keep the second waveform active through the first network final. Its first
// 240 ms have a different frequency, verified independently at the TLS peer.
async function beginSecondPhrase() {
	await page.evaluate(async () => {
		const rig = window.recordingRig
		const output = rig.input ?? rig.destination
		const audio = output.context
		const source = audio.createOscillator()
		const gain = audio.createGain()
		const start = audio.currentTime
		source.frequency.setValueAtTime(230, start)
		source.frequency.setValueAtTime(690, start + 0.24)
		gain.gain.value = 0.21
		source.connect(gain).connect(output)
		source.onended = () => {
			source.disconnect()
			gain.disconnect()
		}
		source.start(start)
		source.stop(start + 5)
		rig.endPhrase = () => source.stop()
		while (audio.currentTime - start < 0.65) await new Promise((resolve) => setTimeout(resolve, 25))
	})
}

try {
	await sameOrigin(context, errors)
	await context.routeWebSocket((address) => address.host !== new URL(base).host, (socket) => {
		errors.push('external WebSocket')
		void socket.close()
	})
	await page.addInitScript(({ uid, locale }) => {
		for (const suffix of ['auto', 'zh-CN', 'en'])
			localStorage.setItem(`astering.ui.person.${uid}.lang.${suffix}`, locale)
		window.overlapAudioBytes = 0
		const send = WebSocket.prototype.send
		WebSocket.prototype.send = function (data) {
			if (new URL(this.url).pathname === '/api/v2/ai/speech/live' && data instanceof ArrayBuffer)
				window.overlapAudioBytes += data.byteLength
			return send.call(this, data)
		}
	}, { uid: users[0].uid, locale: words('zh-CN', 'en') })
	await microphone(page, engine)
	page.on('pageerror', (error) => errors.push(error.name))
	page.on('request', (request) => {
		if (request.method() !== 'POST') return
		const path = new URL(request.url()).pathname
		if (/\/ai\/(?:cleanup|transcribe|navigation\/intent)$/.test(path) || path.endsWith('/messages'))
			requests.push(path)
	})
	page.on('websocket', (socket) => {
		if (new URL(socket.url()).pathname !== api + '/ai/speech/live') return
		const stream = { captions: [], closed: false }
		streams.push(stream)
		socket.on('framereceived', ({ payload }) => {
			if (typeof payload !== 'string') return
			const { type, id, final, text } = JSON.parse(payload)
			if (type === 'transcript') stream.captions.push({ id, final, text })
		})
		socket.on('close', () => (stream.closed = true))
	})
	const headers = await login(context, users[0])
	const response = await context.request.post(chats, { headers, data: { title: 'Two overlapping utterances' } })
	assert.equal(response.status(), 201)
	const { id } = await response.json()
	const href = base + '/ai?chat=' + id
	await page.goto(href)
	await username.or(input).first().waitFor()
	if (await username.isVisible()) {
		await username.fill(users[0].username)
		await page.locator('#password').fill(users[0].password)
		await page.locator('button[type=submit]').click()
	}
	await input.fill(seed)
	await button(page, words('语音输入', 'Dictate')).click()
	const settings = button(panel, words('语音设置', 'Voice settings'))
	await settings.click()
	const source = panel.getByLabel(words('语音识别', 'Speech recognition'))
	await expect(source.locator('option:checked')).toContainText('Isolated live recognizer')
	await expect(source.locator('option[value="site/balanced"]')).toHaveCount(1)
	await settings.click()
	await button(panel, words('连续收音', 'Continuous')).click()
	await writeFile(recognizer, 'hold')
	await button(panel, words('开始录音', 'Start recording')).click()
	await expect(panel.getByRole('status')).toContainText(words('等待说话', 'Ready'))
	await page.evaluate(() => window.recordingRig.play(0.75))
	const preview = panel.locator('.v-heard')
	await expect(preview).toContainText('星图')
	await expect(input).toHaveValue(seed)
	assert.ok((await page.evaluate(() => window.overlapAudioBytes)) >= 4800)

	await beginSecondPhrase()
	assert.deepEqual(streams[0].captions.filter((entry) => entry.final), [])
	await expect(input).toHaveValue(seed)
	await writeFile(recognizer, 'normal')
	await expect(input).toHaveValue(`${seed} ${firstFinal}`)
	await writeFile(recognizer, 'hold-onset')
	await page.evaluate(() => window.recordingRig.endPhrase())
	await expect(preview).toContainText(finalPhrase)
	await expect(input).toHaveValue(`${seed} ${firstFinal}`)
	assert.equal(streams.length, 1)
	await button(panel, words('停止并识别', 'Stop and transcribe')).click()
	await writeFile(recognizer, 'normal')
	await expect(input).toHaveValue(complete)
	await expect.poll(track).toEqual(['ended'])
	await expect.poll(() => streams.every((stream) => stream.closed)).toBe(true)
	const finals = streams[0].captions.filter((entry) => entry.final)
	assert.deepEqual(finals.map((entry) => entry.text), [firstFinal, finalPhrase])
	assert.equal(new Set(finals.map((entry) => entry.id)).size, 2)
	assert.deepEqual(requests, [])
	await expect(input).toBeEditable()
	await expect(page).toHaveURL(href)
	await expect(input).toHaveAttribute('data-text-recovery', 'true')
	assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), true)
	await page.screenshot({ path: join(evidence, 'two-confirmed-sentences.png') })

	let confirmed = 0
	page.once('dialog', (dialog) => {
		assert.equal(dialog.type(), 'beforeunload')
		confirmed++
		return dialog.accept()
	})
	await page.reload()
	assert.equal(confirmed, 1)
	await expect(input).toHaveValue(complete)
	await expect(page.locator('[data-restored-text]')).toBeVisible()
	await expect(panel).toBeHidden()
	await expect(page).toHaveURL(href)
	assert.equal(await page.evaluate((phrases) => [localStorage, sessionStorage].some((store) =>
		Object.values(store).some((value) => phrases.some((phrase) => String(value).includes(phrase))),
	), [firstFinal, finalPhrase]), false)
	const state = await context.request.get(`${chats}/${id}`, { headers })
	assert.equal(state.status(), 200)
	assert.deepEqual((await state.json()).turns, [])
	assert.deepEqual(requests, [])
	assert.deepEqual(errors, [])
	await page.screenshot({ path: join(evidence, 'protected-confirmed-draft-after-reload.png') })
	console.log('PASS the second phrase began before the first final; ordered drafts, stop and protected reload', width, engine)
} catch (error) {
	await page.screenshot({ path: join(evidence, 'dictation-overlap-failure.png') }).catch(() => {})
	throw error
} finally {
	await writeFile(recognizer, 'normal')
	await browser.close()
}
