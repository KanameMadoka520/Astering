import assert from 'node:assert/strict'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { expect } from '@playwright/test'
import { api, base, browser, chats, english, evidence, login, sameOrigin, users } from './arona-flow-lab.mjs'

const automations = api + '/ai/automations'
const taskTitle = 'Created by the unattended fixture automation'
const accepted = 'The stored approval scope allowed the task to be created.'
const declined = 'The automation could not write outside its saved project scope.'
const mode = process.env.ARONA_PRIVATE_MODE
assert.ok(mode?.endsWith('/peer/mode'))

const context = await browser.newContext({
	baseURL: base,
	locale: 'en',
	viewport: { width: 1440, height: 900 },
	serviceWorkers: 'block',
})
const visitor = await browser.newContext({ baseURL: base })
const page = await context.newPage()
page.setDefaultTimeout(12000)
const issues = []
page.on('pageerror', (error) => issues.push(error.name))
await sameOrigin(context, issues)
await english(page, users[0].uid)
try {
	const headers = await login(context, users[0])
	const visitorHeaders = await login(visitor, users[1])
	const call = async (path, data) => {
		const request = data
			? context.request.post(path, { headers, data })
			: context.request.get(path, { headers })
		const response = await request
		assert.ok([200, 201].includes(response.status()), `${path} HTTP ${response.status()}`)
		return response.json()
	}
	const project = await call(api + '/projects', { title: 'Authorized automation project' })
	const excluded = await call(api + '/projects', { title: 'Outside automation scope' })
	const schedule = { kind: 'daily', time: '09:00' }
	const options = {
		connection_id: 'arona-fixture',
		mode: 'write',
		approval: 'unattended',
		allow_delete: false,
		project_id: project.id,
		write_project_ids: [project.id],
		max_rounds: 6,
		max_operations: 8,
		timeout_seconds: 45,
		token_budget: 0,
		mcp_server_ids: [],
		tool_modules: { notes: 'off', compass: 'off', project_tasks: 'write' },
	}
	const create = (title, prompt) =>
		call(automations, {
			title,
			prompt,
			kind: 'agent',
			enabled: false,
			timezone: 'Asia/Shanghai',
			schedule,
			options,
			max_runtime_seconds: 60,
			notify_on_success: true,
			notify_on_failure: true,
		})
	const plan = await create(
		'Write one task in the background',
		`Create an automated fixture task in project ${project.id}.`,
	)
	const blocked = await create(
		'Attempt a project outside the scope',
		`Decline an automated fixture task in project ${excluded.id}.`,
	)
	const items = async (id) => (await call(`${automations}/${id}/runs`)).items
	const tasks = async (id) =>
		(await call(`${api}/projects/${id}/tasks`)).items.filter((task) => task.title === taskTitle)
	const show = page.getByRole('button', { name: 'Run now', exact: true })
	const url = (id) => `${base}/automations/${id}`
	const run = async (id) => {
		const [response] = await Promise.all([
			page.waitForResponse((response) => response.url() === `${base}${automations}/${id}/run`),
			show.click(),
		])
		assert.equal(response.status(), 201)
		return response.json()
	}
	assert.ok(
		[403, 404].includes(
			(await visitor.request.get(`${automations}/${plan.id}`, { headers: visitorHeaders })).status(),
		),
	)
	await page.goto(url(plan.id), { waitUntil: 'domcontentloaded' })
	const form = page.locator('input[autocomplete=username]')
	await show.or(form).waitFor()
	if (await form.isVisible()) {
		await form.fill(users[0].username)
		await page.locator('#password').fill(users[0].password)
		await page.locator('button[type=submit]').click()
	}
	const admission = await run(plan.id)
	await expect.poll(async () => (await items(plan.id))[0]?.status).toBe('running')
	await expect(page.locator('[data-run]')).toHaveText('Running')
	assert.equal((await tasks(project.id)).length, 0)
	assert.equal(admission.trigger, 'manual')
	await page.screenshot({ path: join(evidence, 'automation-running.png') })
	await page.goto(base + '/notes', { waitUntil: 'domcontentloaded' })
	await writeFile(mode, 'release-automation')
	await expect.poll(async () => (await items(plan.id))[0]?.status, { timeout: 18000 }).toBe('succeeded')
	const [finished] = await items(plan.id)
	assert.equal((await items(plan.id)).length, 1)
	assert.equal(finished.id, admission.id)
	const [created] = await tasks(project.id)
	assert.equal((await tasks(project.id)).length, 1)
	const conversation = await call(`${chats}/${finished.conversation_id}`)
	const [turn] = conversation.turns
	assert.equal(conversation.turns.length, 1)
	assert.equal(turn.status, 'completed')
	assert.equal(turn.result.reply, accepted)
	assert.equal(turn.result.configuration.approval, 'unattended')
	assert.equal(turn.result.pending, undefined)
	const [proof] = turn.result.operations.filter((op) => op.tool === 'create_task')
	assert.equal(proof.status, 'succeeded')
	assert.equal(proof.verified, true)
	const action = turn.result.actions.find((row) => row.result_ref === proof.id)
	assert.ok(action.success)
	assert.equal(JSON.parse(action.result).id, created.id)
	await page.goto(url(plan.id), { waitUntil: 'domcontentloaded' })
	await page.locator('[data-history]').click()
	const view = page.getByRole('button', { name: 'View chat and actions', exact: true })
	await expect(view).toBeVisible()
	await page.screenshot({ path: join(evidence, 'automation-receipt.png') })
	await view.click()
	await expect(page).toHaveURL(base + '/ai?chat=' + finished.conversation_id)
	await expect(page.getByText(accepted, { exact: true })).toBeVisible()
	await page.goto(url(blocked.id), { waitUntil: 'domcontentloaded' })
	await run(blocked.id)
	await expect.poll(async () => (await items(blocked.id))[0]?.status, { timeout: 18000 }).toBe('succeeded')
	const [refusal] = await items(blocked.id)
	const response = await call(`${chats}/${refusal.conversation_id}`)
	const deniedTurn = response.turns.at(-1)
	assert.equal(deniedTurn.result.reply, declined)
	const denied = deniedTurn.result.actions.find((entry) => entry.tool === 'create_task')
	assert.equal(denied.success, false)
	assert.equal(JSON.parse(denied.result).error_code, 'TOOL_PERMISSION_DENIED')
	assert.equal((await tasks(excluded.id)).length, 0)
	assert.equal((await tasks(project.id)).length, 1)
	assert.deepEqual(issues, [])
	console.log(
		'PASS real Rust background automation writes once and refuses a project outside the saved scope',
	)
} catch (error) {
	await page.screenshot({ path: join(evidence, 'automation-failure.png') })
	throw error
} finally {
	await writeFile(mode, 'finish-automation')
	await context.close()
	await visitor.close()
	await browser.close()
}
