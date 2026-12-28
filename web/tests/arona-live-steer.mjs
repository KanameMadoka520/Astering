import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { expect } from '@playwright/test'
import { base, browser, chats, english, evidence, login, sameOrigin, users } from './arona-flow-lab.mjs'

const prompt = 'Start the steerable survey briefing.'
const provisional = 'Preparing the original survey scope.'
const firstCorrection = 'Use the north trail for the survey.'
const secondCorrection = 'Keep the original timing and budget.'
const otherDraft = 'Private draft in the adjacent conversation.'
const finalReply = 'The final survey keeps the timing and budget and uses the north trail.'
const mode = process.env.ARONA_PRIVATE_MODE
assert.ok(mode?.endsWith('/peer/mode'))

const context = await browser.newContext({
	baseURL: base,
	locale: 'en',
	viewport: { width: 390, height: 900 },
	serviceWorkers: 'block',
})
const outsider = await browser.newContext({ baseURL: base })
const page = await context.newPage()
page.setDefaultTimeout(12000)
const issues = []
page.on('pageerror', (error) => issues.push(error.name))
await sameOrigin(context, issues)
await english(page, users[0].uid)
let releaseWrite = () => {}
const held = new Promise((resolve) => (releaseWrite = resolve))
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
		await route.abort('failed').catch(() => {})
	})
	await page.goto(base + '/ai?chat=' + chat.id, { waitUntil: 'domcontentloaded' })
	const form = page.locator('input[autocomplete=username]')
	const input = page.locator('.ar-composer textarea')
	await form.or(input).waitFor()
	if (await form.isVisible()) {
		await form.fill(users[0].username)
		await page.locator('#password').fill(users[0].password)
		await page.locator('button[type=submit]').click()
	}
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
	await send(firstCorrection)
	await expect.poll(() => attempts.length).toBe(1)
	await send(secondCorrection)
	const queue = page.getByRole('region', { name: 'Unconfirmed instructions' })
	await expect(queue.locator('strong')).toHaveText('2')
	assert.equal(attempts.length, 1)
	const show = async (id) => {
		await page.getByRole('button', { name: 'Conversation history' }).click()
		await page.locator(`.ar-entry a[href*="${id}"]:visible`).click()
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
	await expect(page.locator('.ar-steer')).toHaveCount(2)
	await writeFile(mode, 'release-steer')
	await expect(page.getByText(finalReply, { exact: true })).toBeVisible()
	await expect.poll(async () => (await record()).turns.at(-1).status).toBe('completed')
	const completed = await record()
	assert.equal(completed.turns.length, 1)
	assert.deepEqual(
		completed.turns[0].steering.map((item) => [item.request_id, item.status]),
		attempts.map((item) => [item.request_id, 'applied']),
	)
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
	console.log('PASS real Rust steering order and idempotent persistence after a missing acknowledgement', 390)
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
