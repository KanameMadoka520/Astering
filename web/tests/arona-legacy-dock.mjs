import assert from 'node:assert/strict'
import { join } from 'node:path'
import { expect } from '@playwright/test'
import { base, browser, evidence, login, sameOrigin, users } from './arona-flow-lab.mjs'

const context = await browser.newContext({
	baseURL: base, locale: 'en', viewport: { width: 320, height: 640 }, serviceWorkers: 'block',
	hasTouch: true, isMobile: true,
})
const page = await context.newPage()
page.setDefaultTimeout(12_000)
const issues = []
await sameOrigin(context, issues)
try {
	const headers = await login(context, users[0])
	await page.addInitScript(({ origin, token }) => {
		localStorage.setItem('API_URL', origin)
		localStorage.setItem('token', token)
		Object.assign(window, { API_URL: origin })
	}, { origin: base, token: headers.Authorization.slice('Bearer '.length) })
	await page.goto(base + '/', { waitUntil: 'domcontentloaded' })
	const open = page.getByRole('button', { name: 'Open floating Arona', exact: true })
	await open.click()
	const panel = page.locator('.arona-panel')
	const editor = panel.getByLabel('Your request', { exact: true })
	const draft = 'Keep the draft and cursor above the keyboard.'
	await editor.fill(draft)
	await editor.evaluate((input) => input.setSelectionRange(3, 10))
	const node = await editor.elementHandle()
	await page.evaluate(() => {
		const viewport = window.visualViewport
		Object.defineProperties(viewport, {
			height: { configurable: true, value: 360 },
			offsetTop: { configurable: true, value: 24 },
			pageTop: { configurable: true, value: 24 },
		})
		viewport.dispatchEvent(new Event('resize'))
	})
	await expect.poll(() => panel.evaluate((element) => {
		const box = element.getBoundingClientRect()
		return box.top >= 23 && box.bottom <= 385 && box.width <= 320
	})).toBe(true)
	await panel.getByRole('button', { name: 'Minimize Arona (keep working)', exact: true }).click()
	await expect(panel).not.toBeVisible()
	await open.click()
	await expect(editor).toHaveValue(draft)
	assert.ok(await node.evaluate((input) => input === document.querySelector('.arona-panel textarea')))
	assert.deepEqual(await editor.evaluate((input) => [input.selectionStart, input.selectionEnd]), [3, 10])
	await node.dispose()
	await page.screenshot({ path: join(evidence, 'legacy-dock-keyboard-320.png') })
	assert.deepEqual(issues, [])
	console.log('PASS isolated .81 mobile dock retained the input and cursor with a reduced visual viewport')
} catch (error) {
	await page.screenshot({ path: join(evidence, 'legacy-dock-failure.png') }).catch(() => {})
	throw error
} finally {
	await browser.close()
}
