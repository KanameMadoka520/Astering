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
const liveReads = new Set()
let nearAdmission
const normalized = (pathname) =>
	pathname.replace(/\/[a-f0-9-]{36}(?=\/|$)/g, '/:id').replace(/\/\d+(?=\/|$)/g, '/:id')
page.on('request', (request) => {
	const { pathname } = new URL(request.url())
	if (request.method() === 'GET' && pathname.startsWith(api + '/ai/') && !pathname.endsWith('/events')) {
		liveReads.add(request)
		if (nearAdmission && Date.now() - nearAdmission.at < 500) {
			nearAdmission.paths.push(normalized(pathname))
			nearAdmission.peak = Math.max(nearAdmission.peak, liveReads.size)
		}
	}
	if (request.method() === 'POST' && pathname.startsWith(automations + '/') && pathname.endsWith('/run')) {
		nearAdmission = {
			at: Date.now(),
			peak: liveReads.size,
			paths: [...liveReads].map((read) => normalized(new URL(read.url()).pathname)),
		}
	}
})
page.on('response', (response) => liveReads.delete(response.request()))
page.on('requestfailed', (request) => liveReads.delete(request))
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
	const openPlan = async (id) => {
		liveReads.clear()
		return page.goto(url(id), { waitUntil: 'domcontentloaded' })
	}
	const run = async (id) => {
		const [response] = await Promise.all([
			page.waitForResponse((response) => response.url() === `${base}${automations}/${id}/run`),
			show.click(),
		])
		assert.equal(response.status(), 201)
		return response.json()
	}
	async function requireStatus(receipt, status, label) {
		if (receipt.status === status) return receipt
		const record = receipt.conversation_id ? await call(`${chats}/${receipt.conversation_id}`) : undefined
		const saved = record?.turns?.at(-1)
		const code = (value) => (typeof value === 'string' && /^[A-Z0-9_]+$/.test(value) ? value : undefined)
		console.log(label, 'background diagnostic', {
			status: receipt.status,
			errorCode: code(receipt.error_code),
			orphan: receipt.error?.startsWith('Execution ended without a confirmed result.'),
			conversation: !!record,
			turnStatus: saved?.status,
			turnError: code(saved?.result?.error_code),
		})
		assert.equal(receipt.status, status, label)
	}
	async function finishedRun(id, label) {
		let receipt
		try {
			await expect
				.poll(
					async () => {
						const [latest] = await items(id)
						receipt = latest
						return !!receipt && receipt.status !== 'running'
					},
					{ timeout: 18000 },
				)
				.toBe(true)
			return requireStatus(receipt, 'succeeded', label)
		} finally {
			reportReads(label)
		}
	}
	const reportReads = (label) => {
		if (nearAdmission)
			console.log(label, 'Run now nearby page reads:', nearAdmission.peak, nearAdmission.paths)
	}

	assert.ok(
		[403, 404].includes(
			(await visitor.request.get(`${automations}/${plan.id}`, { headers: visitorHeaders })).status(),
		),
	)
	await openPlan(plan.id)
	const form = page.locator('input[autocomplete=username]')
	await show.or(form).waitFor()
	if (await form.isVisible()) {
		await form.fill(users[0].username)
		await page.locator('#password').fill(users[0].password)
		await page.locator('button[type=submit]').click()
	}
	const admission = await run(plan.id)
	await requireStatus(admission, 'running', 'Authorized admission')
	const [initial] = await items(plan.id)
	if (initial.status !== 'running') {
		reportReads('Authorized')
		await requireStatus(initial, 'running', 'Authorized initial state')
	}
	await expect(page.locator('[data-run]')).toHaveText('Running')
	assert.equal((await tasks(project.id)).length, 0)
	assert.equal(admission.trigger, 'manual')
	await page.screenshot({ path: join(evidence, 'automation-running.png') })
	await page.goto(base + '/notes', { waitUntil: 'domcontentloaded' })
	await writeFile(mode, 'release-automation')
	const finished = await finishedRun(plan.id, 'Authorized')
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
	await openPlan(plan.id)
	await page.locator('[data-history]').click()
	const view = page.getByRole('button', { name: 'View chat and actions', exact: true })
	await expect(view).toBeVisible()
	await page.screenshot({ path: join(evidence, 'automation-receipt.png') })
	await view.click()
	await expect(page).toHaveURL(base + '/ai?chat=' + finished.conversation_id)
	await expect(page.getByText(accepted, { exact: true })).toBeVisible()
	await openPlan(blocked.id)
	const secondAdmission = await run(blocked.id)
	await requireStatus(secondAdmission, 'running', 'Outside scope admission')
	const refusal = await finishedRun(blocked.id, 'Outside scope')
	assert.equal(refusal.id, secondAdmission.id)
	assert.equal((await items(blocked.id)).length, 1)
	const response = await call(`${chats}/${refusal.conversation_id}`)
	const [deniedTurn] = response.turns
	assert.equal(response.turns.length, 1)
	assert.equal(deniedTurn.status, 'completed')
	assert.equal(deniedTurn.result.reply, declined)
	const deniedWrites = deniedTurn.result.actions.filter((entry) => entry.tool === 'create_task')
	assert.equal(deniedWrites.length, 1)
	const [denied] = deniedWrites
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
