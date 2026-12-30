import assert from 'node:assert/strict'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { expect as baseExpect } from '@playwright/test'
import { api, base, browser, chats, engine, english, evidence, login, sameOrigin, users } from './arona-flow-lab.mjs'

const expect = baseExpect.configure({ timeout: 12_000 })
const width = engine === 'webkit' ? 320 : 390
const context = await browser.newContext({
	baseURL: base, locale: 'en', viewport: { width, height: 844 },
	isMobile: true, hasTouch: true, serviceWorkers: 'block',
})
const page = await context.newPage()
const mode = process.env.ARONA_PRIVATE_MODE
const stopRace = process.env.ARONA_WRITE_RETRY_STOP_RACE === '1'
const deliverStop = Promise.withResolvers()
const title = 'Survey card saved before the model returned'
const retryHint = 'The model response stopped. Completed changes remain.'
const recovered = 'Continuing from the approved task.'
const final = 'The existing survey card was verified without a second creation.'
const draft = 'Keep this new draft separate from the task already created.'
const issues = []
const submissions = []
const decisions = []
const streamResponses = []
let stopRequests = 0
assert.ok(mode?.endsWith('/peer/mode'))
page.setDefaultTimeout(13_000)
page.on('pageerror', (error) => issues.push(error.name))

