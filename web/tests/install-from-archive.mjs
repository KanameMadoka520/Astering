import assert from 'node:assert/strict'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { expect as playwrightExpect } from '@playwright/test'
import { api, base, browser, evidence, sameOrigin, users } from './arona-flow-lab.mjs'

const expect = playwrightExpect.configure({ timeout: 14_000 })
const phase = process.env.INSTALL_PHASE
const projectTitle = process.env.INSTALL_PROJECT
const taskTitle = process.env.INSTALL_TASK
const [operator] = users
assert.ok(['create', 'read'].includes(phase))
assert.ok(projectTitle && taskTitle && operator.uid > 0)
const ctx = await browser.newContext({
	baseURL: base,
	locale: 'en-US',
	reducedMotion: 'reduce',
	serviceWorkers: 'block',
	viewport: { width: 1366, height: 900 },
})
const page = await ctx.newPage()
page.setDefaultTimeout(14_000)
const errors = []
const js = new Set()
const writes = []
const button = (parent, name) => parent.getByRole('button', { name, exact: true })

function posted(path) {
	return page.waitForResponse(
		(response) => response.request().method() === 'POST' && response.url() === base + api + path,
	)
}

async function login() {
	const username = page.locator('input[autocomplete=username]')
	await expect(username).toBeVisible()
	await expect(button(page, 'Sign in')).toBeVisible()
	const registration = { name: /Create account|Register|Sign up/i }
	await expect(page.getByRole('button', registration).or(page.getByRole('link', registration))).toHaveCount(0)
	await page.screenshot({ path: join(evidence, phase + '-login-empty.png') })
	await username.fill(operator.username)
	await page.locator('#password').fill(operator.password)
	const accepted = posted('/login')
	await button(page, 'Sign in').click()
	const response = await accepted
	assert.equal(response.status(), 200)
	await expect(username).toBeHidden()
	const { token } = await response.json()
	assert.ok(token)
	return { Authorization: `Bearer ${token}` }
}

async function read(path, headers) {
	const result = await ctx.request.get(api + path, { headers, maxRedirects: 0 })
	assert.equal(result.status(), 200)
	return result.json()
}

async function verifyUser(headers) {
	const user = await read('/user', headers)
	assert.equal(user.id, operator.uid)
	assert.equal(user.username, operator.username)
	assert.equal(user.is_admin ?? false, false)
}

function capture(name) {
	return page.screenshot({ path: join(evidence, name + '.png') })
}

