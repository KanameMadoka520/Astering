import assert from 'node:assert/strict'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { expect as baseExpect } from '@playwright/test'
import {
	api,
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
const mobile = engine === 'webkit'
const budgetRun = process.env.ARONA_COLUMN_BUDGET === '1'
const context = await browser.newContext({
	baseURL: base,
	locale: 'en',
	viewport: { width: mobile ? 320 : 1440, height: 900 },
	isMobile: mobile,
	hasTouch: mobile,
	serviceWorkers: 'block',
})
const other = await browser.newContext({ baseURL: base })
const page = await context.newPage()
page.setDefaultTimeout(12000)
const issues = []
const phases = []
page.on('pageerror', (error) => issues.push(error.name))
const mode = process.env.ARONA_PRIVATE_MODE
assert.ok(mode?.endsWith('/peer/mode'))
const button = (parent, name) => parent.getByRole('button', { name, exact: true })
const dock = page.getByRole('dialog', { name: 'Arona panel', exact: true })
const review = page.getByRole('dialog', { name: 'Review changes', exact: true })
const lane = (id) => page.locator(`[data-lane="${id}"]`)

try {
	await writeFile(mode, 'hold-column-delete')
	await english(page, users[0].uid)
	await sameOrigin(context, issues)
	const headers = await login(context, users[0])
	const outside = await login(other, users[1])
	async function call(path, body) {
		const response = await context.request.fetch(path, { headers, method: body ? 'POST' : 'GET', data: body })
		assert.ok([200, 201].includes(response.status()), `${path} HTTP ${response.status()}`)
		return response.json()
	}
	const project = await call(api + '/projects', { title: 'Reviewed column removal fixture' })
	const projectPath = `${api}/projects/${project.id}`
	const board = project.views.find((item) => item.view_kind === 'kanban')
	const boardPath = `${projectPath}/views/${board.id}`
	const buckets = async () => (await call(`${boardPath}/buckets`)).items
	const original = await buckets()
	const destination = original.find((row) => row.id === board.default_bucket_id) ?? original[0]
	const archive = await call(`${boardPath}/buckets`, { title: 'Archive to remove' })
	const entries = []
	async function create(title, bucket = archive.id) {
		return call(`${projectPath}/tasks`, { title, bucket_id: bucket })
	}
	entries.push(await create('First task to retain'), await create('Second task to retain'))
	const unaffected = await create('Existing destination task', destination.id)
	const chat = await call(chats, { title: 'Reviewed column removal' })
	const detail = `${chats}/${chat.id}`
	const prefs = api + '/ai/preferences'
	await call(prefs, {
		revision: (await call(prefs)).revision,
		default_profile: 'custom-removal-review',
		profiles: [
			{
				id: 'custom-removal-review',
				name: 'Review removal',
				options: {
					connection_id: 'arona-fixture',
					mode: 'write',
					approval: 'review',
					allow_delete: true,
					max_rounds: budgetRun ? 2 : 9,
					max_operations: 8,
					stop_at_segment_limit: budgetRun,
					timeout_seconds: 45,
					write_project_ids: [project.id],
					tool_modules: { notes: 'off', compass: 'off', project_tasks: 'write' },
				},
			},
		],
	})
	const url = `${base}/projects/${project.id}/${board.id}?bucket=${archive.id}`
	await page.goto(url, { waitUntil: 'domcontentloaded' })
	const form = page.locator('input[autocomplete=username]')
	await form.or(lane(archive.id)).first().waitFor()
	if (await form.isVisible()) {
		await form.fill(users[0].username)
		await page.locator('#password').fill(users[0].password)
		await page.locator('button[type=submit]').click()
	}
	await expect(lane(archive.id)).toBeAttached()
	const initialDestination = await lane(destination.id).elementHandle()
	let navigations = 0
	let streams = 0
	const decisions = []
	page.on('request', (request) => {
		if (request.isNavigationRequest() && request.frame() === page.mainFrame()) navigations++
		if (new URL(request.url()).pathname === detail + '/review' && request.method() === 'POST')
			decisions.push(request.postDataJSON())
	})
	page.on('response', (response) => {
		if (
			new URL(response.url()).pathname === detail + '/events' &&
			response.status() === 200 &&
			response.headers()['content-type']?.startsWith('text/event-stream')
		)
			streams++
	})
	const turn = async () => (await call(detail)).turns?.at(-1)
	const pending = async () => (await turn())?.result?.pending
	const raw = review.getByText('Review raw changes or edit arguments', { exact: true })
	const input = dock.locator('.ar-composer textarea')
	await button(page, 'Open Arona panel').click()
	await button(dock, 'Conversation history').click()
	await dock.locator(`.ar-entry a[href*="chat=${chat.id}"]`).click()

	async function preview(count) {
		await button(dock, 'Review changes').click()
		await expect(review).toBeVisible()
		await expect(
			review.getByText(
				`Remove column ${archive.title} · ${count} tasks will be kept and moved to ${destination.title}.`,
			),
		).toBeVisible()
		await expect(review.getByRole('columnheader', { name: 'Field', exact: true })).toHaveCount(0)
		const proposal = await pending()
		const argument = { project_id: project.id, view_id: board.id, bucket_id: archive.id }
		assert.deepEqual(JSON.parse(proposal.arguments), argument)
		const impact = JSON.parse(proposal.after)
		assert.equal(impact.moved_task_count, count)
		assert.equal(impact.destination_bucket_id, destination.id)
		assert.equal(impact.tasks_preserved, true)
		return proposal.id
	}
	async function request(scenario) {
		await input.fill(
			`${scenario} removing column ${archive.id} from project ${project.id} view ${board.id} with destination ${destination.id}.`,
		)
		await button(dock, 'Send').click()
		return preview(2)
	}
	const verifyCurrent = async () => {
		assert.ok((await buckets()).some((item) => item.id === archive.id))
		for (const task of entries) {
			const found = await call(`${api}/tasks/${task.id}?expand=buckets`)
			assert.equal(found.buckets.find((item) => item.project_view_id === board.id)?.id, archive.id)
		}
	}

	let decline
	if (!budgetRun) {
		phases.push('review actual movement impact and decline without any column or task change')
		decline = await request('Preview')
		await raw.click()
		await expect(review.locator('textarea')).toHaveValue(new RegExp(`"bucket_id":${archive.id}`))
		await raw.click()
		await verifyCurrent()
		await button(review, 'Reject').click()
		await expect(dock.getByText('The column removal was declined.', { exact: true })).toBeVisible()
		await verifyCurrent()
	}

	phases.push('approve an old preview after another authenticated request adds a third task')
	const stale = await request('Approve')
	const turnBefore = await turn()
	const denied = await other.request.post(detail + '/review', {
		headers: outside,
		data: { turn_id: turnBefore.id, operation_id: stale, decision: 'approve' },
	})
	assert.ok([403, 404].includes(denied.status()))
	entries.push(await create('Task added after the original preview'))
	await verifyCurrent()
	await button(review, 'Approve').click()
	await expect
		.poll(async () => {
			const state = await turn()
			return (
				state?.status === 'awaiting_approval' &&
				!!state.result.pending?.id &&
				state.result.pending.id !== stale
			)
		})
		.toBe(true)
	const fresh = await preview(3)
	await verifyCurrent()
	await page.screenshot({ path: join(evidence, 'column-delete-refreshed-preview.png') })

	phases.push('approve the refreshed preview and check real board updates before the final reply')
	await button(review, 'Approve').click()
	await expect(lane(archive.id)).toHaveCount(0)
	await expect
		.poll(async () =>
			(await turn()).result.operations.some(
				(item) => item.id === fresh && item.status === 'succeeded' && item.verified === true,
			),
		)
		.toBe(true)
	await expect.poll(async () => (await turn())?.status).toBe(budgetRun ? 'paused' : 'running')
	for (const task of [...entries, unaffected]) {
		const found = await call(`${api}/tasks/${task.id}?expand=buckets`)
		assert.equal(found.id, task.id)
		assert.equal(found.title, task.title)
		assert.equal(found.done, false)
		assert.equal(found.buckets.find((item) => item.project_view_id === board.id)?.id, destination.id)
		await expect(lane(destination.id).locator(`[data-card="${task.id}"]`)).toHaveCount(1)
	}
	assert.ok(await initialDestination.evaluate((node) => node.isConnected))
	assert.equal(navigations, 0)
	assert.ok(streams >= (budgetRun ? 2 : 3))
	assert.deepEqual(
		decisions.map(({ decision, operation_id }) => [decision, operation_id]),
		[...(decline ? [['reject', decline]] : []), ['approve', stale], ['approve', fresh]],
	)
	if (budgetRun) {
		phases.push('show real usage at the pause and explicitly continue the same operation once')
		const paused = await turn()
		const used = paused.result.budget
		assert.equal(paused.result.pause, 'budget')
		assert.equal(paused.result.segment_count, 1)
		assert.equal(used.rounds, 2)
		assert.equal(used.round_limit, 2)
		assert.equal(used.operation_limit, 8)
		assert.ok(used.operations > 0 && used.operations < used.operation_limit)
		const limit = dock.locator('[data-paused-budget]')
		await expect(limit).toContainText('Model requests 2/2')
		await expect(limit).toContainText(`Tool operations ${used.operations}/8`)
		await expect(button(dock, 'Continue')).toBeEnabled()
		assert.ok(await limit.evaluate((item) => item.scrollWidth <= item.clientWidth + 1))
		await page.screenshot({ path: join(evidence, 'column-delete-budget-pause.png') })
		const before = (await call(detail)).turns.map(({ id }) => id)
		const continuation = page.waitForResponse(
			(response) => response.url().endsWith(detail + '/review') && response.request().method() === 'POST',
		)
		await button(dock, 'Continue').click()
		const resumed = await continuation
		assert.ok(resumed.ok())
		assert.deepEqual(resumed.request().postDataJSON(), { turn_id: paused.id, decision: 'continue' })
		await expect.poll(async () => (await turn())?.status).toBe('running')
		const next = await turn()
		assert.equal(next.id, paused.id)
		assert.equal(next.result.segment_count, 2)
		assert.equal(next.result.budget.round_limit, 4)
		assert.equal(next.result.budget.operation_limit, 16)
		assert.deepEqual(
			(await call(detail)).turns.map(({ id }) => id),
			before,
		)
	}
	await writeFile(mode, 'release-column-delete')
	await expect(
		dock.getByText('The column was removed and all three tasks were moved.', { exact: true }),
	).toBeVisible()
	if (budgetRun) {
		const finished = await turn()
		const completed = finished.result.operations.filter(
			(item) => item.verified === true && item.status === 'succeeded',
		)
		assert.equal(completed.length, 1)
		assert.equal(completed[0].id, fresh)
		assert.equal(decisions.filter((row) => row.decision === 'continue').length, 1)
	}
	await button(dock, 'Minimize').click()
	assert.deepEqual(issues, [])
	await page.screenshot({ path: join(evidence, 'column-delete-board-verified.png') })
	await page.reload({ waitUntil: 'domcontentloaded' })
	await expect(lane(destination.id)).toBeAttached()
	await expect(lane(archive.id)).toHaveCount(0)
	console.log(
		budgetRun
			? 'PASS real reviewed column removal stays visible at the budget pause and continues without repeating the write'
			: 'PASS real column deletion requires renewed approval after membership changes and preserves every task',
		engine,
	)
} catch (error) {
	console.log('Column removal phases:', phases)
	await page.screenshot({ path: join(evidence, 'column-delete-failure.png') }).catch(() => {})
	throw error
} finally {
	await writeFile(mode, 'release-column-delete')
	await other.close()
	await context.close()
	await browser.close()
}
