import assert from 'node:assert/strict'
import { join } from 'node:path'
import { expect as baseExpect } from '@playwright/test'
import {
	api,
	base,
	browser,
	chats,
	engine,
	english,
	evidence,
	login,
	sameOrigin,
	users,
} from './arona-flow-lab.mjs'
import { microphone } from './arona-voice-rig.mjs'

const expect = baseExpect.configure({ timeout: 12_000 })
const width = engine === 'webkit' ? 390 : 320
const context = await browser.newContext({
	baseURL: base,
	locale: 'en',
	viewport: { width, height: 844 },
	isMobile: true,
	hasTouch: true,
	serviceWorkers: 'block',
})
const page = await context.newPage()
const issues = []
const speechRequests = []
const input = page.getByRole('textbox', { name: 'Message Arona', exact: true })
const tip = page.getByRole('region', { name: 'Web app shortcut', exact: true })
const username = page.locator('input[autocomplete=username]')
const prompt = 'First visit draft.'
let sends = 0
let navigations = 0
const transcriptLazy = process.env.ARONA_TRANSCRIPT_LAZY_REGRESSION === '1'
let transcriptRequests = 0
let allowTranscript = false
let successfulStream = false
const held = Promise.withResolvers()
page.setDefaultTimeout(13_000)
page.on('pageerror', (error) => issues.push(error.name))
page.on('request', (request) => {
	if (request.isNavigationRequest() && request.frame() === page.mainFrame()) navigations++
	const path = new URL(request.url()).pathname
	if (request.method() !== 'POST') return
	if (path.startsWith(chats + '/') && path.endsWith('/messages')) sends++
	if (
		path === api + '/ai/transcribe' ||
		path === api + '/ai/cleanup' ||
		path.startsWith(api + '/ai/navigation/')
	)
		speechRequests.push(path)
})
page.on('websocket', (socket) => {
	if (new URL(socket.url()).pathname === api + '/ai/speech/live') speechRequests.push('live')
})

