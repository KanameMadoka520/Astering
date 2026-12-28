import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { expect } from '@playwright/test'
import { base, browser, chats, engine, english, evidence, login, sameOrigin, users } from './arona-flow-lab.mjs'

const prompt = 'Start the steerable survey briefing.'
const provisional = 'Preparing the original survey scope.'
const firstCorrection = 'Use the north trail for the survey.'
const secondCorrection = 'Keep the original timing and budget.'
const otherDraft = 'Private draft in the adjacent conversation.'
const finalReply = 'The final survey keeps the timing and budget and uses the north trail.'
const mode = process.env.ARONA_PRIVATE_MODE
assert.ok(mode?.endsWith('/peer/mode'))

const mobile = engine === 'webkit'
const width = mobile ? 390 : 1440
const timezoneId = 'America/Los_Angeles'
const context = await browser.newContext({
	baseURL: base,
	locale: 'en',
	viewport: { width, height: 900 },
	hasTouch: mobile,
	isMobile: mobile,
	timezoneId,
	serviceWorkers: 'block',
})
const outsider = await browser.newContext({ baseURL: base })
const page = await context.newPage()
page.setDefaultTimeout(12000)
const issues = []
page.on('pageerror', (error) => issues.push(['sender', error.name]))
await sameOrigin(context, issues)
await english(page, users[0].uid)
let releaseWrite = () => {}
const held = new Promise((resolve) => (releaseWrite = resolve))

async function openChat(tab, url) {
	await tab.goto(url, { waitUntil: 'domcontentloaded' })
	const form = tab.locator('input[autocomplete=username]')
	const input = tab.locator('.ar-composer textarea')
	await form.or(input).waitFor()
	if (await form.isVisible()) {
		await form.fill(users[0].username)
		await tab.locator('#password').fill(users[0].password)
		await tab.locator('button[type=submit]').click()
	}
	await expect(input).toBeVisible()
}

async function expectTime(time, instant) {
	const ms = Date.parse(instant)
	assert.ok(Number.isFinite(ms))
	const shanghai = new Date(ms + 8 * 3_600_000).toISOString()
	await expect(time).toBeVisible()
	assert.equal(Date.parse(await time.getAttribute('datetime')), ms)
	await expect(time).toHaveText(`${shanghai.slice(0, 10)} ${shanghai.slice(11, 19)} GMT+8`)
}

async function expectReceipts(tab, saved, status) {
	const rows = tab.locator('.ar-steer')
	await expect(rows).toHaveCount(saved.length)
	for (const [index, receipt] of saved.entries()) {
		const row = rows.nth(index)
		await expect(row).toContainText(receipt.message)
		await expect(row.locator('small')).toContainText(status)
		await expectTime(row.locator('time'), receipt.created)
	}
}

