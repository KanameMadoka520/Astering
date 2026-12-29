import assert from 'node:assert/strict'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { expect } from '@playwright/test'
import {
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

const width = engine === 'webkit' ? 390 : 1440
const context = await browser.newContext({
	baseURL: base,
	locale: 'en',
	viewport: { width, height: 900 },
	serviceWorkers: 'block',
	isMobile: width === 390,
	hasTouch: width === 390,
})
const outsider = await browser.newContext({ baseURL: base })
const watch = await context.newPage()
const mode = process.env.ARONA_PRIVATE_MODE
const final = 'Preparing the original survey scope.'
const draft = 'Retain the second conversation draft on this tab.'
const issues = []
watch.on('pageerror', (error) => issues.push(error.name))
assert.ok(mode?.endsWith('/peer/mode'))

async function visibility(page, visible) {
	await page.evaluate((visible) => {
		Object.defineProperty(document, 'visibilityState', {
			configurable: true,
			get: () => (visible ? 'visible' : 'hidden'),
		})
		document.dispatchEvent(new Event('visibilitychange', { bubbles: true }))
	}, visible)
}

try {
	await sameOrigin(context, issues)
	const headers = await login(context, users[0])
	const otherHeaders = await login(outsider, users[1])
	const compose = (page) => page.locator('.ar-composer textarea')
	async function goto(page, id) {
		await english(page, users[0].uid)
		await page.goto(base + '/ai?chat=' + id)
		const form = page.locator('input[autocomplete=username]')
		await form.or(compose(page)).first().waitFor()
		if (await form.isVisible()) {
			await form.fill(users[0].username)
			await page.locator('#password').fill(users[0].password)
			await page.locator('button[type=submit]').click()
		}
		await expect(compose(page)).toBeVisible()
	}
	async function create(title) {
		const response = await context.request.post(chats, { headers, data: { title } })
		assert.equal(response.status(), 201)
		return (await response.json()).id
	}
	const source = await create('A background reply')
	const current = await create('An independent visible conversation')
	const detail = `${chats}/${source}`
	async function record() {
		const response = await context.request.get(detail, { headers })
		assert.equal(response.status(), 200)
		return response.json()
	}
	const receipts = []
	context.on('request', (request) => {
		if (request.method() === 'POST' && request.url() === base + detail + '/read')
			receipts.push(request.postDataJSON().through_reply_id)
	})
	let directoryFetched = 0
	watch.on('response', (response) => {
		if (new URL(response.url()).pathname === chats && response.request().method() === 'GET')
			directoryFetched = Date.now()
	})
	const directory = watch.getByRole('complementary', { name: 'Conversations' })
	const toggle = watch.getByRole('button', { name: 'Conversation history', exact: true })
	const directoryLink = (id) => directory.locator(`a[href*="chat=${id}"]`)

	await writeFile(mode, 'hold-steer')
	await goto(watch, source)
	await compose(watch).fill('Start the steerable survey briefing.')
	await watch.getByRole('button', { name: 'Send', exact: true }).click()
	await expect(watch.getByText(final, { exact: true })).toBeVisible()
	if (!(await directory.isVisible())) await toggle.click()
	await directoryLink(current).click()
	await expect(watch).toHaveURL(new RegExp(`chat=${current}$`))
	await compose(watch).fill(draft)
	await writeFile(mode, 'release-steer')
	await expect.poll(async () => (await record()).unread).toBe(true)
	const reply = (await record()).latest_reply_id
	assert.ok(reply)
	assert.deepEqual(receipts, [])
	const blocked = await outsider.request.post(detail + '/read', {
		headers: otherHeaders,
		data: { through_reply_id: reply },
	})
	assert.ok([403, 404].includes(blocked.status()))

	if (!(await directory.isVisible())) await toggle.click()
	const search = directory.getByRole('textbox', { name: 'Search conversations', exact: true })
	const query = 'background reply'
	const searched = watch.waitForResponse((response) => {
		const url = new URL(response.url())
		return url.pathname === chats && url.searchParams.get('q') === query
	})
	await search.fill(query)
	assert.equal((await searched).status(), 200)
	const row = directoryLink(source)
	const badge = row.locator('.ar-unread')
	await expect(badge).toHaveText('Unread')
	assert.equal((await record()).unread, true)
	const before = directoryFetched
	assert.ok(before > 0)
	await visibility(watch, false)

	const reader = await context.newPage()
	reader.on('pageerror', (error) => issues.push(error.name))
	await reader.bringToFront()
	await goto(reader, source)
	await expect(reader.getByText(final, { exact: true })).toBeVisible()
	await expect.poll(async () => (await record()).unread).toBe(false)
	assert.deepEqual(receipts, [reply])
	await watch.bringToFront()
	assert.ok(Date.now() - before < 8_000, 'returned before the directory cache expired')
	await visibility(watch, true)
	await expect(row).toBeVisible()
	await expect(badge).toHaveCount(0, { timeout: 3000 })
	assert.ok(directoryFetched > before)
	await expect(search).toHaveValue(query)
	assert.deepEqual(receipts, [reply])
	if (width === 390) await directory.getByRole('button', { name: 'Close history', exact: true }).click()
	await expect(compose(watch)).toHaveValue(draft)
	await expect(watch).toHaveURL(new RegExp(`chat=${current}$`))
	await reader.bringToFront()
	await reader.reload()
	await expect(reader.getByText(final, { exact: true })).toBeVisible()
	assert.equal((await record()).unread, false)
	assert.ok(await reader.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
	assert.deepEqual(receipts, [reply])
	assert.deepEqual(issues, [])
	console.log(
		'PASS a real reply stays read after reload without another acknowledgement or page overflow',
		engine,
		width,
	)
} catch (error) {
	await watch.screenshot({ path: join(evidence, 'unread-cross-tab-failure.png') }).catch(() => {})
	throw error
} finally {
	await writeFile(mode, 'release-steer')
	await outsider.close()
	await browser.close()
}
