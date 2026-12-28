import assert from 'node:assert/strict'
import { join } from 'node:path'
import { expect as baseExpect } from '@playwright/test'
import { api, base, browser, chats, english, evidence, login, sameOrigin, users } from './arona-flow-lab.mjs'

const expect = baseExpect.configure({ timeout: 12000 })
const context = await browser.newContext({
	baseURL: base,
	locale: 'en',
	viewport: { width: 390, height: 900 },
	hasTouch: true,
	isMobile: true,
	serviceWorkers: 'block',
})
const outsider = await browser.newContext({ baseURL: base })
const page = await context.newPage()
const problems = []
const streams = []
const policies = []
const usedReviews = []
const stages = []
page.setDefaultTimeout(12000)
page.on('pageerror', (error) => problems.push(error.name))
page.on('request', (request) => {
	const pathname = new URL(request.url()).pathname
	if (request.method() !== 'POST' || !pathname.startsWith(chats + '/')) return
	if (pathname.endsWith('/messages')) {
		const data = request.postDataJSON()
		policies.push({
			approval: data.approval,
			mode: data.mode,
			tool_modules: data.tool_modules,
			write_project_ids: data.write_project_ids,
		})
	}
	if (pathname.endsWith('/review')) usedReviews.push(request.postDataJSON().decision)
})
page.on('response', (response) => {
	if (
		new URL(response.url()).pathname.endsWith('/events') &&
		response.status() === 200 &&
		response.headers()['content-type']?.startsWith('text/event-stream')
	) {
		streams.push(true)
	}
})
await sameOrigin(context, problems)
await english(page, users[0].uid)

