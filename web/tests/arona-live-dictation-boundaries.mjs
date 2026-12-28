import assert from 'node:assert/strict'
import { access, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { expect as baseExpect } from '@playwright/test'
import { microphone } from './arona-voice-rig.mjs'
import { api, base, browser, chats, engine, english, evidence, login, sameOrigin, users } from './arona-flow-lab.mjs'

const expect = baseExpect.configure({ timeout: 12_000 })
const mobile = engine === 'webkit'
const width = mobile ? 320 : 1440
const context = await browser.newContext({
	baseURL: base, locale: 'en', viewport: { width, height: 900 },
	isMobile: mobile, hasTouch: mobile, serviceWorkers: 'block',
})
const page = await context.newPage()
const model = process.env.ARONA_PRIVATE_MODE
const recognizer = process.env.ARONA_SPEECH_MODE
assert.ok(model?.endsWith('/peer/mode') && recognizer?.endsWith('/speech/peer/mode'))
const issues = []
const phases = []
const writes = []
let uploads = 0
const button = (parent, name) => parent.getByRole('button', { name, exact: true })
const launcher = button(page, 'Open Arona panel')
const dock = page.getByRole('dialog', { name: 'Arona panel', exact: true })
const panel = page.getByRole('dialog', { name: 'Dictation', exact: true })
const settings = button(panel, 'Voice settings')
const start = button(panel, 'Start recording')
const input = page.locator('#main-content .ar-composer textarea')
const dockInput = dock.locator('.ar-composer textarea')
const username = page.locator('input[autocomplete=username]')
const stats = () => page.evaluate(() => ({
	captures: window.recordingRig.tracks.map((track) => track.readyState),
	sessions: window.dictationSockets,
}))
page.setDefaultTimeout(13_000)
page.on('pageerror', (error) => issues.push(error.name))
page.on('request', (request) => {
	if (request.method() !== 'POST') return
	const path = new URL(request.url()).pathname
	if (path === api + '/ai/transcribe' || path === api + '/ai/cleanup') uploads++
	if (path.startsWith(chats + '/') && path.endsWith('/messages')) writes.push(request.postDataJSON().message)
})

async function loginForm(person, next) {
	await username.or(next).first().waitFor()
	if (await username.isVisible()) {
		await username.fill(person.username)
		await page.locator('#password').fill(person.password)
		await page.locator('button[type=submit]').click()
	}
	await expect(username).toBeHidden()
}

async function startHeld(root, number, length = 0.48) {
	await writeFile(recognizer, 'hold')
	await button(root, 'Dictate').click()
	await expect(settings).toBeEnabled()
	await settings.click()
	await expect(panel.getByLabel('Speech recognition').locator('option:checked')).toContainText('Isolated live recognizer')
	await settings.click()
	await button(panel, 'Continuous').click()
	await (mobile ? start.tap() : start.click())
	await expect(panel.getByRole('status')).toContainText('Ready')
	await page.evaluate((length) => window.recordingRig.play(length), length)
	await expect(panel.locator('.v-heard')).toContainText('星图')
	await expect.poll(async () => (await stats()).sessions.length).toBe(number)
	const { captures, sessions } = await stats()
	assert.equal(captures.at(-1), 'live')
	assert.equal(sessions.at(-1).partial, true)
	assert.equal(sessions.at(-1).final, false)
}
async function waitClosed(number, total = number) {
	await expect(panel).toBeHidden()
	await expect.poll(stats).toEqual({
		captures: Array.from({ length: total }, () => 'ended'),
		sessions: Array.from({ length: total }, () => ({ closed: true, partial: true, final: false })),
	})
	await writeFile(recognizer, 'normal')
	await expect.poll(async () =>
		access(join(dirname(recognizer), 'closed-' + number)).then(() => true, () => false)).toBe(true)
}

async function selectChat(id) {
	const sidebar = page.getByRole('complementary', { name: 'Conversations', exact: true })
	if (!(await sidebar.isVisible())) await button(page, 'Conversation history').click()
	await page.locator(`.ar-entry a[href*="${id}"]`).click()
	await expect.poll(() => new URL(page.url()).searchParams.get('chat')).toBe(id)
}

async function signOut() {
	if (mobile) {
		await button(page, 'Conversation history').click()
		await button(page.getByRole('dialog', { name: 'History', exact: true }), 'Open Astering menu').click()
		await button(page.getByRole('dialog', { name: 'Navigation', exact: true }), 'Account and display').click()
	} else {
		await button(page, 'Account and display').click()
	}
	await button(page.getByRole('dialog', { name: 'Account and display', exact: true }), 'Sign out').click()
	await expect(username).toBeVisible()
}

try {
	await sameOrigin(context, issues)
	const host = new URL(base).host
	await context.routeWebSocket((url) => url.host !== host, (socket) => {
		issues.push('external WebSocket')
		return socket.close()
	})
	await english(page, users[0].uid)
	await english(page, users[1].uid)
	await microphone(page, engine)
	await page.addInitScript((speechPath) => {
		window.dictationSockets = []
		const watched = new WeakSet()
		const send = WebSocket.prototype.send
		WebSocket.prototype.send = function (data) {
			if (new URL(this.url).pathname === speechPath && !watched.has(this)) {
				watched.add(this)
				const state = { closed: false, partial: false, final: false }
				window.dictationSockets.push(state)
				this.addEventListener('close', () => { state.closed = true })
				this.addEventListener('message', (event) => {
					if (typeof event.data !== 'string') return
					const frame = JSON.parse(event.data)
					if (frame.type === 'transcript') {
						if (frame.final) state.final = true
						else state.partial = true
					}
				})
			}
			send.call(this, data)
		}
	}, api + '/ai/speech/live')
	const headers = await login(context, users[0])
	const reader = await login(context, users[1])
	await context.clearCookies()
	const create = async (actor, title) => {
		const response = await context.request.post(chats, { headers: actor, data: { title } })
		assert.equal(response.status(), 201)
		return (await response.json()).id
	}
	const [first, second, independent] = await Promise.all([
		create(headers, 'The first listening chat'), create(headers, 'Another listening chat'),
		create(reader, 'The independent listening chat'),
	])
	const record = async (id, actor = headers) => {
		const response = await context.request.get(chats + '/' + id, { headers: actor })
		assert.equal(response.status(), 200)
		return response.json()
	}

	await page.goto(base + '/drive')
	await loginForm(users[0], launcher)
	await launcher.click()
	const prompt = 'Open the long keyboard survey.'
	await dockInput.fill(prompt)
	const accepted = page.waitForResponse((response) =>
		response.request().method() === 'POST' && response.url().endsWith('/messages'))
	await button(dock, 'Send').click()
	const response = await accepted
	assert.equal(response.status(), 201)
	const dockChat = new URL(response.url()).pathname.split('/').at(-2)
	assert.ok(dockChat)
	await expect(dock.getByText('End of the synthetic field survey.', { exact: true })).toBeVisible()
	await dockInput.fill('Keep the floating editor draft.')
	const original = await dockInput.elementHandle()
	assert.ok(original)
	await startHeld(dock, 1, 5)
	assert.equal((await record(dockChat)).turns[0].status, 'running')
	await button(dock, 'Minimize').click()
	await expect(dock).toBeHidden()
	await waitClosed(1)
	assert.equal((await record(dockChat)).turns[0].status, 'running')
	await writeFile(model, 'release-dock')
	await expect.poll(async () => (await record(dockChat)).turns[0].status).toBe('completed')
	await launcher.click()
	await expect(dockInput).toHaveValue('Keep the floating editor draft.')
	assert.ok(await dockInput.evaluate((node, before) => node === before, original))
	await original.dispose()
	assert.deepEqual(writes, [prompt])
	await page.screenshot({ path: join(evidence, 'dictation-floating-return.png') })
	phases.push('minimized actual overlapping voice and assistant streams, reopened original draft')

	await page.goto(base + '/ai?chat=' + first)
	await expect(input).toBeVisible()
	await page.evaluate(() => { window.dictationDocument = true })
	await input.fill('Keep the first chat draft.')
	await selectChat(second)
	await input.fill('Keep the second chat draft.')
	await startHeld(page, 1)
	await button(panel, 'Stop and transcribe').click()
	await expect.poll(async () => (await stats()).captures.at(-1)).toBe('ended')
	assert.equal((await stats()).sessions.at(-1).closed, false)
	await page.goBack()
	await expect(page).toHaveURL(base + '/ai?chat=' + first)
	await waitClosed(2, 1)
	await expect(input).toHaveValue('Keep the first chat draft.')
	await page.goForward()
	await expect(page).toHaveURL(base + '/ai?chat=' + second)
	await expect(input).toHaveValue('Keep the second chat draft.')
	assert.equal(await page.evaluate(() => window.dictationDocument), true)
	phases.push('same-document history discarded a pending provider final from the other chat')

	await startHeld(page, 2)
	await signOut()
	await waitClosed(3, 2)
	await loginForm(users[1], page.getByRole('link', { name: 'Arona', exact: true }).first())
	assert.equal(await page.evaluate(() => window.dictationDocument), true)
	// Keep the same document if sign-in restored an Arona URL. Otherwise use
	// the signed-in site's normal navigation to open the second account's chat.
	if (new URL(page.url()).pathname !== '/ai') {
		if (mobile) {
			await button(page, 'Open navigation').click()
			await page.getByRole('dialog', { name: 'Navigation', exact: true })
				.getByRole('link', { name: 'Arona', exact: true }).click()
		} else {
			await page.getByRole('link', { name: 'Arona', exact: true }).first().click()
		}
	}
	await page.getByRole('button', { name: /^The independent listening chat/ }).click()
	await expect(page).toHaveURL(base + '/ai?chat=' + independent)
	await expect(input).toHaveValue('')
	await input.fill('A new draft for the other account.')
	await button(page, 'Dictate').click()
	await expect(settings).toBeEnabled()
	await settings.click()
	await expect(panel.getByLabel('Speech recognition').locator('option:checked')).toContainText('Independent live recognizer')
	await expect(panel.locator('.v-heard')).toHaveCount(0)
	await expect(input).toHaveValue('A new draft for the other account.')
	await expect(page.getByText('Another listening chat', { exact: true })).toHaveCount(0)
	assert.equal(await page.evaluate(() => [localStorage, sessionStorage].some((store) =>
		Object.values(store).some((value) => /Keep the (first|second) chat draft|星图 meeting/.test(value)))), false)
	assert.equal((await stats()).sessions.length, 2)
	assert.equal(await page.evaluate(() => window.dictationDocument), true)
	assert.deepEqual(writes, [prompt])
	assert.equal(uploads, 0)
	assert.deepEqual(issues, [])
	assert.deepEqual((await record(first)).turns, [])
	assert.deepEqual((await record(second)).turns, [])
	assert.deepEqual((await record(independent, reader)).turns, [])
	await button(panel, 'Close voice panel').click()
	await page.screenshot({ path: join(evidence, 'dictation-account-return.png') })
	console.log('PASS held real WSS subtitles did not cross a floating minimize, browser history or account change', engine, width)
} catch (error) {
	console.error('Completed dictation stages:', phases)
	await page.screenshot({ path: join(evidence, 'dictation-boundary-failure.png') }).catch(() => {})
	throw error
} finally {
	await writeFile(recognizer, 'normal')
	await writeFile(model, 'release-dock')
	await browser.close()
}
