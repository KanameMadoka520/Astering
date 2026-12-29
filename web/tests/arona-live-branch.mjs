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
const diagnosing = process.env.ARONA_COMPACT_DIAGNOSTICS === '1'
const touch = diagnosing && browser.browserType().name() === 'webkit'
const width = diagnosing ? (touch ? 320 : 1440) : 390

const context = await browser.newContext({
	baseURL: base,
	locale: 'en',
	viewport: { width, height: 900 },
	hasTouch: touch,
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
	const startSummary = async () => {
		await page.getByRole('button', { name: 'Choose profile and model' }).click()
		await page.getByText('Compact conversation', { exact: true }).click()
		await page.getByRole('button', { name: 'Start summary', exact: true }).click()
	}
	const failure = page.locator('[data-compact-failure]')
	const laterDraft = 'Keep a new draft while retrying the summary.'
	if (diagnosing) {
		await writeFile(mode, 'limit-summary')
		await startSummary()
		await expect.poll(async () => (await record()).compact_error).toBe('OUTPUT_LIMIT')
		await expect(failure).toBeVisible()
		await expect(failure).toContainText('Conversation history is preserved.')
		await expect(failure).not.toContainText('Batch 1/1')
		const diagnostics = failure.getByRole('button', { name: 'Compaction diagnostics' })
		const report = page.getByRole('dialog', { name: 'Compaction diagnostics' })
		const details = report.locator('[data-report-summary]')
		await diagnostics.click()
		await expect(details).toContainText('Batch 1/1 · Attempt 2/2')
		await expect(details).toContainText('Input 200 · Output 4,096 · Partial totals')
		await expect(details).toContainText('Stop reason · length')
		await page.keyboard.press('Escape')
		await expect(diagnostics).toBeFocused()
		const failed = await record()
		assert.deepEqual(failed.turns, before.turns)
		assert.equal(failed.latest_reply_id, before.latest_reply_id)
		assert.equal(failed.compactions?.length ?? 0, 0)
		assert.ok(!JSON.stringify(failed).includes('Undelivered synthetic summary fragment.'))
		const progress = failed.compact_progress
		assert.equal(progress.error_code, 'OUTPUT_LIMIT')
		assert.equal(progress.attempt, 2)
		assert.deepEqual(
			progress.steps.map((step) => [step.http_status, step.stop_reason]),
			[
				[200, 'length'],
				[200, 'length'],
			],
		)
		assert.equal(progress.steps[0].usage.input, 0)
		assert.equal(progress.steps[0].usage.output, 4096)
		assert.equal(progress.steps[1].usage.output_reported, false)
		await page.reload()
		await diagnostics.click()
		await expect(details).toContainText('Batch 1/1 · Attempt 2/2')
		const text = await report.getByRole('textbox', { name: 'Diagnostic report' }).inputValue()
		const publicReport = JSON.parse(text)
		assert.equal(publicReport.includes_private_details, false)
		const metadata = publicReport.entry.metadata
		assert.equal(metadata.error_code, 'OUTPUT_LIMIT')
		assert.equal(metadata.steps[0].usage.input, 0)
		assert.equal(metadata.steps[1].usage.output, undefined)
		assert.equal(metadata.steps[1].stop_reason, 'length')
		assert.equal(metadata.steps[1].http_status, 200)
		for (const marker of [
			'https://',
			exchanges[0][0],
			exchanges[0][1],
			'Undelivered synthetic summary fragment.',
		]) {
			assert.ok(!text.includes(marker))
		}
		await page.keyboard.press('Escape')
		await expect(report).toBeHidden()
		assert.ok(await failure.evaluate((node) => node.scrollWidth <= node.clientWidth + 1))
		await page.screenshot({ path: join(evidence, 'branch-summary-failed.png') })
		await input.fill(laterDraft)
		await writeFile(mode, 'no-summary-usage')
		await failure.getByRole('button', { name: 'Retry summary', exact: true }).click()
		await expect.poll(async () => (await record()).compact_progress.usage?.reported).toBe(false)
		await expect(failure).not.toContainText('Not reported')
		await diagnostics.click()
		await expect(details).toContainText('Input Not reported · Output Not reported')
		await expect(details).toContainText('Stop reason · length')
		await page.keyboard.press('Escape')
		await expect(diagnostics).toBeFocused()
		const unreported = await record()
		assert.equal(unreported.compact_progress.usage.reported, false)
		assert.equal(unreported.compact_progress.steps.length, 2)
		assert.ok(unreported.compact_progress.steps.every((step) => !step.usage.reported))
		assert.deepEqual(unreported.turns, before.turns)
		await expect(input).toHaveValue(laterDraft)
	}
	await writeFile(mode, 'hold-summary')
	if (diagnosing) await failure.getByRole('button', { name: 'Retry summary', exact: true }).click()
	else await startSummary()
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
	if (diagnosing) {
		await expect(failure).toHaveCount(0)
		await expect(input).toHaveValue(laterDraft)
		assert.equal(compacted.compact_progress.steps.at(-1).stop_reason, 'stop')
	}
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
	const reader = page.locator('.ar-viewport')
	if (width <= 760) {
		await page.evaluate(() => {
			const viewport = window.visualViewport
			Object.defineProperties(viewport, {
				height: { configurable: true, get: () => 410 },
				offsetTop: { configurable: true, get: () => 27 },
			})
			viewport.dispatchEvent(new Event('resize'))
		})
		await expect.poll(() => reader.evaluate((node) => node.clientHeight)).toBeGreaterThan(170)
		await expect.poll(() => reader.evaluate((node) => node.clientHeight)).toBeLessThan(430)
	}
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
	await page.screenshot({ path: join(evidence, 'branch-long.png') })
	const unchanged = await record()
	assert.deepEqual(
		unchanged.turns.slice(0, 2).map((turn) => turn.id),
		[first.id, second.id],
	)
	assert.equal(unchanged.turns.length, 3)
	assert.equal(unchanged.compactions.at(-1).summary, brief)
	assert.deepEqual(issues, [])
	console.log(
		'PASS real Rust summary reuse, authorized branch isolation, 503 retry, and long response',
		browser.browserType().name(),
		width,
		diagnosing ? 'with failed summary diagnostics' : '',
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
