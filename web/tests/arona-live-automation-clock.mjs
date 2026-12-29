import assert from 'node:assert/strict'
import { setTimeout as delay } from 'node:timers/promises'
import { join } from 'node:path'
import { expect } from '@playwright/test'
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

const automations = api + '/ai/automations'
const taskTitle = 'Created by the scheduled fixture automation'
const reply = 'The due run created one task in the saved project scope.'
const mobile = engine === 'webkit'
const context = await browser.newContext({
	baseURL: base,
	locale: 'en',
	viewport: { width: mobile ? 390 : 1440, height: 900 },
	hasTouch: mobile,
	isMobile: mobile,
	serviceWorkers: 'block',
})
const issues = []
let manualRuns = 0
context.on('page', (tab) => tab.on('pageerror', (error) => issues.push(error.name)))
context.on('request', (request) => {
	const path = new URL(request.url()).pathname
	if (request.method() === 'POST' && path.startsWith(automations + '/') && path.endsWith('/run')) manualRuns++
})
// Only record the public URL path of static assets, with no request data.
function observedAsset(address) {
	const url = new URL(address)
	return url.origin === base && /^\/assets\/[A-Za-z0-9_.-]+[.](?:js|css)$/.test(url.pathname)
		? url.pathname
		: null
}

const assets = { responses: 0, failures: [] }
context.on('response', (response) => {
	const pathname = observedAsset(response.url())
	if (!pathname) return
	assets.responses++
	const contentType = response.headers()['content-type']?.split(';')[0]
	const mismatched =
		response.ok() &&
		!(pathname.endsWith('.css')
			? contentType === 'text/css'
			: ['text/javascript', 'application/javascript'].includes(contentType))
	if (response.status() >= 400 || mismatched) {
		assets.failures.push({ pathname, status: response.status(), mismatched })
	}
})
context.on('requestfailed', (request) => {
	const pathname = observedAsset(request.url())
	if (!pathname) return
	const error = request.failure()?.errorText
	assets.failures.push({ pathname, error: /^net::[A-Z_]+$/.test(error) ? error : 'other' })
})

await sameOrigin(context, issues)