try {
	await sameOrigin(ctx, errors)
	page.on('pageerror', (error) => errors.push(error.name))
	page.on('response', (response) => {
		const url = new URL(response.url())
		if (
			url.origin === base &&
			response.ok() &&
			url.pathname.startsWith('/assets/') &&
			url.pathname.endsWith('.js')
		)
			js.add(url.pathname)
		if (
			response.request().method() === 'POST' &&
			/\/api\/v2\/projects(?:\/\d+\/tasks(?:\/with-receipt)?)?$/.test(url.pathname)
		)
			writes.push(response.status())
	})
	await page.goto(base + '/')
	const info = await read('/info')
	assert.equal(info.auth.local.enabled, true)
	assert.equal(info.auth.local.registration_enabled, false)
	const headers = await login()
	await verifyUser(headers)
	let projectId, taskId, projectEntry
	if (phase === 'create') {
		const shortcut = page
			.locator('#main-content')
			.getByRole('link', { name: 'New project', exact: true })
			.first()
		const existing = page.locator('#main-content a.action.primary[title^="Open project"]').first()
		await expect(shortcut.or(existing).first()).toBeVisible()
		if (await shortcut.isVisible()) {
			await shortcut.click()
			projectEntry = 'dashboard'
		} else {
			await page.locator('a[href="/projects"]:visible').first().click()
			await button(page, 'New project').click()
			projectEntry = 'project directory'
		}
		const dialog = page.getByRole('dialog', { name: 'Create project', exact: true })
		await dialog.getByRole('textbox', { name: 'Name', exact: true }).fill(projectTitle)
		const createdProject = posted('/projects')
		await button(dialog, 'Create and open').click()
		const response = await createdProject
		assert.equal(response.status(), 201)
		projectId = (await response.json()).id
		assert.ok(Number.isInteger(projectId) && projectId > 0)
		await expect(page).toHaveURL(new RegExp(`/projects/${projectId}/\\d+$`))
		const project = await read(`/projects/${projectId}`, headers)
		assert.equal(project.title, projectTitle)
		const board = project.views.find(({ view_kind }) => view_kind === 'kanban')
		assert.ok(board)
		const boardLink = `/projects/${projectId}/${board.id}`
		if (new URL(page.url()).pathname !== boardLink)
			await page.locator(`a[href="${boardLink}"]:visible`).first().click()
		await expect(page).toHaveURL(base + boardLink)
		const lane = page.locator(`[data-lane="${board.default_bucket_id}"]`)
		await expect(lane.getByText('No tasks yet', { exact: true })).toBeVisible()
		await button(lane, 'New task').click()
		const title = lane.getByRole('textbox', { name: 'Task title' })
		await title.fill(taskTitle)
		const protectedCreation = info.creation_receipt_paths === true && info.task_creation_receipts === true
		const createdTask = posted(`/projects/${projectId}/tasks${protectedCreation ? '/with-receipt' : ''}`)
		await title.press('Enter')
		const taskResponse = await createdTask
		assert.equal(taskResponse.status(), 201)
		assert.equal(Boolean(taskResponse.request().headers()['idempotency-key']), protectedCreation)
		taskId = (await taskResponse.json()).id
		assert.ok(Number.isInteger(taskId) && taskId > 0)
		const card = button(lane, taskTitle)
		await expect(card).toBeVisible()
		await capture('created-on-board')
		await card.click()
	} else {
		projectId = Number(process.env.INSTALL_PROJECT_ID)
		taskId = Number(process.env.INSTALL_TASK_ID)
		assert.ok(Number.isInteger(projectId) && projectId > 0 && Number.isInteger(taskId) && taskId > 0)
		const project = await read(`/projects/${projectId}`, headers)
		assert.equal(project.title, projectTitle)
		const board = project.views.find(({ view_kind }) => view_kind === 'kanban')
		assert.ok(board)
		await page.goto(base + `/projects/${projectId}/${board.id}`)
		const card = page
			.locator(`[data-lane="${board.default_bucket_id}"]`)
			.getByRole('button', { name: taskTitle, exact: true })
		await expect(card).toBeVisible()
		await capture('retained-on-board')
		await card.click()
	}

	const detail = page.getByRole('dialog', { name: 'Task details', exact: true })
	await expect(detail).toBeVisible()
	await expect(detail.getByText(taskTitle, { exact: true })).toBeVisible()
	const task = await read(`/tasks/${taskId}`, headers)
	assert.equal(task.id, taskId)
	assert.equal(task.title, taskTitle)
	assert.equal(task.project_id, projectId)
	assert.deepEqual(writes, phase === 'create' ? [201, 201] : [])
	assert.deepEqual(errors, [])
	assert.ok(js.size > 2)
	await capture(phase + '-task-detail')
	await writeFile(
		join(evidence, phase + '.json'),
		JSON.stringify(
			{
				operator: operator.uid,
				project: projectId,
				task: taskId,
				project_entry: projectEntry,
				account_role: 'ordinary account',
				public_registration: false,
				actual_write_statuses: writes,
				packaged_script_count: js.size,
				task_readback: true,
			},
			null,
			2,
		) + '\n',
	)
	console.log(
		phase === 'create'
			? `Packaged login and ${projectEntry} → project → board → first task passed`
			: 'Fresh browser login into replacement app read the original project and first task without another write',
	)
} catch (error) {
	if (await page.getByRole('button', { name: 'Account and display', exact: true }).isVisible())
		await capture(phase + '-failure')
	throw error
} finally {
	await ctx.close()
	await browser.close()
}