try {
	await sameOrigin(context, issues)
	await english(page, users[0].uid)
	const headers = await login(context, users[0])
	async function call(path, data) {
		const response = await context.request.fetch(path, { headers, method: data ? 'POST' : 'GET', data })
		assert.ok([200, 201].includes(response.status()), `${path} HTTP ${response.status()}`)
		return response.json()
	}
	const project = await call(api + '/projects', { title: 'The retry fixture project' })
	const board = project.views.find(({ view_kind }) => view_kind === 'kanban')
	const viewPath = `${api}/projects/${project.id}/views/${board.id}`
	const lane = (await call(viewPath + '/buckets')).items.find(({ id }) => id === board.default_bucket_id)
	assert.ok(lane?.id)
	const taskIds = async () => (await call(viewPath + `/task-order?bucket_id=${lane.id}`)).items.map(({ id }) => id)
	assert.deepEqual(await taskIds(), [])
	const conversation = await call(chats, { title: 'Recover a completed write' })
	const detail = `${chats}/${conversation.id}`
	const isStop = (url) => url.origin === base && url.pathname === detail + '/stop'
	const record = () => call(detail)
	const turn = async () => (await record()).turns.at(-1)
	const preferences = api + '/ai/preferences'
	await call(preferences, {
		revision: (await call(preferences)).revision,
		default_profile: 'custom-retry-write',
		profiles: [{ id: 'custom-retry-write', name: 'Approve one real task', options: {
			connection_id: 'arona-fixture', mode: 'write', approval: 'review', allow_delete: false,
			max_rounds: 9, max_operations: 6, timeout_seconds: 45, write_project_ids: [project.id],
			tool_modules: { notes: 'off', compass: 'off', project_tasks: 'write' },
		} }],
	})
	function observeCommands(request) {
		if (request.method() !== 'POST') return
		const path = new URL(request.url()).pathname
		if (path === detail + '/messages') submissions.push(request.postDataJSON())
		if (path === detail + '/review') decisions.push(request.postDataJSON())
		if (path === detail + '/stop') stopRequests++
	}
	page.on('request', observeCommands)
	page.on('response', (response) => {
		if (new URL(response.url()).pathname === detail + '/events')
			streamResponses.push(response.headers()['content-type'])
	})
	await page.goto(base + '/ai?chat=' + conversation.id, { waitUntil: 'domcontentloaded' })
	const input = page.locator('.ar-composer textarea')
	const form = page.locator('input[autocomplete=username]')
	await form.or(input).waitFor()
	if (await form.isVisible()) {
		await form.fill(users[0].username)
		await page.locator('#password').fill(users[0].password)
		await page.locator('button[type=submit]').click()
	}
	const requested = `Create one survey card in fixture project ${project.id} lane ${lane.id}.`
	await writeFile(mode, 'hold-write-failure')
	await input.fill(requested)
	await page.getByRole('button', { name: 'Send', exact: true }).click()
	await page.getByRole('button', { name: 'Review changes', exact: true }).click()
	const review = page.getByRole('dialog', { name: 'Review changes', exact: true })
	await expect(review).toContainText('create_task')
	await expect(review).toContainText(title)
	const proposal = (await turn()).result.pending
	assert.equal(proposal.tool, 'create_task')
	assert.deepEqual(await taskIds(), [])
	await review.getByRole('button', { name: 'Approve', exact: true }).click()
	await expect(review).toHaveCount(0)

	const article = page.getByRole('article', { name: 'Turn 1', exact: true })
	const execution = article.locator('.ar-execution')
	const verifiedOperation = execution.getByText('create_task · succeeded', { exact: true })
	const showExecution = async () => {
		if (!(await execution.evaluate((node) => node.open))) await execution.locator(':scope > summary').click()
	}
	const fits = () => page.evaluate(() => {
		const w = document.documentElement.clientWidth
		const bounds = document.querySelector('.ar-composer').getBoundingClientRect()
		return document.documentElement.scrollWidth <= w + 1 && bounds.left >= 0 && bounds.right <= w + 1
	})
	await expect.poll(async () => (await turn()).result.operations?.some((op) => op.id === proposal.id && op.verified))
		.toBe(true)
	const running = await turn()
	assert.equal(running.status, 'running', `post-write status ${running.result.error_code ?? 'unknown'}`)
	const op = running.result.operations.find(({ id }) => id === proposal.id)
	assert.equal(op.status, 'succeeded')
	const action = running.result.actions.find(({ result_ref }) => result_ref === op.id)
	const task = JSON.parse(action.result)
	assert.ok(task.id > 0)
	assert.equal((await call(`${api}/tasks/${task.id}`)).title, title)
	assert.deepEqual(await taskIds(), [task.id])
	await showExecution()
	await expect(verifiedOperation).toBeVisible()
	await expect(execution.locator('[data-scope="inflight"]')).toContainText('Request in progress')
	assert.equal(await fits(), true)
	await page.screenshot({ path: join(evidence, 'write-retry-approved-while-working.png') })
	let delayedTarget
	if (stopRace) {
		await input.fill(draft)
		await page.route(isStop, async (route) => {
			// Hold the browser's real request with its original target across the retry.
			await deliverStop.promise
			await route.continue()
		})
		const [held] = await Promise.all([
			page.waitForRequest((request) => request.method() === 'POST' && isStop(new URL(request.url()))),
			page.getByRole('button', { name: 'Stop', exact: true }).click(),
		])
		assert.ok(await held.headerValue('x-astering-stop-target'), 'The original stop must carry a target')
		delayedTarget = JSON.parse(await held.headerValue('x-astering-stop-target'))
	}
	await writeFile(mode, 'fail-after-write')
	await expect.poll(async () => (await turn()).status).toBe('failed')
	const failed = await turn()
	assert.equal(failed.retryable, true)
	assert.equal(failed.result.error_code, 'PROVIDER_HTTP_503')
	await expect(page.getByText(retryHint, { exact: true })).toBeVisible()
	let retryPage = page
	if (stopRace) {
		retryPage = await context.newPage()
		retryPage.setDefaultTimeout(13_000)
		retryPage.on('pageerror', (error) => issues.push(error.name))
		retryPage.on('request', observeCommands)
		await english(retryPage, users[0].uid)
		await retryPage.goto(base + '/ai?chat=' + conversation.id, { waitUntil: 'domcontentloaded' })
	} else {
		await page.reload({ waitUntil: 'domcontentloaded' })
	}
	await expect(retryPage.getByText(retryHint, { exact: true })).toBeVisible()
	const retry = retryPage.getByRole('button', { name: 'Retry', exact: true })
	await expect(retry).toBeEnabled()
	await showExecution()
	await expect(verifiedOperation).toBeVisible()
	assert.deepEqual(await taskIds(), [task.id])
	assert.equal(await fits(), true)
	await page.screenshot({
		path: join(evidence, stopRace ? 'write-retry-stop-held.png' : 'write-retry-failure-after-reload.png'),
	})

	await writeFile(mode, 'resume-after-write')
	await retry.click()
	await expect(retryPage.getByText(recovered, { exact: true })).toBeVisible()
	if (stopRace) {
		const retried = await turn()
		assert.equal(retried.id, running.id)
		assert.equal(retried.status, 'running')
		const stopResponse = page.waitForResponse(
			(response) => response.request().method() === 'POST' && isStop(new URL(response.url())),
		)
		deliverStop.resolve()
		const stale = await stopResponse
		if (stale.status() === 201) {
			await expect.poll(async () => (await turn()).status).toBe('stopped')
			assert.equal((await turn()).id, running.id)
			console.log('REPRODUCED: delayed stop returned 201 and stopped the retry of the same turn', engine)
		}
		assert.equal(stale.status(), 409, 'A stale stop must never act on the retry of the same turn')
		assert.ok(running.execution_id && retried.execution_id)
		assert.deepEqual(delayedTarget, { running: { id: running.id, execution: running.execution_id } })
		assert.notEqual(retried.execution_id, running.execution_id)
		assert.ok(!('execution_id' in failed))
		await expect(
			page.getByText('The conversation moved on. Nothing was stopped. Check the latest reply.', { exact: true }),
		).toBeVisible()
		await expect(input).toHaveValue(draft)
		assert.equal((await turn()).status, 'running')
	}
	await expect(page.getByRole('button', { name: 'Stop', exact: true })).toBeVisible()
	await expect(page.getByRole('button', { name: 'Retry', exact: true })).toHaveCount(0)
	await expect(execution.locator('[data-scope="inflight"]')).toBeVisible()
	await expect(verifiedOperation).toBeVisible()
	if (!stopRace) await input.fill(draft)
	assert.equal(await fits(), true)
	await page.screenshot({ path: join(evidence, 'write-retry-running-with-draft.png') })
	await writeFile(mode, 'finish-after-write')
	await expect(article.getByText(final, { exact: true })).toBeVisible()
	await expect.poll(async () => (await turn()).status).toBe('completed')
	await expect(input).toHaveValue(draft)
	await expect(verifiedOperation).toHaveCount(1)
	const saved = await record()
	assert.equal(saved.turns.length, 1)
	assert.ok(!('execution_id' in saved.turns[0]))
	assert.equal(saved.turns[0].id, failed.id)
	assert.equal(saved.turns[0].request_id, failed.request_id)
	assert.equal(saved.turns[0].prompt, requested)
	assert.deepEqual(saved.turns[0].result.operations.filter(({ verified }) => verified).map(({ id }) => id), [op.id])
	assert.deepEqual(await taskIds(), [task.id])
	assert.deepEqual(submissions.map(({ message }) => message), [requested])
	assert.deepEqual(decisions.map(({ turn_id, decision, operation_id }) => [turn_id, decision, operation_id]), [
		[failed.id, 'approve', op.id], [failed.id, 'retry', undefined],
	])
	assert.equal(stopRequests, stopRace ? 1 : 0)
	assert.ok(streamResponses.some((type) => type?.startsWith('text/event-stream')))
	assert.deepEqual(issues, [])
	assert.equal(await fits(), true)
	if (stopRace)
		console.log('PASS delayed stop returned 409 and the same turn completed its retry with one task and the original draft', engine, width)
	else
		console.log('PASS approved card before real 503; reload and Retry keep one task, one turn and a separate draft at touch width', engine, width)
} catch (error) {
	await page.screenshot({ path: join(evidence, 'write-retry-failure.png') }).catch(() => {})
	throw error
} finally {
	deliverStop.resolve()
	await writeFile(mode, 'stop')
	await browser.close()
}
