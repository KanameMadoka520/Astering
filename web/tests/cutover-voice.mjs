/** Keep a real recorder open while its service stops and starts behind the private edge. */
import assert from 'node:assert/strict'
import { createInterface } from 'node:readline'
import { join } from 'node:path'
import { chromium, expect as playwrightExpect, request } from '@playwright/test'

const { LAB_ORIGIN: home, LAB_LOGIN, ENGINE, BROWSER_PATH, CUTOVER_EVIDENCE } = process.env
assert.ok(home === 'http://127.0.0.1:13456' && LAB_LOGIN && CUTOVER_EVIDENCE && !process.env.DATABASE_URL)
assert.equal(ENGINE, 'chromium')
const browser = await chromium.launch({ executablePath: BROWSER_PATH })
const context = await browser.newContext({
	viewport: { width: 390, height: 844 },
	hasTouch: true,
	isMobile: true,
	locale: 'en-US',
	serviceWorkers: 'block',
})
const api = await request.newContext({ baseURL: home + '/api/v2/' })
const expect = playwrightExpect.configure({ timeout: 15_000 })
const lines = createInterface({ input: process.stdin, terminal: false })
const title = 'Private mobile recording cutover'
const original = 'Original paragraph before recording'
const caption = '星图 meeting'
const issues = []
let phase, old, page, note, token, retained

await context.route('**/*', (route) => {
	const req = route.request()
	const url = new URL(req.url())
	if (url.origin !== home) {
		if (!['blob:', 'data:'].includes(url.protocol)) issues.push('external HTTP request')
		return route.abort()
	}
	if (req.method() === 'POST' && /\/transcribe$|\/attachments$/.test(url.pathname))
		issues.push('unexpected audio upload')
	return route.continue()
})
await context.routeWebSocket(
	(url) => url.host !== new URL(home).host,
	(socket) => {
		issues.push('external WebSocket')
		socket.close()
	},
)
await context.addInitScript(() => {
	const stats = (window.cutoverAudio = { ready: 0, closed: 0, bytes: 0, segments: [], tones: [] })
	const watched = new WeakMap()
	const send = WebSocket.prototype.send
	WebSocket.prototype.send = function (data) {
		if (new URL(this.url).pathname === '/api/v2/notes/live') {
			if (!watched.has(this)) {
				const tone = { low: 0, high: 0 }
				watched.set(this, tone)
				stats.tones.push(tone)
				this.addEventListener('close', () => stats.closed++)
				this.addEventListener('message', (message) => {
					if (typeof message.data !== 'string') return
					const event = JSON.parse(message.data)
					if (event.type === 'ready') stats.ready++
					if (event.type === 'segment') stats.segments.push(event.segment.id)
				})
			}
			if (data instanceof ArrayBuffer) {
				stats.bytes += data.byteLength
				const pcm = new Int16Array(data)
				const tone = watched.get(this)
				for (let begin = 0; begin + 480 <= pcm.length; begin += 480) {
					let crossings = 0
					let audible = 0
					for (let i = begin + 1; i < begin + 480; i++) {
						if (Math.abs(pcm[i]) > 700) audible++
						if (pcm[i - 1] < 0 !== pcm[i] < 0) crossings++
					}
					if (audible < 240) continue
					if (crossings >= 6 && crossings <= 14) tone.low++
					if (crossings >= 20 && crossings <= 38) tone.high++
				}
			}
		}
		return send.call(this, data)
	}
	const input = async () => {
		const audio = new AudioContext()
		const destination = audio.createMediaStreamDestination()
		const tone = audio.createOscillator()
		const gain = audio.createGain()
		tone.type = 'triangle'
		tone.frequency.value = 270
		gain.gain.value = 0
		tone.connect(gain).connect(destination)
		tone.start()
		await audio.resume()
		window.cutoverSource = { audio, destination, tone, gain }
		return destination.stream
	}
	Object.defineProperty(navigator, 'mediaDevices', { value: { getUserMedia: input } })
})

