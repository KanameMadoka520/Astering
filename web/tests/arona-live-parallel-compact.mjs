import assert from 'node:assert/strict'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { expect as baseExpect } from '@playwright/test'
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

const expect = baseExpect.configure({ timeout: 12000 })
const stopCompact = process.env.ARONA_COMPACT_STOP === '1'
const mobile = engine === 'webkit'
const label = (en, zh) => (mobile ? zh : en)
const width = mobile ? 390 : 1440
const context = await browser.newContext({
	baseURL: base,
	locale: label('en', 'zh-CN'),
	viewport: { width, height: 900 },
	hasTouch: mobile,
	isMobile: mobile,
	serviceWorkers: 'block',
})
const page = await context.newPage()
const mode = process.env.ARONA_PRIVATE_MODE
assert.ok(mode?.endsWith('/peer/mode'))
const problems = []
const stages = []
await sameOrigin(context, problems)
if (mobile) {
	await page.addInitScript((uid) => {
		for (const suffix of ['auto', 'zh-CN', 'en'])
			localStorage.setItem(`astering.ui.person.${uid}.lang.${suffix}`, 'zh-CN')
	}, users[0].uid)
} else await english(page, users[0].uid)
page.setDefaultTimeout(12000)
page.on('pageerror', (error) => problems.push(error.name))