try {
	const headers = await login(context, users[0])
	const otherHeaders = await login(outsider, users[1])
	async function call(path, data) {
		const response = await context.request.fetch(path, { headers, method: data ? 'POST' : 'GET', data })
		assert.ok([200, 201].includes(response.status()), `${path} HTTP ${response.status()}`)
		return response.json()
	}
	const main = await call(chats, { title: 'Mixed permissions conversation' })
	const second = await call(chats, { title: 'Independent read conversation' })
	const note = await call(api + '/notes', {
		title: 'Route survey',
		content: 'An unchanged synthetic route survey.',
	})
	const space = await call(api + '/compass/spaces', { title: 'Mixed scope library' })
	const project = await call(api + '/projects', { title: 'Authorized scope project' })
	const excluded = await call(api + '/projects', { title: 'Outside the selected scope' })
	const entries = `${api}/compass/spaces/${space.id}/entries`
	const notes = `${api}/notes/${note.id}`
	const prefs = api + '/ai/preferences'
	const editorBase = {
		connection_id: 'arona-fixture',
		search_mode: 'off',
		allow_delete: false,
		max_rounds: 16,
		max_operations: 18,
		timeout_seconds: 45,
	}
	const mixed = { notes: 'read', compass: 'write', project_tasks: 'off' }
	const tasks = { notes: 'off', compass: 'off', project_tasks: 'write' }
	const taskScope = Object.assign({}, editorBase, {
		mode: 'write',
		approval: 'review',
		tool_modules: tasks,
		write_project_ids: [project.id],
	})
	const profiles = [
		{
			id: 'custom-mixed',
			name: 'Write Compass, read notes',
			options: { ...editorBase, mode: 'write', approval: 'review', tool_modules: mixed },
		},
		{ id: 'custom-reviewed', name: 'Review project changes', options: taskScope },
		{ id: 'custom-unattended', name: 'Run in the selected project', options: taskScope },
		{
			id: 'custom-only-read',
			name: 'Read project without changing it',
			options: { ...taskScope, mode: 'read', approval: 'unattended' },
		},
	]
	await call(prefs, { revision: (await call(prefs)).revision, default_profile: 'ask', profiles })
	for (const url of [chats + '/' + main.id, notes, entries]) {
		assert.ok([403, 404].includes((await outsider.request.get(url, { headers: otherHeaders })).status()))
	}
	const input = page.locator('.ar-composer textarea')
	const form = page.locator('input[autocomplete=username]')
	const setup = async () => {
		await form.or(input).waitFor()
		if (await form.isVisible()) {
			await form.fill(users[0].username)
			await page.locator('#password').fill(users[0].password)
			await page.locator('button[type=submit]').click()
		}
		await expect(input).toBeVisible()
	}
	const model = page.getByRole('dialog', { name: 'Profile and model', exact: true })
	const config = async () => {
		await page.getByRole('button', { name: 'Choose profile and model' }).click()
		await expect(model).toBeVisible()
		return model.getByRole('combobox', { name: 'Profile', exact: true })
	}
	const select = async (id) => {
		await (await config()).selectOption(id)
		await model.getByRole('button', { name: 'Close', exact: true }).click()
	}
	const choose = async (chat, ready = input) => {
		await page.getByRole('button', { name: 'Conversation history', exact: true }).click()
		await page.locator(`.ar-entry a[href*="${chat.id}"]`).click()
		await expect(page).toHaveURL(base + '/ai?chat=' + chat.id)
		await expect(ready).toBeVisible()
	}
	const saved = (chat = main) => call(chats + '/' + chat.id)
	const last = async (chat = main) => (await saved(chat)).turns?.at(-1)
	const projectTasks = async (item) => (await call(`${api}/projects/${item.id}/tasks`)).items ?? []
	const send = async (kind, dest = project) => {
		stages.push(kind)
		await input.fill(
			`Scope ${kind} note ${note.id} revision ${note.revision} space ${space.id} project ${dest.id}.`,
		)
		const posted = page.waitForResponse(
			(response) =>
				response.request().method() === 'POST' && new URL(response.url()).pathname.endsWith('/messages'),
		)
		await page.getByRole('button', { name: 'Send', exact: true }).click()
		assert.ok([200, 201, 202].includes((await posted).status()))
	}
	const completed = async (kind, chat = main) => {
		await expect.poll(async () => (await last(chat))?.status).toBe('completed')
		await expect(page.getByText(`The ${kind} scope check finished.`, { exact: true })).toBeVisible()
		return last(chat)
	}
	const review = page.getByRole('dialog', { name: 'Review changes', exact: true })
	const reviewButton = page.getByRole('button', { name: 'Review changes', exact: true })
	await page.goto(base + '/ai?chat=' + main.id)
	await setup()

	// Persist the explicit option using the real editor, without changing the account default.
	await config()
	await model.locator('[data-scenarios]').click()
	const editor = page.getByRole('dialog', { name: 'Scenarios and preferences' })
	await editor.locator('[data-scenario]').selectOption('custom-unattended')
	await editor.getByRole('combobox', { name: 'Review policy' }).selectOption('unattended')
	await expect(
		editor.getByText('Allowed actions run immediately within account and project permissions.'),
	).toBeVisible()
	const wrote = page.waitForResponse(
		(response) => new URL(response.url()).pathname === prefs && response.request().method() === 'POST',
	)
	await editor.locator('[data-update]').click()
	assert.equal((await wrote).status(), 200)
	const savedProfiles = await call(prefs)
	assert.equal(savedProfiles.default_profile, 'ask')
	assert.equal(
		savedProfiles.profiles.find((item) => item.id === 'custom-unattended').options.approval,
		'unattended',
	)
	await editor.getByRole('button', { name: 'Close', exact: true }).last().click()
	await expect(editor).toHaveCount(0)

	await select('custom-mixed')
	await send('mixed')
	await reviewButton.click()
	const pendingMixed = await last()
	assert.equal(pendingMixed.status, 'awaiting_approval')
	assert.equal(pendingMixed.result.pending.tool, 'create_compass_entry')
	assert.equal(pendingMixed.result.configuration.approval, 'review')
	assert.equal((await call(entries)).total, 0)
	assert.equal((await call(notes)).content, note.content)
	assert.equal((await projectTasks(project)).length, 0)
	await page.screenshot({ path: join(evidence, 'mixed-compass-review-390.png') })
	await review.getByRole('button', { name: 'Approve', exact: true }).click()
	const mixedTurn = await completed('mixed')
	assert.equal(mixedTurn.result.operations.filter((row) => row.verified === true).length, 1)
	assert.equal((await call(entries)).total, 1)
	assert.equal((await call(notes)).revision, note.revision)
	assert.equal((await projectTasks(project)).length, 0)

	await select('custom-reviewed')
	await send('reviewed')
	await expect(reviewButton).toBeVisible()
	const reviewed = await last()
	assert.equal(reviewed.result.pending.tool, 'create_task')
	assert.equal(reviewed.result.configuration.approval, 'review')
	assert.equal((await projectTasks(project)).length, 0)
	await choose(second)
	const choice = await config()
	await expect(choice).toHaveValue('ask')
	await choice.selectOption('custom-unattended')
	await model.getByRole('button', { name: 'Close', exact: true }).click()
	await input.fill('Draft scoped only to the second conversation')
	await choose(main, reviewButton)
	assert.equal((await last()).result.pending.id, reviewed.result.pending.id)
	assert.equal((await last()).result.configuration.approval, 'review')
	await reviewButton.click()
	await review.getByRole('button', { name: 'Reject', exact: true }).click()
	await completed('reviewed')
	assert.equal((await projectTasks(project)).length, 0)

	await expect(await config()).toHaveValue('custom-reviewed')
	await model.getByRole('button', { name: 'Close', exact: true }).click()
	await select('custom-unattended')
	await send('unattended')
	const written = await completed('unattended')
	await expect(reviewButton).toHaveCount(0)
	assert.equal(written.result.configuration.approval, 'unattended')
	assert.equal(written.result.operations.filter((row) => row.verified === true).length, 1)
	assert.deepEqual(
		(await projectTasks(project)).map((row) => row.title),
		['Task from unattended scope'],
	)
	await send('blocked', excluded)
	await completed('blocked')
	assert.equal((await projectTasks(excluded)).length, 0)
	assert.equal((await projectTasks(project)).length, 1)

	await choose(second)
	await expect(input).toHaveValue('Draft scoped only to the second conversation')
	await expect(await config()).toHaveValue('custom-unattended')
	await model.getByRole('button', { name: 'Close', exact: true }).click()
	await select('custom-only-read')
	await send('read')
	const read = await completed('read', second)
	assert.equal(read.result.configuration.mode, 'read')
	assert.equal((await projectTasks(project)).length, 1)

	await choose(main)
	await expect(await config()).toHaveValue('custom-unattended')
	await model.getByRole('button', { name: 'Close', exact: true }).click()
	page.once('dialog', (confirmation) => confirmation.accept())
	await page.reload()
	await setup()
	await expect(await config()).toHaveValue('ask')
	assert.equal((await last()).result.configuration.approval, 'unattended')
	assert.equal((await call(prefs)).default_profile, 'ask')
	await model.getByRole('button', { name: 'Close', exact: true }).click()
	assert.deepEqual(
		policies.map(({ mode, approval }) => [mode, approval]),
		[
			['write', 'review'],
			['write', 'review'],
			['write', 'unattended'],
			['write', 'unattended'],
			['read', 'unattended'],
		],
	)
	assert.deepEqual(
		policies.map((row) => row.tool_modules),
		[mixed, tasks, tasks, tasks, tasks],
	)
	assert.deepEqual(
		policies.slice(1).map((row) => row.write_project_ids),
		[[project.id], [project.id], [project.id], [project.id]],
	)
	assert.deepEqual(usedReviews, ['approve', 'reject'])
	assert.ok(streams.length > 0)
	assert.deepEqual(problems, [])
	assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false)
	await page.screenshot({ path: join(evidence, 'scope-results-390.png') })
	console.log(
		'PASS actual Rust mixed tool discovery and enforcement, distinct approval policies, scoped writes, separate chats, safe account default',
		390,
	)
} catch (error) {
	await page.screenshot({ path: join(evidence, 'scope-failure.png') }).catch(() => {})
	console.error('Scope stages', stages, 'review decisions', usedReviews)
	throw error
} finally {
	await context.close()
	await outsider.close()
	await browser.close()
}