async function call(path, method = 'GET', data, status = 200) {
	const response = await api.fetch(path, {
		method,
		data,
		maxRedirects: 0,
		headers: token ? { Authorization: 'Bearer ' + token } : {},
	})
	assert.equal(response.status(), status, method + ' synthetic API ' + path)
	return response.json()
}
const press = (where, name) => where.getByRole('button', { name, exact: true }).tap()
const panel = () => page.locator('.recorder')
const legacyTab = () => old.locator('#note-transcript-tab')
const signal = () => page.evaluate(() => window.cutoverAudio)
const activeTrack = () =>
	page.evaluate(() => window.cutoverSource.destination.stream.getAudioTracks()[0].readyState)
const capture = async (frequency = 270) =>
	page.evaluate(
		(hz) =>
			new Promise((done) => {
				const source = window.cutoverSource
				source.tone.frequency.value = hz
				source.gain.gain.value = 0.46
				setTimeout(() => {
					source.gain.gain.value = 0
					done()
				}, 900)
			}),
		frequency,
	)
const shot = (target, name) =>
	target.screenshot({ path: join(CUTOVER_EVIDENCE, name + '.png'), animations: 'disabled' })
const state = (name) => panel().locator('[data-phase="' + name + '"]')
const segments = () => call('notes/' + note + '/segments')
async function startup(target, ready) {
	const retry = target
		.getByRole('button', { name: /^(Reload (?:this )?page|重新加载(?:页面)?)$/ })
		.filter({ visible: true })
	await expect(ready.or(retry).first()).toBeVisible()
	if (await retry.isVisible()) await retry.tap()
	await expect(ready).toBeVisible()
}
async function initial() {
	token = (await call('login', 'POST', { username: 'mapper', password: LAB_LOGIN })).token
	await call('user/settings/general', 'PATCH', {
		language: 'en',
		frontend_settings: { live_notes_auto_append: true },
	})
	note = (await call('notes', 'POST', { title, content: original }, 201)).id
	assert.ok(Number.isInteger(note) && note > 0)
	old = await context.newPage()
	await old.goto(home + '/login')
	const username = old.locator('#username')
	const password = old.locator('input[type=password]').first()
	await startup(old, username)
	await username.fill('mapper')
	await password.fill(LAB_LOGIN)
	await old.locator('.login-submit').tap()
	await expect(password).toBeHidden()
	await old.goto(home + '/notes/' + note + '?section=transcript')
	await startup(old, legacyTab())
	await expect(old.locator('.note-editor__title')).toHaveValue(title)
}
async function recordFirst() {
	page = await context.newPage()
	page.setDefaultTimeout(15_000)
	page.on('pageerror', (error) => issues.push(error.name))
	await page.goto(home + '/notes/' + note + '?section=transcript')
	await startup(page, panel())
	await press(panel(), 'Recording settings and diagnostics')
	const settings = page.getByRole('dialog', { name: 'Recording settings and diagnostics' })
	await settings.getByLabel('Live speech connection').selectOption('cutover-voice')
	await press(settings, 'Done')
	await press(panel(), 'Dictate')
	await expect(state('recording')).toBeVisible()
	assert.equal(await activeTrack(), 'live')
	await capture()
	await expect.poll(async () => (await signal()).segments.length).toBe(1)
	const { items } = await segments()
	assert.equal(items.length, 1)
	assert.equal(items[0].text, caption)
	assert.equal(items[0].article_appended, true)
	retained = items[0]
	await shot(page, 'first-segment-persisted')
}
async function interrupted() {
	await expect(state('reconnecting')).toBeVisible()
	await expect(panel()).toContainText('Network interrupted. Check for missing final words.')
	await expect(panel().locator('.partial')).toHaveCount(0)
	assert.equal(await activeTrack(), 'live')
	const before = await signal()
	assert.equal(before.closed, 1)
	assert.deepEqual(before.segments, [retained.id])
	assert.equal((await api.get('info')).status(), 503)
	await capture(750)
	await expect(panel()).toContainText(/\d+\.\d s queued/)
	assert.equal((await signal()).bytes, before.bytes)
	assert.equal(await activeTrack(), 'live')
	await shot(page, 'temporarily-offline-with-queued-audio')
}
async function resumed() {
	await expect(state('recording')).toBeVisible()
	await expect.poll(async () => (await signal()).segments.length).toBe(2)
	assert.equal(await activeTrack(), 'live')
	await press(panel(), 'Stop')
	await expect(panel().getByRole('button', { name: 'Dictate', exact: true })).toBeVisible()
	await expect.poll(activeTrack).toBe('ended')
	const { items } = await segments()
	assert.equal(items.length, 2)
	assert.deepEqual(items[0], retained)
	assert.notEqual(items[1].id, retained.id)
	assert.equal(items[1].recording_id, retained.recording_id)
	assert.ok(items[1].start_ms > retained.end_ms)
	assert.equal(items[1].text, caption)
	assert.equal(items[1].article_appended, true)
	const { ready, segments: receipts, tones } = await signal()
	assert.deepEqual(
		receipts,
		items.map((item) => item.id),
	)
	assert.equal(ready, 2)
	assert.equal(tones.length, 2)
	assert.ok(tones[0].low > 0 && tones[0].high === 0)
	assert.ok(tones[1].high > 0 && tones[1].low === 0)
	await shot(page, 'resumed-and-stopped-with-two-segments')
}
async function legacyReadback() {
	const detail = await call('notes/' + note)
	assert.ok(detail.content.startsWith(original))
	assert.equal(detail.content.split(caption).length - 1, 2)
	const { items } = await segments()
	assert.deepEqual(
		items.map((item) => item.id),
		(await signal()).segments,
	)
	assert.deepEqual(
		items.map((item) => item.recording_id),
		[retained.recording_id, retained.recording_id],
	)
	await old.reload()
	await startup(old, legacyTab())
	await expect(old.locator('.note-editor__title')).toHaveValue(title)
	await legacyTab().tap()
	const rendered = old.locator('#note-transcript-panel').getByText(caption, { exact: true })
	await expect(rendered).toHaveCount(2)
	await expect(rendered.first()).toBeVisible()
	await expect(rendered.last()).toBeVisible()
	await rendered.last().scrollIntoViewIfNeeded()
	await shot(old, 'legacy-transcript-two-segments')
	console.error(
		'PASS private speech across live restart: confirmed segment kept, unsent audio recovered once, no duplicate',
	)
}

try {
	for await (const step of lines) {
		phase = step
		if (step === 'open-81') await initial()
		else if (step === 'maintenance-1') {
			assert.equal((await api.get('info')).status(), 503)
			await expect(legacyTab()).toBeVisible()
			await expect(old.locator('.note-editor__title')).toHaveValue(title)
		} else if (step === 'move-3') await recordFirst()
		else if (step === 'voice-interim') {
			await capture()
			await expect(panel().locator('.partial')).toContainText('星图')
			assert.deepEqual((await segments()).items, [retained])
			await shot(page, 'provider-interim-not-yet-durable')
		} else if (step === 'maintenance-2') await interrupted()
		else if (step === 'voice-resumed') await resumed()
		else {
			assert.equal(step, 'back-81')
			await legacyReadback()
		}
		assert.deepEqual(issues, [])
		console.log('ok')
		if (step === 'back-81') break
	}
} catch (error) {
	console.error('Failed voice phase', phase, await page?.evaluate(() => window.cutoverAudio))
	await shot(page ?? old, 'failure').catch(() => {})
	throw error
} finally {
	lines.close()
	await api.dispose()
	await browser.close()
}
