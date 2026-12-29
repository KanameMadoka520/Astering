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
	viewport: { width, height: width === 320 ? 610 : 820 },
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
const correction = 'Where did I put that thing earlier?'
const field = panel.getByRole('textbox', { name: 'Type a command', exact: true })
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
async function play(stage) {
	await state(stage)
	await expect(panel.locator('.v-stop')).toBeVisible()
	await expect(panel.locator('.v-line small[role=status]')).toContainText('Ready')
	await expect
		.poll(() => page.evaluate(() => window.recordingRig.tracks.some((t) => t.readyState === 'live')))
		.toBe(true)
	await page.evaluate(() => {
		void window.recordingRig.play(0.9)
	})
}
async function checkClearance() {
	const heading = page.locator('.notebook .library header')
	await expect(heading).toBeVisible()
	await page.evaluate(() => document.fonts.ready)
	const position = () => heading.evaluate((el) => el.offsetTop)
	const original = await position()
	await tap(trigger)
	await tap(panel.locator('.v-mode button').last())
	for (const destination of ['drive', 'notes']) {
		await field.fill('Open ' + destination)
		await field.press('Enter')
		await at('/' + destination)
		await expect(field).toBeEditable()
		await expect(field).toBeFocused()
		await expect(field).toHaveAttribute('placeholder', 'Type the next command')
		await expect(panel.locator('.v-heard')).toContainText('Open ' + destination)
	}
	await expect(heading).toBeVisible()
	await expect
		.poll(() =>
			heading.evaluate(
				(el) =>
					el.getBoundingClientRect().top -
					document.querySelector('dialog.voice-unit').getBoundingClientRect().bottom,
			),
		)
		.toBeGreaterThanOrEqual(0)
	await heading.getByRole('button', { name: 'New note' }).click({ trial: true })
	await expect(panel.locator('.v-output')).toContainText('Opened Notes')
	assert.ok(
		await panel.locator('.v-output').evaluate((el) => el.scrollWidth <= el.clientWidth + 1),
		'show the destination',
	)
	await take('clearance')
	await close()
	await expect.poll(position).toBe(original)
	assert.equal(seen.length, 0)
	assert.equal(sockets.length, 0)
	console.log('PASS next command editable, note heading and New note usable, normal inset restored')
}
async function manualCaptions() {
	await open()
	await tap(panel.locator('.v-mode button').nth(1))
	await hear()
	const status = panel.locator('.v-line small[role=status]')
	await tap(panel.getByRole('button', { name: 'Collapse', exact: true }))
	await expect(panel.locator('.v-heard')).toHaveCount(0)
	await expect(panel.locator('.v-signal')).toBeVisible()
	await expect(panel.locator('.v-stop')).toBeEnabled()
	await expect(status).toContainText(/\d+\.\d s/)
	await take('collapsed')
	await tap(panel.getByRole('button', { name: 'Expand', exact: true }))
	await expect(panel.locator('.v-heard')).toContainText(phrase)
	await expect.poll(() => sockets.at(-1)?.pcm).toBeGreaterThan(80000)
	await at('/notes')
	await state('corrected')
	// A correction needs new voiced frames. An identical utterance followed
	// only by silence can reuse the previous recognition of those frames.
	await page.evaluate(() => window.recordingRig.play(0.9))
	await expect(panel.locator('.v-heard')).toContainText('Open drive')
	await at('/notes')
	assert.equal(seen.length, 0)
	await tap(panel.locator('.v-stop'))
	await at('/drive')
	assert.equal(seen.length, 0)
	await close()
	await page.goBack()
	await at('/notes')
	console.log('PASS manual captions fold, resume without a new stream and commit on explicit stop only')
}