try {
	const headers = await login(context, users[0])
	const otherHeaders = await login(outsider, users[1])
	const make = async (title) => {
		const response = await context.request.post(chats, { headers, data: { title } })
		assert.equal(response.status(), 201)
		return response.json()
	}
	const chat = await make('Steerable survey')
	const other = await make('Independent survey')
	const chatUrl = base + '/ai?chat=' + chat.id
	const detail = `${chats}/${chat.id}`
	const steer = detail + '/steer'
	const record = async () => {
		const response = await context.request.get(detail, { headers })
		assert.equal(response.status(), 200)
		return response.json()
	}
	const attempts = []
	await page.route(base + steer, async (route) => {
		attempts.push(route.request().postDataJSON())
		if (attempts.length !== 1) return route.continue()
		await held
		const persisted = await route.fetch({ maxRedirects: 0 })
		assert.equal(persisted.status(), 201)
		assert.equal(persisted.headers()['cache-control'], 'no-store')
		await route.abort('failed').catch(() => {})
	})
	await openChat(page, chatUrl)
	const input = page.locator('.ar-composer textarea')
	await input.fill(prompt)
	await page.getByRole('button', { name: 'Send', exact: true }).click()
	await expect(page.getByText(provisional, { exact: true })).toBeVisible()
	const run = (await record()).turns.at(-1)
	assert.equal(run.status, 'running')
	const finish = (request_id, message) => ({ turn_id: run.id, request_id, message })
	const forbidden = await outsider.request.post(steer, {
		headers: otherHeaders,
		data: finish(randomUUID(), 'A draft from another account.'),
	})
	assert.ok([403, 404].includes(forbidden.status()))
	const send = async (message) => {
		await input.fill(message)
		await page.getByRole('button', { name: 'Steer', exact: true }).click()
	}
	await input.fill(firstCorrection)
	await input.dispatchEvent('keydown', { key: 'Enter', isComposing: true, ctrlKey: mobile })
	await expect(input).toHaveValue(firstCorrection)
	await expect(page.getByRole('region', { name: 'Unconfirmed instructions' })).toHaveCount(0)
	assert.equal(attempts.length, 0)
	await page.getByRole('button', { name: 'Steer', exact: true }).click()
	await expect.poll(() => attempts.length).toBe(1)
	await send(secondCorrection)
	const queue = page.getByRole('region', { name: 'Unconfirmed instructions' })
	await expect(queue.locator('strong')).toHaveText('2')
	assert.equal(attempts.length, 1)
	const show = async (id) => {
		const row = page.locator(`.ar-entry a[href*="${id}"]`)
		if (!(await row.isVisible())) await page.getByRole('button', { name: 'Conversation history' }).click()
		await row.click()
	}
	await show(other.id)
	await expect(queue).toHaveCount(0)
	await input.fill(otherDraft)
	await show(chat.id)
	await expect(queue.locator('strong')).toHaveText('2')
	await page.screenshot({ path: join(evidence, 'steer-live-queue.png') })
	releaseWrite()
	await expect.poll(() => attempts.length).toBe(2)
	await expect(queue).toHaveCount(0)
	assert.deepEqual(
		attempts.map((item) => [item.turn_id, item.message]),
		[
			[run.id, firstCorrection],
			[run.id, secondCorrection],
		],
	)
	const duplicate = await context.request.post(steer, { headers, data: attempts[0] })
	assert.equal(duplicate.status(), 201)
	assert.equal(duplicate.headers()['cache-control'], 'no-store')
	const changed = await context.request.post(steer, {
		headers,
		data: { ...attempts[0], message: 'A different instruction under an existing request ID.' },
	})
	assert.equal(changed.status(), 409)
	const booked = (await record()).turns.at(-1).steering
	assert.deepEqual(
		booked.map((item) => [item.request_id, item.status]),
		attempts.map((item) => [item.request_id, 'pending']),
	)
	assert.ok(booked.every((receipt) => !receipt.applied_at))
	await expectReceipts(page, booked, 'Received, not yet in context')
	const observer = await context.newPage()
	observer.on('pageerror', (error) => issues.push(['observer', error.name]))
	const eventsURL = base + detail + '/events'
	let closedStream = false
	let rechecks = 0
	let streams = 0
	observer.on('request', (request) => {
		if (request.url() === eventsURL) streams++
	})
	observer.on('response', (response) => {
		if (closedStream && response.url() === base + detail && response.request().method() === 'GET' && response.ok())
			rechecks++
	})
	await observer.route(eventsURL, (route) => {
		closedStream = true
		return route.fulfill({ contentType: 'text/event-stream', body: '' })
	}, { times: 1 })
	await openChat(observer, chatUrl)
	await expectReceipts(observer, booked, 'Received, not yet in context')
	const recovering = observer.getByText('Reconnecting. The run continues in the background.', { exact: true })
	await expect(recovering).toBeVisible()
	await expect.poll(() => streams).toBe(2)
	await expect(recovering).toHaveCount(0, { timeout: 3000 })
	assert.equal((await record()).turns.at(-1).status, 'running')
	assert.equal(rechecks, 1)
	await observer.reload({ waitUntil: 'domcontentloaded' })
	await expectReceipts(observer, booked, 'Received, not yet in context')
	assert.equal(await observer.evaluate(() => Intl.DateTimeFormat().resolvedOptions().timeZone), timezoneId)
	assert.deepEqual((await record()).turns.at(-1).steering, booked)
	await observer.screenshot({ path: join(evidence, 'steer-live-pending-reload.png') })
	await writeFile(mode, 'release-steer')
	await expect(page.getByText(finalReply, { exact: true })).toBeVisible()
	await expect.poll(async () => (await record()).turns.at(-1).status).toBe('completed')
	const completed = await record()
	assert.equal(completed.turns.length, 1)
	const turn = completed.turns[0]
	assert.deepEqual(
		turn.steering.map((item) => [item.request_id, item.status]),
		attempts.map((item) => [item.request_id, 'applied']),
	)
	assert.deepEqual(
		turn.steering.map(({ id, message, created }) => [id, message, created]),
		booked.map(({ id, message, created }) => [id, message, created]),
	)
	assert.ok(turn.steering.every((receipt) => Date.parse(receipt.applied_at) >= Date.parse(receipt.created)))
	await observer.reload({ waitUntil: 'domcontentloaded' })
	await expect(observer.getByText(finalReply, { exact: true })).toBeVisible()
	await expectReceipts(observer, turn.steering, 'In context')
	await expectTime(observer.locator('.ar-seq time'), turn.started)
	await expectTime(observer.locator('.ar-metrics time'), turn.finished)
	assert.ok((await observer.evaluate(() => document.documentElement.scrollWidth - innerWidth)) <= 1)
	const late = await context.request.post(steer, {
		headers,
		data: finish(randomUUID(), 'Too late to apply.'),
	})
	assert.equal(late.status(), 409)
	await show(other.id)
	await expect(input).toHaveValue(otherDraft)
	await show(chat.id)
	await expect(page.getByText(finalReply, { exact: true })).toBeVisible()
	await expect(page.locator('.ar-steer')).toHaveCount(2)
	await page.screenshot({ path: join(evidence, 'steer-live-applied.png') })
	assert.deepEqual(issues, [])
	console.log('PASS real Rust steering, stream recovery, pending and applied reloads, fixed GMT+8 and IME guard', engine, width)
} catch (error) {
	await page.screenshot({ path: join(evidence, 'steer-live-failure.png') })
	throw error
} finally {
	releaseWrite()
	await writeFile(mode, 'release-steer')
	await context.close()
	await outsider.close()
	await browser.close()
}
