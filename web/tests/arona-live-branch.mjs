import assert from 'node:assert/strict'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { expect } from '@playwright/test'
import { base, browser, chats, english, evidence, login, sameOrigin, users } from './arona-flow-lab.mjs'

const exchanges = [
	['Record the first checkpoint marker.', 'Checkpoint one records the amber trail.'],
	['Record the second checkpoint marker.', 'Checkpoint two records the cobalt river.'],
	['Use the compacted checkpoint.', 'The compacted checkpoint supplied both markers.'],
]
const brief = 'Compact trail summary includes amber and cobalt checkpoints.'
const failedRequest = 'Recover this branch and return a long answer.'
const start = 'Streaming the recovered branch answer.'
const tail = 'End of the long branch answer.'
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
try {
	const headers = await login(context, users[0])
	const otherHeaders = await login(outsider, users[1])
	const made = await context.request.post(chats, { headers, data: { title: 'Source checkpoint' } })
	assert.equal(made.status(), 201)
	const source = (await made.json()).id
	const sourcePath = `${chats}/${source}`
	const record = async (id = source) => {
		const response = await context.request.get(`${chats}/${id}`, { headers })
		assert.equal(response.status(), 200)
		return response.json()
	}
	await page.goto(base + '/ai?chat=' + source, { waitUntil: 'domcontentloaded' })
	const form = page.locator('input[autocomplete=username]')
	const input = page.locator('.ar-composer textarea')
	const reload = page.getByRole('button', { name: 'Reload this page' })
	await form.or(input).or(reload).waitFor()
	if (await reload.isVisible()) {
		await reload.click()
		await form.or(input).waitFor()
	}
	if (await form.isVisible()) {
		await form.fill(users[0].username)
		await page.locator('#password').fill(users[0].password)
		await page.locator('button[type=submit]').click()
	}
	const send = async (prompt) => {
		await input.fill(prompt)
		await page.getByRole('button', { name: 'Send', exact: true }).click()
	}
	for (const [prompt, answer] of exchanges.slice(0, 2)) {
		await send(prompt)
		await expect(page.getByText(answer, { exact: true })).toBeVisible()
		await expect.poll(async () => (await record()).turns.at(-1)?.status).toBe('completed')
	}
	const before = await record()
	const [first, second] = before.turns
	const firstTurn = page.getByRole('article', { name: 'Turn 1', exact: true })
	const fork = firstTurn.getByRole('button', { name: 'Branch from here' })
	await writeFile(mode, 'hold-summary')
	await page.getByRole('button', { name: 'Choose profile and model' }).click()
	await page.getByText('Compact conversation', { exact: true }).click()
	await page.getByRole('button', { name: 'Start summary', exact: true }).click()
	await expect(page.getByText(/Summarizing context/)).toBeVisible()
	await expect(fork).toBeDisabled()
	assert.equal((await record()).compacting, true)
	const activeFork = await context.request.post(sourcePath + '/fork', {
		headers,
		data: { turn_id: first.id },
	})
	assert.equal(activeFork.status(), 409)
	await page.screenshot({ path: join(evidence, 'branch-summary-running.png') })
	await writeFile(mode, 'release-summary')
	await expect.poll(async () => (await record()).compactions?.at(-1)?.summary).toBe(brief)
	const compacted = await record()
	assert.equal(compacted.compactions.at(-1).through, 2)
	assert.deepEqual(compacted.turns, before.turns)
	assert.equal(compacted.latest_reply_id, before.latest_reply_id)
	await send(exchanges[2][0])
	await expect(page.getByText(exchanges[2][1], { exact: true })).toBeVisible()
	await expect.poll(async () => (await record()).turns.at(-1)?.status).toBe('completed')
	const access = await outsider.request.post(sourcePath + '/fork', {
		headers: otherHeaders,
		data: { turn_id: first.id },
	})
	assert.ok([403, 404].includes(access.status()))
	const [created] = await Promise.all([
		page.waitForResponse((response) => response.url() === base + sourcePath + '/fork'),
		fork.click(),
	])
	assert.equal(created.status(), 201)
	const branch = (await created.json()).id
	assert.notEqual(branch, source)
	await expect(page).toHaveURL(base + '/ai?chat=' + branch)
	const forked = await record(branch)
	assert.equal(forked.parent_id, source)
	assert.equal(forked.parent_turn_id, first.id)
	assert.deepEqual(
		forked.turns.map((turn) => turn.id),
		[first.id],
	)
	assert.equal(forked.compactions?.length ?? 0, 0)
	await expect(page.getByText(exchanges[0][1], { exact: true })).toBeVisible()
	await expect(page.getByText(exchanges[1][1], { exact: true })).toHaveCount(0)
	await writeFile(mode, 'fail-long')
	await send(failedRequest)
	await expect.poll(async () => (await record(branch)).turns.at(-1)?.status).toBe('failed')
	const failed = (await record(branch)).turns.at(-1)
	assert.equal(failed.result.error_code, 'PROVIDER_HTTP_503')
	assert.equal(failed.retryable, true)
	await expect(page.getByText('The model response stopped. Completed changes remain.')).toBeVisible()
	await page.screenshot({ path: join(evidence, 'branch-failure.png') })
	const draft = 'Keep this unsent draft while the repaired response grows.'
	await writeFile(mode, 'release-long')
	await page.getByRole('button', { name: 'Retry', exact: true }).click()
	const live = page.getByText(start, { exact: true })
	await expect(live).toBeVisible()
	await input.fill(draft)
	const original = await input.elementHandle()
	await page.evaluate(() => {
		const viewport = window.visualViewport
		Object.defineProperties(viewport, {
			height: { configurable: true, get: () => 410 },
			offsetTop: { configurable: true, get: () => 27 },
		})
		viewport.dispatchEvent(new Event('resize'))
	})
	const reader = page.locator('.ar-viewport')
	await expect.poll(() => reader.evaluate((node) => node.clientHeight)).toBeGreaterThan(170)
	await expect.poll(() => reader.evaluate((node) => node.clientHeight)).toBeLessThan(430)
	await writeFile(mode, 'finish-long')
	await expect.poll(async () => (await record(branch)).turns.at(-1)?.status).toBe('completed')
	const result = await record(branch)
	const recovered = result.turns.at(-1)
	assert.deepEqual(
		result.turns.map((turn) => turn.id),
		[first.id, failed.id],
	)
	assert.equal(recovered.request_id, failed.request_id)
	assert.equal(recovered.prompt, failedRequest)
	assert.ok(recovered.result.reply.length >= 18000)
	assert.ok(recovered.result.reply.endsWith(tail))
	await expect(input).toHaveValue(draft)
	assert.ok(await input.evaluate((node, previous) => node === previous, original))
	await original.dispose()
	await reader.evaluate((node) => (node.scrollTop = node.scrollHeight))
	await expect(page.getByText(tail, { exact: true })).toBeInViewport()
	const fits = await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)
	assert.equal(fits, true)
	await page.screenshot({ path: join(evidence, 'branch-long-mobile.png') })
	const unchanged = await record()
	assert.deepEqual(
		unchanged.turns.slice(0, 2).map((turn) => turn.id),
		[first.id, second.id],
	)
	assert.equal(unchanged.turns.length, 3)
	assert.equal(unchanged.compactions.at(-1).summary, brief)
	assert.deepEqual(issues, [])
	console.log(
		'PASS real Rust summary reuse, authorized branch isolation, 503 retry, and long mobile response',
		390,
	)
} catch (error) {
	await page.screenshot({ path: join(evidence, 'branch-test-failure.png') })
	throw error
} finally {
	await writeFile(mode, 'finish-long')
	await context.close()
	await outsider.close()
	await browser.close()
}