async function runCompaction() {
	const headers = await login(context, users[0])
	async function call(path, data) {
		const response = await context.request.fetch(path, { headers, method: data ? 'POST' : 'GET', data })
		assert.ok([200, 201].includes(response.status()), `${path} HTTP ${response.status()}`)
		return response.json()
	}
	const first = await call(chats, { title: 'Source conversation for compaction' })
	const second = await call(chats, { title: 'Independent conversation during compaction' })
	const record = (chat) => call(chats + '/' + chat.id)
	const input = page.locator('.ar-composer textarea')
	const form = page.locator('input[autocomplete=username]')
	const send = page.getByRole('button', { name: label('Send', '发送'), exact: true })
	const submit = async (prompt) => {
		await input.fill(prompt)
		await send.click()
	}
	const choose = async (chat) => {
		const row = page.locator(`.ar-entry a[href*="${chat.id}"]`)
		if (!(await row.isVisible()))
			await page.getByRole('button', { name: label('Conversation history', '对话历史') }).click()
		await row.click()
		await expect(page).toHaveURL(base + '/ai?chat=' + chat.id)
	}
	const summaryStatus = page
		.getByRole('status')
		.filter({ hasText: label('Summarizing context', '正在压缩上下文') })
	const history = [
		['Record the first checkpoint marker.', 'Checkpoint one records the amber trail.'],
		['Record the second checkpoint marker.', 'Checkpoint two records the cobalt river.'],
	]
	const initialDraft = 'Unsent while preparing to summarize'
	const draft = 'Use the compacted checkpoint.'
	const otherDraft = 'Keep this second draft in its own conversation.'
	await writeFile(mode, 'hold-summary')
	await page.goto('/ai?chat=' + first.id, { waitUntil: 'domcontentloaded' })
	await form.or(input).waitFor()
	if (await form.isVisible()) {
		await form.fill(users[0].username)
		await page.locator('#password').fill(users[0].password)
		await page.locator('button[type=submit]').click()
	}
	const sent = []
	let navigations = 0
	const streams = new Set()
	page.on('request', (request) => {
		const url = new URL(request.url())
		if (request.isNavigationRequest() && request.frame() === page.mainFrame()) navigations++
		if (request.method() === 'POST' && url.pathname.endsWith('/messages')) sent.push(url.pathname)
	})
	page.on('response', (response) => {
		const path = new URL(response.url()).pathname
		if (response.status() === 200 && response.headers()['content-type']?.startsWith('text/event-stream')) {
			for (const chat of [first, second]) if (path === `${chats}/${chat.id}/events`) streams.add(chat.id)
		}
	})
	stages.push('start a real compaction with stored history')
	for (const [prompt, reply] of history) {
		await submit(prompt)
		await expect(page.getByText(reply, { exact: true })).toBeVisible()
		await expect.poll(async () => (await record(first)).turns?.at(-1)?.status).toBe('completed')
	}
	const original = (await record(first)).turns
	await input.fill(initialDraft)
	const originalInput = await input.elementHandle()
	await page.getByRole('button', { name: label('Choose profile and model', '选择模板和模型') }).click()
	await page.getByText(label('Compact conversation', '压缩对话上下文'), { exact: true }).click()
	await page.getByRole('button', { name: label('Start summary', '开始压缩'), exact: true }).click()
	await expect(summaryStatus).toBeVisible()
	assert.equal((await record(first)).compacting, true)
	await expect(input).toHaveValue(initialDraft)
	assert.ok(await input.evaluate((node, before) => node === before, originalInput))
	await originalInput.dispose()

	if (stopCompact) {
		const stopPath = `${chats}/${first.id}/stop`
		const stop = page.getByRole('button', { name: label('Stop', '停止压缩'), exact: true })
		const retry = page.getByRole('button', { name: label('Retry summary', '重试压缩'), exact: true })
		async function cancelSummary() {
			const progress = (await record(first)).compact_progress
			assert.ok(progress?.started)
			const [stopped] = await Promise.all([
				page.waitForResponse(
					(response) =>
						response.request().method() === 'POST' && new URL(response.url()).pathname === stopPath,
				),
				stop.click(),
			])
			assert.equal(stopped.status(), 201)
			const target = await stopped.request().headerValue('x-astering-stop-target')
			assert.ok(target)
			assert.deepEqual(JSON.parse(target), { compact: progress.started })
			await expect(summaryStatus).toHaveCount(0)
			await expect(input).toHaveValue(initialDraft)
			await expect(retry).toBeVisible()
			const saved = await record(first)
			assert.equal(saved.compact_error, 'STOPPED')
			assert.equal(saved.compacting, false)
			assert.deepEqual(saved.turns, original)
			assert.ok(!saved.compactions?.length)
			return target
		}
		stages.push('cancel the held summary and retry it')
		const previousTarget = await cancelSummary()
		await retry.click()
		await expect(summaryStatus).toBeVisible()
		const active = await record(first)
		assert.equal(active.compacting, true)
		assert.ok(active.compact_progress?.started)
		assert.notEqual(active.compact_progress.started, JSON.parse(previousTarget).compact)

		stages.push('reject the old stop and cancel the retry with its current target')
		const stale = await context.request.post(stopPath, {
			headers: { ...headers, 'x-astering-stop-target': previousTarget },
		})
		assert.equal(stale.status(), 409)
		const retained = await record(first)
		assert.equal(retained.compacting, true)
		assert.equal(retained.compact_progress?.started, active.compact_progress.started)
		await expect(input).toHaveValue(initialDraft)
		await page.screenshot({ path: join(evidence, 'compaction-retry-with-draft.png'), animations: 'disabled' })
		await cancelSummary()
		assert.deepEqual(
			sent,
			[first, first].map((chat) => `${chats}/${chat.id}/messages`),
		)
		assert.equal(navigations, 0)
		assert.deepEqual(problems, [])
		assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
		console.log(
			`PASS ${width}px cancelled both summaries, rejected the old stop with 409 and kept the original turns and draft`,
		)
		return
	}

	stages.push('submit in B while A remains busy')
	await choose(second)
	await expect(summaryStatus).toHaveCount(0)
	await expect(input).toHaveValue('')
	await submit('Work while the other conversation summarizes.')
	await expect(
		page.getByText('Work here continued while the summary was pending.', { exact: true }),
	).toBeVisible()
	assert.equal((await record(first)).compacting, true)
	assert.equal((await record(second)).turns.at(-1).status, 'running')
	await input.fill(otherDraft)

	stages.push('keep text in the compacting conversation without attempting a new turn')
	await choose(first)
	await expect(summaryStatus).toBeVisible()
	await expect(input).toHaveValue(initialDraft)
	await input.fill(draft)
	const compactInput = await input.elementHandle()
	assert.equal((await record(first)).compacting, true)
	if (await send.isEnabled()) {
		const rejected = page.waitForResponse(
			(response) =>
				response.request().method() === 'POST' &&
				new URL(response.url()).pathname === `${chats}/${first.id}/messages`,
		)
		await input.press(mobile ? 'Control+Enter' : 'Enter')
		assert.fail(`Keyboard attempted a turn during compaction, HTTP ${(await rejected).status()}`)
	}
	await input.press(mobile ? 'Control+Enter' : 'Enter')
	await expect(input).toHaveValue(draft)
	await expect(send).toBeDisabled()
	await expect(summaryStatus).toContainText(
		label('You can keep editing and send after the summary is ready.', '可以继续编辑，压缩完成后即可发送。'),
	)
	await expect(page.getByRole('button', { name: label('Stop', '停止压缩'), exact: true })).toBeEnabled()
	assert.equal(sent.length, 3)
	assert.deepEqual((await record(first)).turns, original)
	assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
	await page.screenshot({ path: join(evidence, 'parallel-compacting-draft.png') })

	stages.push('finish A, use its summary, then restore B draft and completion')
	await writeFile(mode, 'release-summary')
	await expect(summaryStatus).toHaveCount(0)
	await expect(input).toHaveValue(draft)
	assert.ok(await input.evaluate((node, during) => node === during, compactInput))
	await compactInput.dispose()
	await expect(send).toBeEnabled()
	await send.click()
	await expect(
		page.getByText('The compacted checkpoint supplied both markers.', { exact: true }),
	).toBeVisible()
	const summarized = await record(first)
	assert.deepEqual(summarized.turns.slice(0, 2), original)
	assert.equal(summarized.compactions.at(-1).through, 2)
	assert.equal(
		summarized.compactions.at(-1).summary,
		'Compact trail summary includes amber and cobalt checkpoints.',
	)
	assert.equal((await record(second)).turns.at(-1).status, 'running')
	await choose(second)
	await expect(input).toHaveValue(otherDraft)
	await expect(summaryStatus).toHaveCount(0)
	await writeFile(mode, 'finish-parallel-compact')
	await expect(page.getByText('Only this conversation completed its reply.', { exact: true })).toBeVisible()
	await expect(input).toHaveValue(otherDraft)
	assert.equal((await record(second)).turns.length, 1)
	assert.ok(!(await record(second)).compactions?.length)
	assert.deepEqual(
		sent,
		[first, first, second, first].map((chat) => `${chats}/${chat.id}/messages`),
	)
	assert.deepEqual([...streams], [first.id, second.id])
	assert.equal(navigations, 0)
	assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
	assert.deepEqual(problems, [])
	console.log(
		`PASS ${width}px true parallel summary and streaming: input stays in each chat, blocked keyboard sends no request until completion, the real summary is reused only in its own conversation`,
	)
}

try {
	await runCompaction()
} catch (error) {
	console.error(stopCompact ? 'Compact stop stages:' : 'Parallel compact stages:', stages.join(', '))
	const screenshot = stopCompact ? 'compact-stop-failure.png' : 'parallel-compaction-failure.png'
	await page.screenshot({ path: join(evidence, screenshot) }).catch(() => {})
	throw error
} finally {
	await writeFile(mode, 'finish-parallel-compact')
	await context.close()
	await browser.close()
}
