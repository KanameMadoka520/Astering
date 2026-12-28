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
const width = mobile ? 390 : 1440
const context = await browser.newContext({
	baseURL: base,
	locale: 'en',
	viewport: { width, height: 900 },
	hasTouch: mobile,
	isMobile: mobile,
	serviceWorkers: 'block',
})
const page = await context.newPage()
const problems = []
const stages = []
const mode = process.env.ARONA_PRIVATE_MODE
assert.ok(mode)
page.setDefaultTimeout(12000)
page.on('pageerror', (error) => problems.push(error.name))
await sameOrigin(context, problems)
await english(page, users[0].uid)

try {
	const headers = await login(context, users[0])
	async function call(path, data) {
		const response = await context.request.fetch(path, { headers, method: data ? 'POST' : 'GET', data })
		assert.ok([200, 201].includes(response.status()), `${path} HTTP ${response.status()}`)
		return response.json()
	}
	const north = await call(api + '/projects', { title: 'North field survey' })
	const south = await call(api + '/projects', { title: 'South field survey' })
	const board = south.views.find((view) => view.view_kind === 'kanban')
	assert.ok(board)
	const title = 'Same field task'
	const task = (project) => call(`${api}/projects/${project.id}/tasks`, { title })
	const northern = await task(north)
	const southern = await task(south)
	const taskPath = (row) => `${api}/tasks/${row.id}`
	const boardPath = `/projects/${south.id}/${board.id}`
	const viewAPI = `${api}/projects/${south.id}/views/${board.id}/`
	const first = await call(chats, { title: 'North changes conversation' })
	const second = await call(chats, { title: 'Separate south conversation' })
	const record = (chat) => call(chats + '/' + chat.id)
	const turn = async (chat) => (await record(chat)).turns?.at(-1)
	const baseOptions = {
		connection_id: 'arona-fixture',
		search_mode: 'off',
		allow_delete: false,
		max_rounds: 9,
		max_operations: 8,
		timeout_seconds: 45,
	}
	const modules = (level) => ({ notes: 'off', compass: 'off', project_tasks: level })
	const prefs = api + '/ai/preferences'
	await call(prefs, {
		revision: (await call(prefs)).revision,
		default_profile: 'custom-parallel-read',
		profiles: [
			{
				id: 'custom-parallel-read',
				name: 'Read project tasks',
				options: { ...baseOptions, mode: 'read', approval: 'review', tool_modules: modules('read') },
			},
			{
				id: 'custom-parallel-write',
				name: 'Write only in the North project',
				options: {
					...baseOptions,
					mode: 'write',
					approval: 'unattended',
					tool_modules: modules('write'),
					write_project_ids: [north.id],
				},
			},
		],
	})
	const form = page.locator('input[autocomplete=username]')
	const card = page.locator(`[data-open="${southern.id}"]`)
	const sheet = page.getByRole('dialog', { name: 'Task details', exact: true })
	const heading = sheet.getByRole('heading', { name: title, exact: true })
	const panel = page.getByRole('dialog', { name: 'Arona panel', exact: true })
	const opener = page.getByRole('button', { name: 'Open Arona panel' })
	const full = page.locator('.ar-app.ar-page')
	const input = full.locator('.ar-composer textarea')
	const unsent = 'Independent unsent check.'
	const showHistory = async (scope, chat) => {
		const row = scope.locator(`.ar-entry a[href*="${chat.id}"]`)
		if (!(await row.isVisible())) await scope.getByRole('button', { name: 'Conversation history' }).click()
		await row.click()
	}
	const send = async (chat, prompt) => {
		await input.fill(prompt)
		const submitted = page.waitForResponse(
			(response) =>
				response.request().method() === 'POST' &&
				new URL(response.url()).pathname === `${chats}/${chat.id}/messages`,
		)
		await full.getByRole('button', { name: 'Send', exact: true }).click()
		assert.ok([200, 201, 202].includes((await submitted).status()))
	}

	await writeFile(mode, 'hold-parallel')
	await page.goto(boardPath, { waitUntil: 'domcontentloaded' })
	await form.or(card).waitFor()
	if (await form.isVisible()) {
		await form.fill(users[0].username)
		await page.locator('#password').fill(users[0].password)
		await page.locator('button[type=submit]').click()
	}
	await card.click()
	await expect(heading).toBeVisible()
	const detailURL = page.url()
	let navigations = 0
	const streams = new Set()
	const southernReads = []
	let observe = false
	page.on('request', (request) => {
		if (request.isNavigationRequest() && request.frame() === page.mainFrame()) navigations++
		const path = new URL(request.url()).pathname
		if (observe && request.method() === 'GET' && (path === taskPath(southern) || path.startsWith(viewAPI))) {
			southernReads.push(path)
		}
	})
	page.on('response', (response) => {
		const path = new URL(response.url()).pathname
		if (response.status() === 200 && response.headers()['content-type']?.startsWith('text/event-stream')) {
			for (const chat of [first, second]) if (path === `${chats}/${chat.id}/events`) streams.add(chat.id)
		}
	})
	stages.push('open first conversation from task detail')
	await opener.click()
	await showHistory(panel, first)
	await panel.getByRole('button', { name: 'Open full page' }).click()
	await expect(page).toHaveURL((url) => url.pathname === '/ai' && url.searchParams.get('chat') === first.id)
	const config = page.getByRole('dialog', { name: 'Profile and model', exact: true })
	await full.getByRole('button', { name: 'Choose profile and model' }).click()
	await config.getByRole('combobox', { name: 'Profile', exact: true }).selectOption('custom-parallel-write')
	await config.getByRole('button', { name: 'Close', exact: true }).click()
	await send(first, `Scoped North update project ${north.id} task ${northern.id} outside ${southern.id}.`)
	await expect
		.poll(async () => (await turn(first))?.result?.actions?.some((action) => action.tool === 'find_tools'))
		.toBe(true)
	assert.equal((await turn(first)).status, 'running')
	assert.equal((await call(taskPath(northern))).done, false)

	stages.push('stream a separate read conversation and keep an unsent draft')
	await showHistory(full, second)
	await expect(page).toHaveURL((url) => url.pathname === '/ai' && url.searchParams.get('chat') === second.id)
	await send(second, 'Read in the separate southern conversation.')
	await expect(
		page.getByText('The independent conversation is still working.', { exact: true }),
	).toBeVisible()
	assert.equal((await turn(second)).result.configuration.mode, 'read')
	assert.equal((await turn(first)).result.configuration.approval, 'unattended')
	await input.fill(unsent)
	await page.screenshot({ path: join(evidence, 'parallel-draft.png') })

	stages.push('release the first write while the second task detail is open')
	for (let steps = 0; new URL(page.url()).pathname === '/ai' && steps < 3; steps++) await page.goBack()
	await expect(page).toHaveURL(detailURL)
	await expect(heading).toBeVisible()
	const taskDOM = await heading.elementHandle()
	observe = true
	await writeFile(mode, 'release-parallel-write')
	await expect.poll(async () => (await call(taskPath(northern))).title).toBe('Finished North survey task')
	assert.equal((await call(taskPath(northern))).done, true)
	await expect
		.poll(async () => (await turn(first))?.result?.operations?.filter((op) => op.verified).length)
		.toBe(1)
	const result = (await turn(first)).result
	const operation = result.operations.find((row) => row.verified)
	const receipt = JSON.parse(result.actions.find((row) => row.result_ref === operation.id).result)
	assert.equal(receipt.id, northern.id)
	assert.equal(receipt.project_id, north.id)
	assert.ok(result.actions.some((row) => row.result?.includes('TOOL_PERMISSION_DENIED')))
	const storedSouth = await call(taskPath(southern))
	assert.equal(storedSouth.title, title)
	assert.equal(storedSouth.done, false)
	assert.equal((await turn(first)).status, 'running')
	assert.equal((await turn(second)).status, 'running')
	await expect(heading).toBeVisible()
	await page.screenshot({ path: join(evidence, 'parallel-unrelated-task.png') })
	assert.equal(await taskDOM.evaluate((node) => node.isConnected), true)
	assert.deepEqual(southernReads, [])
	assert.equal(navigations, 0)
	assert.deepEqual([...streams], [first.id, second.id])

	stages.push('finish both streams and reopen their distinct histories')
	await writeFile(mode, 'finish-parallel')
	for (const chat of [first, second])
		await expect.poll(async () => (await turn(chat))?.status).toBe('completed')
	await opener.click()
	await showHistory(panel, first)
	await expect(panel.getByText('The northern task update is complete.', { exact: true })).toBeVisible()
	await expect(panel.locator('.ar-composer textarea')).toHaveValue('')
	await showHistory(panel, second)
	await expect(panel.getByText('The southern conversation is complete.', { exact: true })).toBeVisible()
	await expect(panel.locator('.ar-composer textarea')).toHaveValue(unsent)
	await expect(panel.getByText('The northern task update is complete.', { exact: true })).toHaveCount(0)
	assert.equal((await record(second)).turns.length, 1)
	assert.deepEqual((await turn(second)).result.operations ?? [], [])
	await panel.getByRole('button', { name: 'Minimize', exact: true }).click()
	await expect(heading).toBeVisible()
	assert.equal(await taskDOM.evaluate((node) => node.isConnected), true)
	assert.deepEqual(southernReads, [])
	assert.equal(navigations, 0)
	assert.deepEqual(problems, [])
	console.log(
		`PASS ${width}px two real concurrent Rust conversations: out-of-scope write refused, verified background change never refreshes the same-title task in the other project, distinct results and unsent draft survive SPA navigation`,
	)
} catch (error) {
	console.error('Parallel stages:', stages.join(', '))
	await page.screenshot({ path: join(evidence, 'parallel-failure.png') }).catch(() => {})
	throw error
} finally {
	await writeFile(mode, 'finish-parallel')
	await context.close()
	await browser.close()
}
