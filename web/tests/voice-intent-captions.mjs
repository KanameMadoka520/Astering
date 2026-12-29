// Play real PCM, script only the decoder's replies at its private Unix socket.
// A separate TLS classifier checks every model request, including the binding.
import assert from 'node:assert/strict'
import { rename, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { expect as baseExpect } from '@playwright/test'
import { api, base, browser, engine, english, evidence, login, sameOrigin, users } from './arona-flow-lab.mjs'
import { microphone } from './arona-voice-rig.mjs'

const expect = baseExpect.configure({ timeout: 8500 })
const signal = process.env.VOICE_CAPTION
const width = Number(process.env.VOICE_WIDTH)
assert.match(signal, /^\/tmp\/a3-voice-intent-[a-zA-Z0-9_-]+\/caption-state$/)
assert.ok([320, 390, 1440].includes(width))
const mobile = width !== 1440
const context = await browser.newContext({
	baseURL: base,
	locale: 'en',
	viewport: { width, height: mobile ? 820 : 900 },
	isMobile: mobile && engine !== 'firefox',
	hasTouch: mobile,
	serviceWorkers: 'block',
})
const page = await context.newPage()
page.setDefaultTimeout(11000)
const issues = [],
	seen = [],
	paths = [],
	sockets = []
await sameOrigin(context, issues)
await microphone(page, engine)
await english(page, users[0].uid)
let documents = 0,
	checks = 0
const phrase = 'Where should I look for it?'
page.on('pageerror', (err) => issues.push(err.name))
page.on('framenavigated', (fr) => {
	if (!fr.parentFrame()) paths.push(new URL(fr.url()).pathname)
})
page.on('request', (request) => {
	const path = new URL(request.url()).pathname
	if (request.resourceType() === 'document') documents++
	if (path === api + '/ai/navigation/options') checks++
	if (path === api + '/ai/navigation/intent') seen.push(request.postDataJSON())
	else if (request.method() !== 'GET' && path.startsWith(api + '/ai/')) issues.push('unexpected API')
})
page.on('websocket', (socket) => {
	if (new URL(socket.url()).pathname !== api + '/ai/speech/live') return
	const stats = { pcm: 0, closed: false, partial: 0 }
	sockets.push(stats)
	socket.on('close', () => (stats.closed = true))
	socket.on('framesent', ({ payload }) => {
		if (typeof payload !== 'string') stats.pcm += payload.length
	})
	socket.on('framereceived', ({ payload }) => {
		if (typeof payload === 'string') {
			const event = JSON.parse(payload)
			if (event.type === 'transcript' && event.text === phrase) stats.partial++
		}
	})
})
const panel = page.locator('dialog.voice-unit')
const gear = panel.getByRole('button', { name: 'Voice settings', exact: true })
const trigger = page.getByRole('button', { name: 'Voice control', exact: true })
const profile = panel.locator('[data-command-profile]')
const approve = panel.locator('[data-approve-command]')
const checkbox = panel.locator('[data-command-anticipate]')
const review = panel.locator('[data-review-first]')
const likely = panel.locator('[data-command-prediction]')
const start = panel.locator('.v-start')
const take = (name) =>
	page.screenshot({ path: join(evidence, width + '-' + name + '.png'), animations: 'disabled' })
const at = (path) => expect(page).toHaveURL((url) => url.pathname === path)
const tap = (button) => (mobile ? button.tap() : button.click())
async function state(value) {
	await writeFile(signal + '.next', value)
	await rename(signal + '.next', signal)
}
async function open() {
	if (!(await panel.isVisible())) await tap(trigger)
	await expect(panel).toBeVisible()
	await expect(panel.locator('.v-mode button').first()).toBeVisible()
	await tap(panel.locator('.v-mode button').first())
	if (!(await profile.isVisible())) await tap(gear)
}
async function hear() {
	await state('partial')
	if (await profile.isVisible()) await tap(gear)
	await tap(start)
	await expect(panel.getByRole('status')).toContainText('Ready')
	await page.evaluate(() => {
		// Escape may close the worklet graph before its oscillator ends.
		// Track and socket teardown are observable even in that case.
		void window.recordingRig.play(2.6)
	})
	await expect(panel.locator('.v-heard')).toContainText(phrase)
}
async function preview(count) {
	await hear()
	await expect(likely).toContainText(/Likely destination.*Calendar/i)
	await at('/notes')
	assert.equal(seen.length, count)
	assert.ok(sockets.at(-1).pcm > 8000)
	assert.ok(sockets.at(-1).partial >= 1)
	assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false)
}
async function close() {
	if (await panel.isVisible()) await page.keyboard.press('Escape')
	await expect(panel).toHaveCount(0)
	await expect
		.poll(() => page.evaluate(() => window.recordingRig.tracks.every((t) => t.readyState === 'ended')))
		.toBe(true)
	await expect.poll(() => sockets.every((s) => s.closed)).toBe(true)
}
try {
	const headers = await login(context, users[0])
	const prefs = await (await context.request.get(api + '/ai/preferences', { headers })).json()
	await page.goto('/notes')
	await open()
	await expect(profile).toHaveValue('')
	await profile.selectOption({ label: 'Quick turns · swift-classifier' })
	await expect(checkbox).not.toBeChecked()
	await hear()
	await state('corrected')
	await at('/drive')
	assert.equal(seen.length, 0)
	await close()
	console.log('PASS model selected but incomplete text not sent by default')
	await page.goBack()
	await at('/notes')
	await open()
	await expect(checkbox).not.toBeChecked()
	await tap(checkbox)
	await expect(checkbox).toBeChecked()
	await preview(1)
	await take('prediction')
	await state('corrected')
	await at('/drive')
	assert.ok(!paths.includes('/calendar'))
	assert.equal(seen.length, 1)
	await close()
	console.log('PASS changed destination, no speculative routing or second charge')
	await page.goBack()
	await at('/notes')
	await open()
	await expect(checkbox).toBeChecked()
	await tap(review)
	await expect(checkbox).toHaveCount(0)
	await hear()
	await expect(approve).toBeVisible()
	await at('/notes')
	assert.equal(seen.length, 1)
	await close()
	await open()
	await tap(review)
	await preview(2)
	await close()
	await at('/notes')
	assert.equal(seen.length, 2)
	console.log('PASS review blocks preview, Escape discards preview and releases microphone')
	await open()
	await preview(3)
	const prior = checks
	await at('/calendar')
	assert.ok(checks > prior, 'must recheck model binding without replaying text')
	assert.equal(seen.length, 3)
	await close()
	console.log('PASS final reuses the single authorized response')
	await page.goBack()
	await at('/notes')
	await open()
	await preview(4)
	const res = await context.request.post(api + '/ai/preferences', {
		headers,
		data: {
			revision: prefs.revision,
			default_profile: prefs.default_profile,
			profiles: prefs.profiles.map((p) => ({ ...p, options: { ...p.options, connection_id: 'long-chat' } })),
		},
	})
	assert.equal(res.status(), 200)
	assert.equal((await res.json()).profiles[0].options.connection_id, 'long-chat')
	await expect(panel.locator('[data-basic-voice]')).toBeVisible()
	await at('/notes')
	await take('rebound')
	await close()
	assert.equal(seen.length, 4)
	for (const data of seen) {
		assert.equal(data.method, 'assistant')
		assert.equal(data.connection_id, 'navigation')
		assert.equal(data.profile_id, 'custom-1')
		assert.equal(data.text, phrase)
		assert.equal((data.recent ?? []).length, 0)
	}
	assert.deepEqual(issues, [])
	assert.equal(documents, 1)
	assert.equal(sockets.length, 6)
	console.log('PASS stale authorization refused after early reply', engine, width, { checks, documents })
} catch (e) {
	console.log('stopped', new URL(page.url()).pathname, seen.length, { paths, sockets, issues, checks })
	await take('failure').catch(() => {})
	throw e
} finally {
	await browser.close()
}
