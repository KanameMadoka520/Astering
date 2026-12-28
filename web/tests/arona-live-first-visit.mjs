import assert from 'node:assert/strict'
import { join } from 'node:path'
import { expect as baseExpect } from '@playwright/test'
import { base, browser, chats, engine, english, evidence, login, sameOrigin, users } from './arona-flow-lab.mjs'

const expect = baseExpect.configure({ timeout: 12_000 })
const width = engine === 'webkit' ? 390 : 320
const context = await browser.newContext({
	baseURL: base, locale: 'en', viewport: { width, height: 844 },
	isMobile: true, hasTouch: true, serviceWorkers: 'block',
})
const page = await context.newPage()
const issues = []
const input = page.getByRole('textbox', { name: 'Message Arona', exact: true })
const tip = page.getByRole('region', { name: 'Web app shortcut', exact: true })
const username = page.locator('input[autocomplete=username]')
const prompt = 'First visit draft.'
let sends = 0
let navigations = 0
page.setDefaultTimeout(13_000)
page.on('pageerror', (error) => issues.push(error.name))
page.on('request', (request) => {
	if (request.isNavigationRequest() && request.frame() === page.mainFrame()) navigations++
	const path = new URL(request.url()).pathname
	if (request.method() === 'POST' && path.startsWith(chats + '/') && path.endsWith('/messages')) sends++
})

try {
	await sameOrigin(context, issues)
	await english(page, users[0].uid)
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
	await page.getByRole('dialog', { name: 'Navigation', exact: true })
		.getByRole('link', { name: 'Arona', exact: true }).click()
	await expect(page).toHaveURL(base + '/ai')
	await expect(input).toBeVisible()
	await expect(tip).toHaveCount(0)
	await input.fill(prompt)
	assert.equal(sends, 0)
	const at = await page.locator('.ar-composer').boundingBox()
	assert.ok(at && at.x >= 0 && at.x + at.width <= width + 1 && at.y + at.height <= 844)
	assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
	await page.screenshot({ path: join(evidence, 'first-visit-chat-draft.png') })
	await expect(page.getByRole('button', { name: 'Send', exact: true })).toBeEnabled()
	await input.press('End')
	await input.press('Enter')
	await expect(input).toHaveValue(prompt + '\n')
	assert.equal(sends, 0)
	await input.press('Control+Enter')
	await expect(page.getByText('The first chat reply is ready.', { exact: true })).toBeVisible()
	const id = new URL(page.url()).searchParams.get('chat')
	assert.ok(id)
	const record = await context.request.get(`${chats}/${id}`, { headers })
	assert.equal(record.status(), 200)
	const { turns } = await record.json()
	assert.equal(turns.length, 1)
	assert.equal(turns[0].prompt, prompt)
	assert.equal(turns[0].status, 'completed')
	await expect(tip).toHaveCount(0)
	assert.equal(sends, 1)
	assert.equal(navigations, initial)
	assert.deepEqual(issues, [])
	console.log('PASS first Home visit shows installation help, mobile chat has an unobstructed composer and keyboard sends exactly once', engine, width)
} catch (error) {
	await page.screenshot({ path: join(evidence, 'first-visit-failure.png') }).catch(() => {})
	throw error
} finally {
	await browser.close()
}
