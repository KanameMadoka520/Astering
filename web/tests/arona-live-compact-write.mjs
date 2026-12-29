import assert from 'node:assert/strict'
import { writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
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
const title = 'Single approved checkpoint task'
const revoked = process.env.ARONA_COMPACT_WRITE_REVOKE === '1'
const repeat = process.env.ARONA_COMPACT_WRITE_REPEAT === '1'
const changed = process.env.ARONA_COMPACT_WRITE_CHANGED === '1'
const corrections = [
	'Retain the original deadline.',
	changed
		? 'If someone edits that task, keep their edits and create a separate task with the original details.'
		: 'Report the existing task without creating another.',
]
const auto = repeat || changed
const final = revoked
	? 'The previous task changed, but I cannot verify it with the current permissions.'
	: repeat
		? 'I kept the original and created a second task at your request.'
		: changed
			? 'I kept the edited task and created the requested task.'
			: 'I verified the existing checkpoint task.'
const changedTitle = 'Manually edited after the first checkpoint'
const newCreate = 'Create a second identical task now and keep the original.'
const roundLimit = repeat ? 14 : 9
const operationLimit = repeat ? 12 : 6
const retryHint = 'The model response stopped. Completed changes remain.'
const draft = 'A separate unpublished follow-up.'
const issues = []
const events = []
const writes = []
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
	const owner = revoked ? await browser.newContext({ baseURL: base }) : context
	const ownerHeaders = revoked ? await login(owner, users[1]) : headers
	async function asOwner(path, data) {
		const response = await owner.request.fetch(path, { headers: ownerHeaders, method: data ? 'POST' : 'GET', data })
		assert.ok([200, 201].includes(response.status()), `${path} HTTP ${response.status()}`)
		return response.json()
	}
	const project = await asOwner(api + '/projects', { title: 'The checkpoint fixture project' })
	if (revoked) await asOwner(`${api}/projects/${project.id}/users`, { username: users[0].username, permission: 2 })
	const board = project.views.find(({ view_kind }) => view_kind === 'kanban')
	const viewPath = `${api}/projects/${project.id}/views/${board.id}`
	const lane = (await call(viewPath + '/buckets')).items.find(({ id }) => id === board.default_bucket_id)
	assert.ok(lane?.id)
	const taskIds = async () => (await asOwner(viewPath + `/task-order?bucket_id=${lane.id}`)).items.map(({ id }) => id)
	const conversation = await call(chats, { title: 'Keep confirmed work across a checkpoint' })
	const detail = `${chats}/${conversation.id}`
	const record = () => call(detail)
	const turn = async () => (await record()).turns.at(-1)
	const preferences = api + '/ai/preferences'
	await call(preferences, {
		revision: (await call(preferences)).revision,
		default_profile: 'custom-compact-write',
		profiles: [{ id: 'custom-compact-write', name: 'Approve one checkpoint task', options: {
			connection_id: 'arona-fixture', mode: 'write', approval: auto ? 'auto' : 'review', allow_delete: false,
			max_rounds: roundLimit, max_operations: operationLimit, timeout_seconds: 90, write_project_ids: [project.id],
			tool_modules: { notes: 'off', compass: 'off', project_tasks: 'write' },
		} }],
	})
	page.on('request', (request) => {
		if (request.method() !== 'POST') return
		const path = new URL(request.url()).pathname
		if ([detail + '/review', detail + '/messages', detail + '/steer'].includes(path))
			writes.push([path.split('/').at(-1), request.postDataJSON()])
	})
	page.on('response', (response) => {
		if (new URL(response.url()).pathname === detail + '/events')
			events.push(response.headers()['content-type'])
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
	const send = async (text, action = 'Send') => {
		await input.fill(text)
		await page.getByRole('button', { name: action, exact: true }).click()
	}
	const seed = 'Save the prior checkpoint fixture.'
	await send(seed)
	await expect.poll(async () => (await turn())?.status).toBe('completed')
	assert.equal((await turn()).prompt, seed)
	const prompt = `Create one checkpoint task in project ${project.id} lane ${lane.id}.`
	await writeFile(mode, 'start')
	await send(prompt)
	const review = page.getByRole('dialog', { name: 'Review changes', exact: true })
	async function openReview() {
		await page.getByRole('button', { name: 'Review changes', exact: true }).click()
		await expect(review).toContainText(title)
		const pending = (await turn()).result.pending
		assert.equal(pending.tool, 'create_task')
		return pending
	}
	if (!auto) {
		await openReview()
		assert.deepEqual(await taskIds(), [])
		await review.getByRole('button', { name: 'Approve', exact: true }).click()
		await expect(review).toHaveCount(0)
	}

	const article = page.getByRole('article', { name: 'Turn 2', exact: true })
	await expect(article.locator('[data-checkpoint]')).toBeVisible()
	const running = await turn()
	assert.equal(running.status, 'running')
	assert.equal(running.result.auto_compactions[0]?.status, 'running')
	assert.equal(running.result.operations.length, 1)
	const operation = running.result.operations[0]
	assert.equal(operation.verified, true)
	assert.equal(operation.approved, !auto)
	assert.equal(operation.status, 'succeeded')
	const task = JSON.parse(running.result.actions.find(({ result_ref }) => result_ref === operation.id).result)
	assert.ok(task.id > 0)
	assert.deepEqual(await taskIds(), [task.id])
	for (const correction of corrections) await send(correction, 'Steer')
	await expect.poll(async () => (await turn()).steering?.map(({ message }) => message)).toEqual(corrections)
	await page.screenshot({ path: join(evidence, 'compact-write-pending-corrections.png') })
	await writeFile(join(dirname(mode), 'expected.json'), JSON.stringify({ operation: operation.id, task: task.id, changed }))
	await writeFile(mode, 'release-summary')

	await expect.poll(async () => (await turn()).status).toBe('failed')
	const failed = await turn()
	assert.equal(failed.result.error_code, 'PROVIDER_HTTP_503')
	assert.equal(failed.retryable, true)
	assert.equal(failed.result.auto_compactions[0].status, 'completed')
	await page.reload({ waitUntil: 'domcontentloaded' })
	await expect(page.getByText(retryHint, { exact: true })).toBeVisible()
	await input.fill(draft)
	if (revoked) {
		const access = await owner.request.delete(`${api}/projects/${project.id}/users/${users[0].username}`, { headers: ownerHeaders })
		assert.equal(access.status(), 204)
		const hidden = await context.request.get(`${api}/tasks/${task.id}`, { headers })
		assert.ok([403, 404].includes(hidden.status()))
	}
	if (changed) {
		const revised = await context.request.patch(`${api}/tasks/${task.id}`, { headers, data: { title: changedTitle } })
		assert.equal(revised.status(), 200)
		const current = await revised.json()
		assert.equal(current.id, task.id)
		assert.equal(current.title, changedTitle)
		assert.notEqual(current.updated, task.updated)
	}
	await writeFile(mode, revoked ? 'retry-revoked' : repeat ? 'retry-repeat' : changed ? 'retry-changed' : 'retry')
	await page.getByRole('button', { name: 'Retry', exact: true }).click()
	if (repeat) {
		const choice = page.getByRole('button', { name: newCreate, exact: true })
		let afterReplay
		await expect.poll(async () => {
			afterReplay = await turn()
			return afterReplay.status === 'awaiting_input'
				|| (afterReplay.status === 'failed' && afterReplay.result.error_code !== 'PROVIDER_HTTP_503')
		}).toBe(true)
		assert.equal(afterReplay.status, 'awaiting_input',
			`Replay stopped with ${afterReplay.result.error_code}; ${(await taskIds()).length} tasks and ${afterReplay.result.operations.length} prepared writes`)
		await expect(choice).toBeVisible()
		await expect(review).toHaveCount(0)
		const reconciliation = await turn()
		assert.equal(reconciliation.status, 'awaiting_input')
		assert.equal(reconciliation.result.operations.length, 1)
		const action = reconciliation.result.actions.find(({ result }) => JSON.parse(result)?.error_code === 'OPERATION_ALREADY_VERIFIED')
		assert.ok(action)
		assert.equal(action.tool, 'create_task')
		assert.equal(action.success, false)
		assert.notEqual(action.result_ref, operation.id)
		assert.equal(JSON.parse(action.result).executed, false)
		assert.deepEqual(await taskIds(), [task.id])
		await page.screenshot({ path: join(evidence, 'compact-write-repeat-skipped.png') })
		await choice.click()
		await page.getByRole('button', { name: 'Answer and continue', exact: true }).click()
	}
	await expect(article.getByText(final, { exact: true })).toBeVisible()
	await expect.poll(async () => (await turn()).status).toBe('completed')
	await expect(input).toHaveValue(draft)
	const saved = await record()
	assert.equal(saved.turns.length, 2)
	const completed = saved.turns[1]
	assert.equal(completed.id, failed.id)
	assert.equal(completed.request_id, failed.request_id)
	assert.deepEqual(completed.steering.map(({ message, status }) => [message, status]), corrections.map((value) => [value, 'applied']))
	assert.equal(completed.result.operations.length, auto ? 2 : 1)
	assert.equal(completed.result.operations[0].id, operation.id)
	assert.ok(completed.result.operations.every(({ verified, status, approved }) =>
		verified && status === 'succeeded' && approved === !auto))
	let newTask
	if (auto) {
		const fresh = completed.result.operations[1]
		assert.notEqual(fresh.id, operation.id)
		assert.deepEqual(JSON.parse(fresh.arguments), JSON.parse(operation.arguments))
		newTask = JSON.parse(completed.result.actions.find(({ result_ref }) => result_ref === fresh.id).result)
		assert.ok(newTask?.id && newTask.id !== task.id)
		assert.equal((await asOwner(`${api}/tasks/${newTask.id}`)).title, title)
	}
	assert.equal(completed.result.budget.round_limit, roundLimit)
	assert.equal(completed.result.budget.operation_limit, operationLimit)
	assert.ok(completed.result.budget.rounds <= roundLimit && completed.result.budget.operations <= operationLimit)
	assert.equal(completed.result.auto_compactions.length, revoked ? 1 : 2)
	for (const checkpoint of completed.result.auto_compactions) {
		assert.equal(checkpoint.status, 'completed')
		assert.ok(checkpoint.before_tokens > checkpoint.after_tokens)
	}
	assert.deepEqual(new Set(await taskIds()), new Set(auto ? [task.id, newTask.id] : [task.id]))
	assert.equal((await asOwner(`${api}/tasks/${task.id}`)).title, changed ? changedTitle : title)
	assert.deepEqual(writes.map(([name, body]) => [name, body.message ?? body.decision]), [
		['messages', seed], ['messages', prompt], ...(!auto ? [['review', 'approve']] : []),
		['steer', corrections[0]], ['steer', corrections[1]], ['review', 'retry'], ...(repeat ? [['review', 'answer']] : []),
	])
	assert.ok(events.some((type) => type?.startsWith('text/event-stream')))
	assert.deepEqual(issues, [])
	await page.screenshot({ path: join(evidence, 'compact-write-recovered.png') })
	const sizes = completed.result.auto_compactions.map(({ before_tokens, after_tokens }) => [before_tokens, after_tokens])
	console.log(repeat
		? 'PASS no replay write or review, explicit same-turn follow-up made a second verified task'
		: changed
			? 'PASS edit of original revision preserved and same payload made a distinct verified task without review'
			: 'PASS one verified task, ordered queued corrections, same-turn retry and checkpoint sizes', engine, width, sizes)
	if (revoked) await owner.close()
} catch (error) {
	await page.screenshot({ path: join(evidence, 'compact-write-failure.png') }).catch(() => {})
	throw error
} finally {
	await writeFile(mode, 'stop')
	await browser.close()
}
