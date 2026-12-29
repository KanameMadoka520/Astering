import assert from 'node:assert/strict'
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

const expect = baseExpect.configure({ timeout: 12_000 })
const width = engine === 'webkit' ? 390 : 1440
const context = await browser.newContext({
	baseURL: base,
	locale: 'en',
	viewport: { width, height: 900 },
	hasTouch: width < 500,
	isMobile: width < 500,
	serviceWorkers: 'block',
})
const page = await context.newPage()
const errors = []
const rename = 'Rename the current task.'
const probe = 'Is a task currently selected?'
const priorTitle = 'Before the approved update'
const nextTitle = 'Updated in the open task'
const button = (parent, name) => parent.getByRole('button', { name, exact: true })
const drawer = page.getByRole('dialog', { name: 'Task details', exact: true })
const dock = page.getByRole('dialog', { name: 'Arona panel', exact: true })
const review = page.getByRole('dialog', { name: 'Review changes', exact: true })
const launcher = button(page, 'Open Arona panel')
const editor = dock.locator('.ar-composer textarea')
const turnArticles = dock.getByRole('article', { name: /^Turn \d+$/ })
page.setDefaultTimeout(13_000)
page.on('pageerror', (error) => errors.push(error.name))

try {
	await sameOrigin(context, errors)
	await english(page, users[0].uid)
	const headers = await login(context, users[0])
	async function call(path, data) {
		const request = data ? { headers, method: 'POST', data } : { headers, method: 'GET' }
		const response = await context.request.fetch(path, request)
		assert.ok([200, 201].includes(response.status()), `${path} HTTP ${response.status()}`)
		return response.json()
	}
	const project = await call(api + '/projects', { title: 'Board with a selected task' })
	const projectApi = `${api}/projects/${project.id}`
	const board = project.views.find(({ view_kind }) => view_kind === 'kanban')
	const task = await call(projectApi + '/tasks', { title: priorTitle })
	const neighbor = await call(projectApi + '/tasks', { title: 'Unaffected adjacent task' })
	const boardURL = `${base}/projects/${project.id}/${board.id}`
	const prefs = api + '/ai/preferences'
	await call(prefs, {
		revision: (await call(prefs)).revision,
		default_profile: 'custom-task-dialog',
		profiles: [
			{
				id: 'custom-task-dialog',
				name: 'Review task updates in this project',
				options: {
					connection_id: 'arona-fixture',
					mode: 'write',
					approval: 'review',
					search_mode: 'off',
					tool_modules: { project_tasks: 'write', compass: 'off', notes: 'off' },
					write_project_ids: [project.id],
					max_rounds: 9,
					max_operations: 8,
					timeout_seconds: 45,
				},
			},
		],
	})
	const card = page.locator(`[data-open="${task.id}"]`)
	const guestForm = page.locator('input[autocomplete=username]')
	await page.goto(boardURL, { waitUntil: 'domcontentloaded' })
	await guestForm.or(card).waitFor()
	if (await guestForm.isVisible()) {
		await guestForm.fill(users[0].username)
		await page.locator('#password').fill(users[0].password)
		await page.locator('button[type=submit]').click()
	}
	await card.click()
	await expect(drawer.getByRole('heading', { name: priorTitle, exact: true })).toBeVisible()
	const selected = new URL(page.url())
	assert.equal(selected.searchParams.get('task'), String(task.id))
	const sends = []
	const reads = []
	let navigations = 0
	let gotEvents = false
	page.on('request', (request) => {
		const path = new URL(request.url()).pathname
		if (request.isNavigationRequest() && request.frame() === page.mainFrame()) navigations++
		if (request.method() === 'POST' && path.startsWith(chats + '/') && path.endsWith('/messages'))
			sends.push({ path, data: request.postDataJSON() })
		if (
			request.method() === 'GET' &&
			/^\d+$/.test(path.slice((api + '/tasks/').length)) &&
			path.startsWith(api + '/tasks/')
		)
			reads.push(path)
	})
	page.on('response', (response) => {
		const path = new URL(response.url()).pathname
		if (
			path.startsWith(chats + '/') &&
			path.endsWith('/events') &&
			response.status() === 200 &&
			response.headers()['content-type']?.startsWith('text/event-stream')
		)
			gotEvents = true
	})
	await launcher.click()
	await expect(editor).toBeVisible()
	await editor.fill(rename)
	await editor.press('Escape')
	await expect(dock).toBeHidden()
	await expect(drawer.getByRole('heading', { name: priorTitle, exact: true })).toBeVisible()
	await expect(drawer.getByRole('button', { name: 'Open Arona panel', exact: true })).toBeFocused()
	assert.equal(sends.length, 0)

	await launcher.click()
	await expect(editor).toHaveValue(rename)
	await button(dock, 'Send').click()
	await button(dock, 'Review changes').click()
	await expect(review).toBeVisible()
	assert.equal(sends.length, 1)
	const first = sends[0]
	const chat = first.path.slice(0, -'/messages'.length)
	const turn = async () => (await call(chat)).turns.at(-1)
	const expectedContext = { page: 'project', project_id: project.id, view_id: board.id }
	assert.deepEqual(JSON.parse(first.data.page_context), { ...expectedContext, task_id: task.id })
	const waiting = await turn()
	assert.equal(waiting.status, 'awaiting_approval')
	assert.equal(waiting.result.pending.tool, 'update_task')
	assert.equal((await call(`${api}/tasks/${task.id}`)).title, priorTitle)
	await button(review, 'Approve').click()
	await expect.poll(async () => (await turn()).status).toBe('completed')
	await expect(drawer.getByRole('heading', { name: nextTitle, exact: true })).toBeVisible()
	assert.equal((await call(`${api}/tasks/${task.id}`)).title, nextTitle)
	assert.equal((await call(`${api}/tasks/${neighbor.id}`)).title, neighbor.title)
	const finished = await turn()
	assert.equal(finished.id, waiting.id)
	assert.equal(finished.result.operations.filter((op) => op.status === 'succeeded' && op.verified).length, 1)
	assert.equal(reads.filter((path) => path === `${api}/tasks/${task.id}`).length, 1)
	assert.ok(!reads.includes(`${api}/tasks/${neighbor.id}`))
	assert.equal(gotEvents, true)
	await page.screenshot({ path: join(evidence, 'approved-rename-in-task-drawer.png') })

	await editor.fill(probe)
	await button(dock, 'Minimize').click()
	await button(drawer, 'Close').click()
	await expect(drawer).toHaveCount(0)
	await expect(page).toHaveURL(boardURL)
	await launcher.click()
	await expect(editor).toHaveValue(probe)
	await expect(turnArticles.getByText(rename, { exact: true })).toBeVisible()
	await expect(turnArticles.getByText('The open task was renamed.', { exact: true })).toBeVisible()
	assert.equal(sends.length, 1)
	assert.equal((await call(chat)).turns.length, 1)
	await button(dock, 'Send').click()
	await expect(turnArticles.getByText('No task is currently selected.', { exact: true })).toBeVisible()
	assert.equal(sends.length, 2)
	assert.equal(sends[1].path, first.path)
	assert.deepEqual(JSON.parse(sends[1].data.page_context), expectedContext)
	assert.equal((await call(chat)).turns.length, 2)
	assert.equal(navigations, 0)
	assert.deepEqual(errors, [])
	await page.screenshot({ path: join(evidence, 'same-panel-without-task-drawer.png') })
	console.log(
		'PASS real task drawer, Escape focus, approved scoped rename, same panel and fresh context',
		engine,
		width,
	)
} catch (error) {
	await page.screenshot({ path: join(evidence, 'task-dialog-failure.png') }).catch(() => {})
	throw error
} finally {
	await browser.close()
}
