import {writeFile} from 'node:fs/promises'
import {join} from 'node:path'
import WebSocket from 'ws'
import {apiRootUrl} from '../../support/apiUrl'
import type {Page} from '@playwright/test'
import {test, expect} from '../../support/fixtures'
import {nativeWebsite, origin} from '../../support/androidWebsite'

// The full browser exercises getUserMedia, OS rate conversion and the actual
// AudioWorklet. Never use a physical microphone or a personal speech connection.
const sample = process.env.ASTERING_NAV_MIC_WAV
test.skip(!sample || !process.env.ASTERING_NAVIGATION_SOCKET, 'Requires the isolated recognizer and a synthetic microphone sample')
if (sample) {
	test.use({
		channel: 'chromium',
		launchOptions: {args: [
			'--use-fake-device-for-media-stream',
			'--use-file-for-fake-audio-capture=' + sample + '%noloop',
		]},
	})
}

async function listen(page: Page) {
	const record = page.locator('[data-navigation-record]')
	await expect(record).toBeEnabled()
	const words: string[] = []
	const inspect = (message: string | Buffer) => {
		const event = JSON.parse(message.toString())
		if (event.type === 'transcript' || event.type === 'done') words.push(event.text)
	}
	if (page.url().startsWith(origin)) {
		// Native fixture is HTTPS. Forward this one socket to the isolated local API.
		const url = new URL(apiRootUrl(process.env.API_URL || 'http://127.0.0.1:3456'))
		expect(['localhost', '127.0.0.1', '[::1]']).toContain(url.hostname)
		await page.routeWebSocket('wss://astering-layout.test/api/v2/ai/speech/live', client => {
			const socket = new WebSocket('ws://' + url.host + '/api/v2/ai/speech/live', {origin: url.origin})
			client.onMessage(message => {
				if (socket.readyState === WebSocket.CONNECTING) socket.once('open', () => socket.send(message))
				else if (socket.readyState === WebSocket.OPEN) socket.send(message)
			})
			socket.on('message', data => {
				inspect(data.toString())
				client.send(data.toString())
			})
			socket.on('error', () => client.close())
			socket.on('close', () => client.close())
			client.onClose(() => socket.close())
		})
	} else {
		page.on('websocket', socket => {
			if (socket.url().endsWith('/api/v2/ai/speech/live')) socket.on('framereceived', frame => inspect(frame.payload))
		})
	}
	await record.click()
	await expect(page.locator('.nav-prompt')).toContainText('Listening')
	await expect(page.locator('[data-voice-wave][data-active=true]')).toBeVisible()
	await expect(page).toHaveURL(url => url.pathname === '/notes', {timeout: 14000})
	expect(words.length).toBeGreaterThan(1)
	expect(words.at(-1)).toContain('笔记')
	await expect(page.locator('.notes-page')).toBeVisible()
	await page.evaluate(() => {
		Object.defineProperty(navigator, 'clipboard', {
			configurable: true,
			value: {writeText: async (value: string) => { document.documentElement.dataset.report = value }},
		})
	})
	await page.locator('[data-navigation-trigger]:visible').first().click()
	await page.locator('[data-navigation-options] > summary').click()
	await page.locator('[data-navigation-diagnostics] summary').click()
	await page.locator('[data-navigation-trace-copy]').click()
	const report = await page.locator('html').getAttribute('data-report')
	expect(report).not.toContain('笔记')
	const trace = JSON.parse(report || '{}').attempts[0]
	expect(trace).toMatchObject({
		source: 'balanced', path: 'direct', outcome: 'done',
		pauseMs: expect.any(Number), asrMs: expect.any(Number),
		responseMs: expect.any(Number), routeMs: expect.any(Number),
	})
	expect(trace.responseMs).toBeGreaterThanOrEqual(trace.asrMs + trace.pauseMs)
	const timing = JSON.stringify(trace)
	await test.info().attach('speech-timings', {body: timing, contentType: 'application/json'})
	if (process.env.ASTERING_NAV_LAB) {
		await writeFile(join(process.env.ASTERING_NAV_LAB, 'mic-' + page.viewportSize()?.width + '.json'), timing)
	}
	await page.locator('[data-navigation-close]').click()
}

test('keyboard shortcut through the browser microphone to the notes page', async ({authenticatedPage: page}) => {
	await page.goto('/')
	const url = new URL(page.url())
	expect(['localhost', '127.0.0.1', '[::1]']).toContain(url.hostname)
	await page.context().grantPermissions(['microphone'], {origin: url.origin})
	await expect(page.locator('[data-navigation-trigger="header"]')).toBeVisible()
	await page.keyboard.press('Alt+j')
	await listen(page)
})

test.describe('Android web bridge with browser microphone', () => {
	test.use({isMobile: true, hasTouch: true})
	for (const width of [320, 390]) {
		test('speech opens notes at ' + width, async ({page, baseURL, userToken}) => {
			await page.setViewportSize({width, height: 820})
			await nativeWebsite(page, userToken, baseURL || 'http://127.0.0.1:4173', 73)
			await page.context().grantPermissions(['microphone'], {origin})
			await page.goto(origin + '/')
			await page.locator('[data-navigation-trigger="home"]').tap()
			await listen(page)
			await expect(page).toHaveURL(origin + '/notes')
			expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThan(2)
			await page.goto('about:blank')
		})
	}
})