try {
	await sameOrigin(context, issues)
	if (transcriptLazy) {
		page.on('response', (response) => {
			const path = new URL(response.url()).pathname
			if (
				response.ok() &&
				path.startsWith(chats + '/') &&
				response.headers()['content-type']?.startsWith('text/event-stream')
			)
				successfulStream = true
		})
		await page.route(
			(url) => /^\/assets\/Transcript-[\w-]{8}\.js$/.test(url.pathname),
			async (route) => {
				transcriptRequests++
				if (transcriptRequests === 1) await held.promise
				if (allowTranscript) return route.continue()
				return route.fulfill({ status: 503, contentType: 'text/plain', body: 'Synthetic transcript outage' })
			},
		)
	}
	await context.routeWebSocket(
		(address) => address.host !== new URL(base).host,
		(ws) => {
			issues.push('external WebSocket')
			return ws.close()
		},
	)
	await english(page, users[0].uid)
	await microphone(page, engine)
	const headers = await login(context, users[0])
	await page.goto(base + '/', { waitUntil: 'domcontentloaded' })
	await username.or(tip).first().waitFor()
	if (await username.isVisible()) {
		await username.fill(users[0].username)
		await page.locator('#password').fill(users[0].password)
		await page.locator('button[type=submit]').click()
	}
	await expect(tip.getByRole('button', { name: 'Add Astering to Home Screen', exact: true })).toBeVisible()
	await page.screenshot({ path: join(evidence, 'first-visit-home-tip.png') })
	const initial = navigations
	await page.getByRole('button', { name: 'Open navigation', exact: true }).click()
	await page
		.getByRole('dialog', { name: 'Navigation', exact: true })
		.getByRole('link', { name: 'Arona', exact: true })
		.click()
	await expect(page).toHaveURL(base + '/ai')
	await expect(input).toBeVisible()
	await expect(tip).toHaveCount(0)
	if (transcriptLazy) assert.equal(transcriptRequests, 0)
	await input.fill(prompt)
	assert.equal(sends, 0)
	const at = await page.locator('.ar-composer').boundingBox()
	assert.ok(at && at.x >= 0 && at.x + at.width <= width + 1 && at.y + at.height <= 844)
	assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
	await page.screenshot({ path: join(evidence, 'first-visit-chat-draft.png') })
	const dictate = page.getByRole('button', { name: 'Dictate', exact: true })
	await dictate.press('Space')
	const voice = page.getByRole('dialog', { name: 'Dictation', exact: true })
	await expect(
		voice.getByText('No speech service selected. Configure speech in Models & sharing.', { exact: true }),
	).toBeVisible()
	await expect(voice.getByRole('button', { name: 'Start recording', exact: true })).toHaveCount(0)
	await expect(voice.getByLabel('Speech recognition').getByRole('option')).toHaveCount(1)
	await page.screenshot({ path: join(evidence, 'first-visit-no-recognizer.png') })
	await page.keyboard.press('Escape')
	await expect(voice).toBeHidden()
	await expect(dictate).toBeFocused()
	await expect(input).toHaveValue(prompt)
	assert.equal(await page.evaluate(() => window.recordingRig.requested), 0)
	assert.deepEqual(speechRequests, [])
	console.log(
		'PASS absent speech configuration explains setup, never requests a microphone and keeps the new draft',
	)
	await expect(page.getByRole('button', { name: 'Send', exact: true })).toBeEnabled()
	await input.press('End')
	await input.press('Enter')
	await expect(input).toHaveValue(prompt + '\n')
	assert.equal(sends, 0)
	await input.press('Control+Enter')
	const reply = page.getByText('The first chat reply is ready.', { exact: true })
	if (transcriptLazy) {
		await expect.poll(() => transcriptRequests).toBe(1)
		await expect.poll(() => new URL(page.url()).searchParams.has('chat')).toBe(true)
	} else {
		await expect(reply).toBeVisible()
	}
	const id = new URL(page.url()).searchParams.get('chat')
	assert.ok(id)
	if (transcriptLazy) {
		await expect
			.poll(async () => {
				const answer = await context.request.get(`${chats}/${id}`, { headers })
				return answer.ok() ? (await answer.json()).turns[0]?.status : null
			})
			.toBe('completed')
		assert.equal(successfulStream, true)
		await expect(reply).toHaveCount(0)
		held.resolve()
		const retry = page.getByRole('button', { name: 'Retry loading transcript', exact: true })
		await expect(retry).toBeVisible()
		await input.fill('Retain this follow-up draft')
		allowTranscript = true
		await retry.press('Enter')
		await expect(reply).toBeVisible()
		await expect(input).toHaveValue('Retain this follow-up draft')
		assert.ok(transcriptRequests > 1 && transcriptRequests < 6)
		console.log(
			'PASS the first real SSE finished while transcript JS was held, then one keyboard retry preserved the new draft',
		)
	}
	const record = await context.request.get(`${chats}/${id}`, { headers })
	assert.equal(record.status(), 200)
	const { turns } = await record.json()
	assert.equal(turns.length, 1)
	assert.equal(turns[0].prompt, prompt)
	assert.equal(turns[0].status, 'completed')
	const options = turns[0].result.configuration
	assert.equal(options.mode, 'write')
	assert.equal(options.approval, 'unattended')
	assert.equal(options.allow_delete, true)
	assert.equal(options.search_mode, 'auto')
	assert.equal(options.enable_subagents, true)
	assert.deepEqual(options.tool_modules, {
		project_tasks: 'write', compass: 'write', notes: 'write', wellness: 'write',
	})
	await expect(page.locator('[data-profile-restricted]')).toHaveCount(0)
	if (transcriptLazy) await expect(page.locator('button.ar-title small')).toHaveText(/^1 turn · /)
	await expect(tip).toHaveCount(0)
	assert.equal(sends, 1)
	assert.equal(navigations, initial)
	assert.deepEqual(issues, [])
	console.log(
		'PASS first Home visit shows installation help, mobile chat has an unobstructed composer and keyboard sends exactly once',
		engine,
		width,
	)
} catch (error) {
	await page.screenshot({ path: join(evidence, 'first-visit-failure.png') }).catch(() => {})
	throw error
} finally {
	held.resolve()
	await browser.close()
}
