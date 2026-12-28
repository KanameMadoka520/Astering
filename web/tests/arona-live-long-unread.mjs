import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { expect as baseExpect } from '@playwright/test'
import { base, browser, chats, engine, english, evidence, login, sameOrigin, users } from './arona-flow-lab.mjs'

const expect = baseExpect.configure({ timeout: 12_000 })
const width = engine === 'webkit' ? 320 : 390
const context = await browser.newContext({
	baseURL: base, locale: 'en', viewport: { width, height: 844 },
	isMobile: true, hasTouch: true, serviceWorkers: 'block',
})
const viewer = await context.newPage()
const mode = process.env.ARONA_PRIVATE_MODE
const start = 'The unread survey report has begun.'
const tail = 'This is the end of the unread survey report.'
const draft = 'Keep this unrelated draft while reading the old survey.'
const issues = []
const receipts = []
const events = []
assert.ok(mode?.endsWith('/peer/mode'))
const input = (page) => page.locator('.ar-composer textarea')
const button = (page, name) => page.getByRole('button', { name, exact: true })
const reader = viewer.getByRole('region', { name: 'Conversation transcript', exact: true })
const historic = viewer.getByText('Write fixture survey checkpoint 3.', { exact: true })
viewer.setDefaultTimeout(13_000)
viewer.on('pageerror', (error) => issues.push(error.name))

async function visible(state) {
	await viewer.evaluate((state) => {
		Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => state })
		document.dispatchEvent(new Event('visibilitychange', { bubbles: true }))
	}, state)
}

try {
	await sameOrigin(context, issues)
	await english(viewer, users[0].uid)
	const headers = await login(context, users[0])
	const setup = await context.request.post(chats, { headers, data: { title: 'The surveyed shoreline' } })
	assert.equal(setup.status(), 201)
	const { id } = await setup.json()
	const path = chats + '/' + id
	const url = base + '/ai?chat=' + id
	async function record() {
		const response = await context.request.get(path, { headers })
		assert.equal(response.status(), 200)
		return response.json()
	}
	await writeFile(mode, 'hold-long-unread')
	for (let index = 1; index <= 12; index++) {
		const response = await context.request.post(path + '/messages', { headers, data: {
			message: `Write fixture survey checkpoint ${index}.`, request_id: randomUUID(),
			mode: 'read', connection_id: 'arona-fixture',
		} })
		assert.equal(response.status(), 201)
		await expect.poll(async () => (await record()).turns[index - 1]?.status).toBe('completed')
	}
	const history = await record()
	const old = history.latest_reply_id
	assert.equal(history.turns.length, 12)
	assert.ok(old)
	context.on('request', (request) => {
		if (request.method() === 'POST' && request.url() === base + path + '/read')
			receipts.push(request.postDataJSON().through_reply_id)
	})
	viewer.on('response', (response) => {
		if (new URL(response.url()).pathname === path + '/events') events.push(response.headers()['content-type'])
	})
	await viewer.goto(url, { waitUntil: 'domcontentloaded' })
	const username = viewer.locator('input[autocomplete=username]')
	await username.or(input(viewer)).first().waitFor()
	if (await username.isVisible()) {
		await username.fill(users[0].username)
		await viewer.locator('#password').fill(users[0].password)
		await viewer.locator('button[type=submit]').click()
	}
	await visible('visible')
	await button(viewer, 'Latest turn').click()
	await expect.poll(async () => (await record()).unread).toBe(false)
	assert.deepEqual(receipts, [old])
	await input(viewer).fill(draft)
	const editor = await input(viewer).elementHandle()
	await button(viewer, 'Jump to turn').click()
	const number = viewer.getByRole('spinbutton', { name: 'Turn number', exact: true })
	await expect(number).toBeFocused()
	await number.fill('3')
	await number.press('Enter')
	await expect(historic).toBeInViewport()
	await expect(reader).toBeFocused()
	await expect(viewer.getByRole('article', { name: 'Turn 12', exact: true })).toHaveCount(0)
	const anchor = () => historic.evaluate((node) => {
		const viewport = node.closest('.ar-viewport')
		return node.getBoundingClientRect().top - viewport.getBoundingClientRect().top
	})
	const initialTop = await anchor()

	const sender = await context.newPage()
	try {
		await english(sender, users[0].uid)
		await sender.bringToFront()
		await visible('hidden')
		await sender.goto(url, { waitUntil: 'domcontentloaded' })
		await input(sender).fill('Write the full unread survey conclusion.')
		await button(sender, 'Send').click()
		await expect(sender.getByText(start, { exact: true })).toBeVisible()
	} finally {
		await sender.close()
	}
	await viewer.bringToFront()
	await visible('visible')
	await expect(historic).toBeInViewport()
	assert.equal((await record()).turns[12].status, 'running')
	await writeFile(mode, 'finish-long-unread')
	await expect.poll(async () => (await record()).turns[12]?.status).toBe('completed')
	const updated = await record()
	const latest = updated.latest_reply_id
	assert.ok(latest && latest !== old)
	assert.equal(updated.unread, true)
	assert.ok(updated.turns[12].result.reply.length > 10_000)
	assert.ok(updated.turns[12].result.reply.endsWith(tail))
	assert.deepEqual(updated.turns.slice(0, 12).map(({ id }) => id), history.turns.map(({ id }) => id))
	await expect(historic).toBeInViewport()
	assert.ok(Math.abs((await anchor()) - initialTop) <= 2)
	await expect(viewer.getByText(tail, { exact: true })).toHaveCount(0)
	await expect(input(viewer)).toHaveValue(draft)
	assert.ok(await input(viewer).evaluate((node, before) => node === before, editor))
	assert.deepEqual(receipts, [old])
	await button(viewer, 'Conversation history').click()
	const historyDialog = viewer.getByRole('dialog', { name: 'History', exact: true })
	await expect(historyDialog.locator(`a[href*="chat=${id}"] .ar-unread`)).toHaveText('Unread')
	await viewer.keyboard.press('Escape')
	await expect(historyDialog).toBeHidden()
	assert.equal((await record()).unread, true)
	await viewer.screenshot({ path: join(evidence, 'long-unread-older-turn.png') })

	await button(viewer, 'Latest turn').click()
	await expect(viewer.getByText(tail, { exact: true })).toBeInViewport()
	await expect(reader).toBeFocused()
	await expect.poll(async () => (await record()).unread).toBe(false)
	assert.deepEqual(receipts, [old, latest])
	await expect(input(viewer)).toHaveValue(draft)
	assert.ok(events.some((type) => type?.startsWith('text/event-stream')))
	assert.deepEqual(issues, [])
	assert.equal(await viewer.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true)
	await viewer.screenshot({ path: join(evidence, 'long-unread-latest-tail.png') })
	console.log('PASS twelve prior turns keep the chosen older scroll position and a new reply unread until the long tail is in view', engine, width)
} catch (error) {
	await viewer.screenshot({ path: join(evidence, 'long-unread-failure.png') }).catch(() => {})
	throw error
} finally {
	await writeFile(mode, 'stop')
	await browser.close()
}