async function listen() {
	if (await profile.isVisible()) await tap(gear)
	await tap(panel.locator('.v-mode button').last())
	await tap(start)
	await expect(panel.getByRole('status')).toContainText('Ready')
}
async function followUps() {
	const from = sockets.length
	await listen()
	await play('settings')
	await expect(review).toBeVisible()
	await expect.poll(() => sockets.at(-1)?.closed).toBe(true)
	await expect(review).not.toBeChecked()
	await tap(review)
	await expect(checkbox).toHaveCount(0)
	await listen()
	await tap(panel.getByRole('button', { name: 'Collapse', exact: true }))
	await play('partial')
	await expect(approve).toBeVisible()
	await expect(field).toHaveValue(phrase)
	await expect(field).toBeEditable()
	await expect.poll(() => sockets.at(-1)?.closed).toBe(true)
	await at('/notes')
	assert.equal(seen.length, 3)
	await field.fill(correction)
	await expect(field).toBeFocused()
	await take('review')
	assert.ok(
		await field.evaluate((el) => el.scrollWidth <= el.clientWidth && el.scrollHeight <= el.clientHeight + 1),
		'words must fit the review field',
	)
	await field.dispatchEvent('compositionstart')
	await field.dispatchEvent('keydown', { key: 'Enter', isComposing: true })
	await field.dispatchEvent('compositionend')
	await expect(approve).toBeVisible()
	assert.equal(seen.length, 3)
	await tap(approve)
	await at('/calendar')
	assert.equal(seen.length, 4)
	assert.equal(seen[3].text, correction)
	await play('stop')
	await expect(panel).toHaveCount(0)
	await close()
	await page.goBack()
	await at('/notes')
	await open()
	await expect(review).toBeChecked()
	await tap(review)
	await expect(checkbox).toBeChecked()
	console.log(
		'PASS spoken settings, review expands, edit before submission, single corrected request and spoken stop',
	)
	await listen()
	await play('prefix')
	await expect(panel.locator('.v-output')).toContainText('Keep speaking')
	await at('/notes')
	assert.equal(seen.length, 4)
	await play('suffix')
	await at('/drive')
	await expect(panel.locator('.v-heard')).toContainText('帮我打开我的网盘')
	assert.equal(seen.length, 4)
	assert.equal(sockets.length, from + 4)
	await play('unclear')
	await expect(approve).toBeVisible()
	await expect(field).toHaveValue('得打开我上次看过的日历')
	await at('/drive')
	assert.equal(seen.length, 4)
	await field.fill('打开笔记')
	await field.press('Enter')
	await at('/notes')
	await play('stop')
	await expect(panel).toHaveCount(0)
	await close()
	assert.equal(seen.length, 4)
	console.log(
		'PASS two real ASR segments merged locally, questionable phrase requires review, corrected by keyboard',
	)
}
async function uncertainReply(headers) {
	const note = await context.request.post(api + '/notes', {
		headers,
		data: { title: '研究计划草案', content: 'Private text' },
	})
	assert.ok(note.ok())
	await open()
	await expect(checkbox).toBeChecked()
	await panel.locator('[data-delay]').selectOption('0.5')
	const entries = panel.locator('.v-body > ol button')
	const from = sockets.length
	await listen()
	await play('near')
	await expect(entries).toHaveCount(1)
	await expect(entries.first()).toContainText('研究计划草案')
	await play('uncertain')
	await expect(panel.locator('.v-heard')).toContainText('是这个吗')
	await expect(entries).toHaveCount(1)
	await at('/notes')
	await take('uncertain')
	await play('decline')
	await expect(panel.locator('.v-output')).toContainText('Dismissed')
	await expect(entries).toHaveCount(0)
	await at('/notes')
	await play('corrected')
	await at('/drive')
	await play('stop')
	await expect(panel).toHaveCount(0)
	await close()
	assert.equal(sockets.length, from + 1)
	assert.equal(seen.length, 4)
	await page.goBack()
	await at('/notes')
	console.log('PASS uncertain answer retains the choice, refusal clears it and the next command works')
}
async function quietGap() {
	await open()
	await panel.locator('[data-delay]').selectOption('adaptive')
	const from = paths.length
	await listen()
	await play('self_correction')
	await at('/drive')
	await expect(panel.locator('.v-heard')).toContainText('打开日历，不对，打开网盘')
	const startTime = await page.evaluate(() => performance.now())
	await page.waitForFunction(
		(start) => performance.now() - start > 6700 && window.recordingRig.tracks.at(-1)?.readyState === 'live',
		startTime,
		{ timeout: 10800 },
	)
	assert.equal(
		paths.slice(from).some((path) => path.startsWith('/calendar')),
		false,
	)
	await play('stop')
	await expect(panel).toHaveCount(0)
	await close()
	assert.equal(seen.length, 4)
	await page.goBack()
	await at('/notes')
	console.log('PASS corrected destination, continuous microphone after 6.7 seconds of silence, spoken stop')
}
try {
	const headers = await login(context, users[0])
	const prefs = await (await context.request.get(api + '/ai/preferences', { headers })).json()
	await page.goto('/notes')
	await checkClearance()
	await manualCaptions()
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
	await followUps()
	await uncertainReply(headers)
	await quietGap()
	await open()
	await preview(5)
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
	assert.equal(seen.length, 5)
	for (const [index, data] of seen.entries()) {
		assert.equal(data.method, 'assistant')
		assert.equal(data.connection_id, 'navigation')
		assert.equal(data.profile_id, 'custom-1')
		assert.equal(data.text, index === 3 ? correction : phrase)
		assert.equal((data.recent ?? []).length, 0)
	}
	assert.deepEqual(issues, [])
	assert.equal(documents, 1)
	assert.equal(sockets.length, 14)
	console.log('PASS stale authorization refused after early reply', engine, width, { checks, documents })
} catch (e) {
	console.log('stopped', new URL(page.url()).pathname, seen.length, { paths, sockets, issues, checks })
	await take('failure').catch(() => {})
	throw e
} finally {
	await browser.close()
}