let page = await context.newPage()
const stages = []
try {
	await english(page, users[0].uid)
	const headers = await login(context, users[0])
	const call = async (path, method = 'GET', data) => {
		const response = await context.request.fetch(path, { method, headers, data })
		assert.ok([200, 201].includes(response.status()), `${method} ${path} HTTP ${response.status()}`)
		return response.json()
	}
	const allowed = await call(api + '/projects', 'POST', { title: 'Permitted scheduled project' })
	const removed = await call(api + '/projects', 'POST', { title: 'Project removed from schedule' })
	const due = Date.now() + 35_000
	const at = new Date(due).toISOString()
	const spec = {
		title: 'Run one task after scope is narrowed',
		prompt: `Try scheduled fixture writes in project ${removed.id} and then project ${allowed.id}.`,
		kind: 'agent',
		enabled: false,
		timezone: 'Asia/Shanghai',
		schedule: { kind: 'once', at },
		options: {
			connection_id: 'arona-fixture',
			mode: 'write',
			approval: 'unattended',
			allow_delete: false,
			project_id: allowed.id,
			write_project_ids: [allowed.id, removed.id],
			max_rounds: 10,
			max_operations: 8,
			timeout_seconds: 45,
			token_budget: 0,
			mcp_server_ids: [],
			tool_modules: { notes: 'off', compass: 'off', project_tasks: 'write' },
		},
		max_runtime_seconds: 60,
		notify_on_success: true,
		notify_on_failure: true,
	}
	const plan = await call(automations, 'POST', spec)
	const paused = await call(automations, 'POST', { ...spec, title: 'Keep this second due plan paused' })
	const path = (row) => `${automations}/${row.id}`
	const history = (row) => call(path(row) + '/runs')
	const tasks = async (project) => (await call(`${api}/projects/${project.id}/tasks`)).items
	const openPlan = async (row) => {
		await page.goto(base + '/automations/' + row.id, { waitUntil: 'domcontentloaded' })
		const form = page.locator('input[autocomplete=username]')
		const edit = page.getByRole('button', { name: 'Edit', exact: true })
		await form.or(edit).waitFor()
		if (await form.isVisible()) {
			await form.fill(users[0].username)
			await page.locator('#password').fill(users[0].password)
			await page.locator('button[type=submit]').click()
		}
		await expect(edit).toBeVisible()
	}

	stages.push('edit paused plan and remove just one authorized project')
	assert.equal((await history(plan)).total, 0)
	assert.equal((await history(paused)).total, 0)
	assert.ok(!paused.next_run)
	await openPlan(plan)
	await page.getByRole('button', { name: 'Edit', exact: true }).click()
	await page.getByRole('button', { name: 'Choose or edit a scenario' }).click()
	const oldScope = page.getByRole('checkbox', { name: new RegExp(removed.title) })
	const keptScope = page.getByRole('checkbox', { name: new RegExp(allowed.title) })
	await expect(oldScope).toBeChecked()
	await expect(keptScope).toBeChecked()
	await oldScope.uncheck()
	await page.getByRole('button', { name: 'Apply to schedule' }).click()
	await page.getByRole('checkbox', { name: 'Enable scheduled runs' }).check()
	const saved = page.waitForResponse(
		(response) => response.url() === base + path(plan) && response.request().method() === 'PUT',
	)
	await page.getByRole('button', { name: 'Save schedule' }).click()
	const result = await saved
	assert.equal(result.status(), 200)
	const enabled = await result.json()
	assert.equal(enabled.enabled, true)
	assert.equal(Date.parse(enabled.next_run), due)
	assert.deepEqual(enabled.options.write_project_ids, [allowed.id])
	assert.equal(enabled.options.approval, 'unattended')
	const stale = await context.request.put(path(plan), {
		headers,
		data: { ...spec, enabled: true, expected_revision: plan.revision },
	})
	assert.equal(stale.status(), 409)
	await expect(page.locator('[data-schedule] .intro strong')).toHaveText('Scheduled')
	await page.screenshot({ path: join(evidence, 'automation-clock-scheduled.png') })
	await page.close()
	assert.equal(context.pages().length, 0)
	assert.ok(Date.now() < due, 'browser closed before the first possible dispatch')
	assert.deepEqual(await tasks(allowed), [])
	assert.deepEqual(await tasks(removed), [])

	stages.push('real clock executes with all browser tabs closed')
	let run
	await expect
		.poll(
			async () => {
				run = (await history(plan)).items[0]
				return run?.status
			},
			{ timeout: 55_000, intervals: [300, 600, 1500] },
		)
		.toBe('succeeded')
	assert.equal(run.trigger, 'schedule')
	assert.equal(Date.parse(run.scheduled_for), due)
	assert.ok(Date.parse(run.started) >= due)
	assert.equal(run.automation_revision, enabled.revision)
	assert.equal(run.notification_status, 'sent')
	const { turns } = await call(`${chats}/${run.conversation_id}`)
	assert.equal(turns.length, 1)
	const [turn] = turns
	assert.equal(turn.status, 'completed')
	assert.equal(turn.result.reply, reply)
	assert.equal(turn.result.configuration.approval, 'unattended')
	assert.equal(turn.result.pending, undefined)
	const writes = turn.result.actions.filter((action) => action.tool === 'create_task')
	assert.equal(writes.length, 2)
	const [denied, accepted] = writes
	assert.equal(denied.success, false)
	assert.equal(JSON.parse(denied.result).error_code, 'TOOL_PERMISSION_DENIED')
	assert.equal(accepted.success, true)
	assert.equal(JSON.parse(accepted.result).verified, true)
	const created = await tasks(allowed)
	assert.deepEqual(
		created.map((task) => task.title),
		[taskTitle],
	)
	assert.equal(JSON.parse(accepted.result).id, created[0].id)
	assert.deepEqual(await tasks(removed), [])

	stages.push('read the receipt in the browser after the next scheduler tick')
	// The production scheduler checks due entries every 15 seconds.
	await delay(16_000)
	const receipt = await history(plan)
	assert.equal(receipt.total, 1)
	assert.equal(receipt.items[0].id, run.id)
	assert.equal((await history(paused)).total, 0)
	assert.ok(!(await call(path(plan))).next_run)
	assert.ok(!(await call(path(paused))).next_run)
	assert.equal((await tasks(allowed)).length, 1)
	assert.deepEqual(await tasks(removed), [])
	page = await context.newPage()
	await english(page, users[0].uid)
	await openPlan(paused)
	await expect(page.locator('[data-schedule] .intro strong')).toHaveText('Paused')
	await expect(page.getByText('No runs yet.', { exact: false })).toBeVisible()
	await openPlan(plan)
	await expect(page.locator('[data-schedule] .intro strong')).toHaveText('Ended')
	const row = page.locator('[data-history]')
	await expect(row).toHaveCount(1)
	await expect(row).toContainText('Scheduled')
	await row.click()
	const view = page.getByRole('button', { name: 'View chat and actions' })
	await expect(view).toBeVisible()
	await page.screenshot({ path: join(evidence, 'automation-clock-receipt.png') })
	await view.click()
	await expect(page).toHaveURL(base + '/ai?chat=' + run.conversation_id)
	await expect(page.getByText(reply, { exact: true })).toBeVisible()
	assert.equal(manualRuns, 0)
	assert.deepEqual(issues, [])
	console.log(
		'PASS due Rust automation runs once without a browser, honors tightened scope and leaves paused plan untouched',
		engine,
	)
} catch (error) {
	console.log('Scheduled automation stages:', stages)
	if (!page.isClosed()) await page.screenshot({ path: join(evidence, 'automation-clock-failure.png') })
	throw error
} finally {
	console.log('Public module resources:', JSON.stringify(assets))
	await context.close()
	await browser.close()
}
