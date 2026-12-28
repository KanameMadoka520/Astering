import assert from 'node:assert/strict'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { expect as baseExpect } from '@playwright/test'
import { base, browser, chats, engine, english, evidence, login, sameOrigin, users } from './arona-flow-lab.mjs'

const expect = baseExpect.configure({ timeout: 10000 })
const context = await browser.newContext({
	baseURL: base, locale: 'en', viewport: { width: 390, height: 844 },
	isMobile: true, hasTouch: true, serviceWorkers: 'block',
})
const page = await context.newPage()
page.setDefaultTimeout(10000)
const mode = process.env.ARONA_PRIVATE_MODE
assert.ok(mode?.endsWith('/peer/mode'))
const phases = []
const issues = []
page.on('pageerror', (error) => issues.push(error.name))
const held = Promise.withResolvers()
const captured = Promise.withResolvers()
const button = (name) => page.getByRole('button', { name, exact: true })
const field = page.locator('.ar-composer textarea')
const directory = page.getByRole('dialog', { name: 'History', exact: true })
const row = (id) => directory.locator(`a[href*="chat=${id}"]`)
const launch = button('Open Arona panel')
const drafts = { main: 'Main conversation unsent edits.', separate: 'Separate conversation unsent edits.' }

async function visibility(visible) {
	await page.evaluate((visible) => {
		Object.defineProperty(document, 'visibilityState', {
			configurable: true,
			get: () => (visible ? 'visible' : 'hidden'),
		})
		document.dispatchEvent(new Event('visibilitychange', { bubbles: true }))
	}, visible)
}

async function send(text, visible) {
	await field.fill(text)
	await button('Send').tap()
	await expect(page.getByText(visible, { exact: true })).toBeVisible({ timeout: 30000 })
}

try {
	await writeFile(mode, 'hold-unread-race')
	await english(page, users[0].uid)
	await sameOrigin(context, issues)
	const headers = await login(context, users[0])
	async function create(title) {
		const response = await context.request.post(chats, { headers, data: { title } })
		assert.equal(response.status(), 201)
		return (await response.json()).id
	}
	async function read(id) {
		const response = await context.request.get(chats + '/' + id, { headers })
		assert.equal(response.status(), 200)
		return response.json()
	}
	const main = await create('Main unread race conversation')
	const separate = await create('Separate unread race conversation')
	const mainRead = chats + '/' + main + '/read'
	const receipts = []
	page.on('request', (request) => {
		const path = new URL(request.url()).pathname
		if (request.method() === 'POST' && path.endsWith('/read'))
			receipts.push([path.split('/').at(-2), request.postDataJSON().through_reply_id])
	})
	await page.route((url) => url.pathname === mainRead, async (route) => {
		const response = await route.fetch()
		assert.equal(response.status(), 200)
		captured.resolve(await response.json())
		await held.promise
		await route.fulfill({ response })
	}, { times: 1 })

	phases.push('read the first reply with a delayed genuine acknowledgement')
	await page.goto(base + '/ai?chat=' + main)
	const loginForm = page.locator('input[autocomplete=username]')
	await loginForm.or(field).first().waitFor()
	if (await loginForm.isVisible()) {
		await loginForm.fill(users[0].username)
		await page.locator('#password').fill(users[0].password)
		await page.locator('button[type=submit]').click()
	}
	await send('Finish the first reply in the main conversation.', 'The first main reply.')
	const first = await Promise.race([
		captured.promise,
		new Promise((_, reject) => setTimeout(() => reject(new Error('First read receipt was never sent')), 12000).unref()),
	])
	assert.equal(first.unread, false)
	assert.ok(first.latest_reply_id)
	assert.deepEqual(receipts, [[main, first.latest_reply_id]])

	phases.push('leave both conversations running and protect their own drafts')
	await send('Finish the second reply in the main conversation.', 'Preparing the second main reply.')
	await field.fill(drafts.main)
	await button('Conversation history').tap()
	await row(separate).tap()
	await expect(page).toHaveURL(base + '/ai?chat=' + separate)
	await send('Finish the reply in the separate conversation.', 'Preparing the separate reply.')
	await field.fill(drafts.separate)
	await visibility(false)
	await writeFile(mode, 'release-unread-race')
	await expect.poll(async () => [await read(main), await read(separate)].every((item) => item.unread)).toBe(true)
	const newer = (await read(main)).latest_reply_id
	const independent = (await read(separate)).latest_reply_id
	assert.ok(newer && independent && new Set([first.latest_reply_id, newer, independent]).size === 3)
	assert.deepEqual(receipts, [[main, first.latest_reply_id]])

	phases.push('both history rows are unread before delivering the older reply receipt')
	await button('Conversation history').tap()
	await expect(row(main).locator('.ar-unread')).toHaveText('Unread')
	await expect(row(separate).locator('.ar-unread')).toHaveText('Unread')
	await row(main).tap()
	await expect(field).toHaveValue(drafts.main)
	await button('Conversation history').tap()
	await directory.getByRole('button', { name: 'Open Astering menu', exact: true }).tap()
	await page.getByRole('dialog', { name: 'Navigation', exact: true }).getByRole('link', { name: 'Drive', exact: true }).tap()
	await expect(page).toHaveURL(base + '/drive')
	const badge = launch.getByRole('status')
	await expect(badge).toHaveText('New reply')
	const delivered = page.waitForEvent('requestfinished', (request) => new URL(request.url()).pathname === mainRead)
	held.resolve()
	await delivered
	phases.push('the delayed genuine receipt arrived and both newer replies stayed unread on the server')
	assert.equal((await read(main)).unread, true)
	assert.equal((await read(separate)).unread, true)
	await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))))
	await expect(badge).toHaveText('New reply')
	await page.screenshot({ path: join(evidence, 'unread-race-preserved.png') })

	phases.push('read each latest reply independently')
	await visibility(true)
	await launch.tap()
	await expect(page.getByText('The second main reply is complete.', { exact: true })).toBeVisible()
	await expect.poll(async () => (await read(main)).unread).toBe(false)
	assert.equal((await read(separate)).unread, true)
	await expect(field).toHaveValue(drafts.main)
	await button('Minimize').tap()
	await expect(launch.getByRole('status')).toHaveCount(0)
	await launch.tap()
	await button('Conversation history').tap()
	await row(separate).tap()
	await expect(page.getByText('The separate reply is complete.', { exact: true })).toBeVisible()
	await expect.poll(async () => (await read(separate)).unread).toBe(false)
	await expect(field).toHaveValue(drafts.separate)
	assert.deepEqual(receipts, [[main, first.latest_reply_id], [main, newer], [separate, independent]])
	assert.deepEqual(issues, [])
	console.log('PASS the older receipt leaves both newer replies unread until each is visible, with independent drafts', engine)
} catch (error) {
	console.log('Unread race phases:', phases)
	await page.screenshot({ path: join(evidence, 'unread-race-failure.png') }).catch(() => {})
	throw error
} finally {
	held.resolve()
	await writeFile(mode, 'release-unread-race')
	await context.close()
	await browser.close()
}
