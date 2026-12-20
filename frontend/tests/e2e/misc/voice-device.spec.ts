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
	// A passive Chromium response event can omit the body of a large upload.
	// Inspect it at dispatch, then forward it unchanged to the actual API.
	const endpoint = '**/api/v2/ai/navigation/transcribe'
	const sources: string[] = []
	await page.route(endpoint, async route => {
		const request = route.request()
		if (request.method() === 'POST') sources.push(request.postDataJSON()?.source)
		await route.fallback()
	})
	const result = page.waitForResponse(response =>
		response.request().method() === 'POST' && new URL(response.url()).pathname === '/api/v2/ai/navigation/transcribe',
	)
	await record.click()
	await expect(page.locator('.nav-prompt')).toContainText('Listening')
	const response = await result
	expect(response.ok()).toBe(true)
	expect(sources).toEqual(['local'])
	expect((await response.json()).text).toContain('笔记')
	await expect(page).toHaveURL(url => url.pathname === '/notes')
	await expect(page.locator('.notes-page')).toBeVisible()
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
