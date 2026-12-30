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
	const stable = await call(chats, { title: 'Saved restricted conversation' })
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
	const mixed = { notes: 'read', compass: 'write', project_tasks: 'off', wellness: 'off' }
	const tasks = { notes: 'off', compass: 'off', project_tasks: 'write', wellness: 'off' }
	const closed = { notes: 'off', compass: 'off', project_tasks: 'off', wellness: 'off' }
	const restrictedProfile = {
		id: 'custom-closed',
		name: 'No tools or search',
		options: { ...editorBase, mode: 'read', approval: 'review', tool_modules: closed, max_rounds: 24 },
	}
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
		restrictedProfile,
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
	await expect(model.locator('[data-scenarios]')).toBeFocused()
	await model.getByRole('button', { name: 'Close', exact: true }).click()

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
	const reduced = page.locator('[data-profile-restricted]')
	await expect(reduced).toHaveCount(0)
	await expect(await config()).toHaveValue('custom-unattended')
	await model.getByRole('button', { name: 'Close', exact: true }).click()
	assert.equal((await last()).result.configuration.approval, 'unattended')
	const current = await call(prefs)
	assert.equal(current.default_profile, 'ask')

	stages.push('remove the active saved profile and require a new selection')
	await call(prefs, {
		revision: current.revision,
		default_profile: current.default_profile,
		profiles: current.profiles.filter((item) => item.id !== 'custom-unattended'),
	})
	await page.reload()
	await setup()
	await expect(reduced).toBeVisible()
	await expect(page.locator('.ar-profile strong')).toHaveText('Choose profile')
	const preserved = 'Do not send this draft to a different profile.'
	await input.fill(preserved)
	await expect(page.getByRole('button', { name: 'Send', exact: true })).toBeDisabled()
	assert.equal(policies.length, 5)
	const recoverProfile = reduced.getByRole('button', { name: 'Choose a profile', exact: true })
	const closeProfile = model.getByRole('button', { name: 'Close', exact: true })
	const profileSelector = model.getByRole('combobox', { name: 'Profile', exact: true })
	stages.push('keyboard first open from the missing-profile warning')
	await expect(
		page.locator('dialog.ar-config:not(.ar-operation) select'),
		'restricted config starts unmounted',
	).toHaveCount(0)
	await recoverProfile.press('Enter')
	await expect(profileSelector, 'first keyboard open mounts the profile controls').toBeVisible()
	await expect(closeProfile, 'first keyboard open focuses the native dialog close button').toBeFocused()
	await page.keyboard.press('Escape')
	await expect(model, 'Escape closes the restricted configuration').toBeHidden()
	await expect(
		recoverProfile,
		'Escape restores focus while the warning button is still present',
	).toBeFocused()
	stages.push('choose chat-only explicitly and restore focus after the warning disappears')
	await recoverProfile.press('Enter')
	await expect(profileSelector).toHaveValue('')
	await expect(profileSelector.locator('option[value="custom-unattended"]')).toHaveCount(0)
	await profileSelector.selectOption('chat')
	await expect(profileSelector).toHaveValue('chat')
	await expect(reduced).toHaveCount(0)
	await expect(model.locator('[data-mcp-pick],[data-delegate],[data-search-mode]')).toHaveCount(0)
	await model.getByRole('button', { name: 'Done', exact: true }).press('Enter')
	await expect(model, 'Done closes the configuration after recovery').toBeHidden()
	await expect(
		page.locator('.ar-profile:focus, .ar-composer textarea:focus'),
		'closing after the warning button disappears moves focus to the available profile button or composer',
	).toHaveCount(1)
	await expect(input).toHaveValue(preserved)
	await expect(page.getByRole('button', { name: 'Send', exact: true })).toBeEnabled()
	assert.equal(policies.length, 5)
	await send('reload')
	const afterReload = await completed('reload')
	assert.deepEqual(afterReload.result.configuration.tool_modules, closed)
	assert.equal(afterReload.result.configuration.search_mode, 'off')
	assert.equal(afterReload.result.configuration.allow_delete, false)
	assert.notEqual(afterReload.result.configuration.enable_subagents, true)

	await choose(stable)
	await expect(await config()).toHaveValue('ask')
	await model.locator('[data-scenarios]').click()
	await editor.locator('[data-scenario]').selectOption(restrictedProfile.id)
	await editor.locator('[data-apply]').click()
	await expect(editor).toHaveCount(0)
	await page.reload()
	await setup()
	await expect(await config()).toHaveValue(restrictedProfile.id)
	await expect(reduced).toHaveCount(0)
	await model.getByRole('button', { name: 'Close', exact: true }).click()
	await send('retained')
	const retained = await completed('retained', stable)
	assert.equal(retained.result.configuration.connection_id, 'arona-fixture')
	assert.equal(retained.result.configuration.max_rounds, 24)
	assert.deepEqual(retained.result.configuration.tool_modules, closed)

	stages.push('explicitly isolate a turn before the next saved profile revision')
	await config()
	await profileSelector.selectOption('chat')
	await expect(model.locator('[data-mcp-pick],[data-delegate],[data-search-mode]')).toHaveCount(0)
	await closeProfile.click()
	await send('drift')
	assert.deepEqual((await completed('drift', stable)).result.configuration.tool_modules, closed)
	await select(restrictedProfile.id)
	const beforeDrift = await call(prefs)
	await call(prefs, {
		revision: beforeDrift.revision,
		default_profile: beforeDrift.default_profile,
		profiles: beforeDrift.profiles.map((item) =>
			item.id === restrictedProfile.id
				? { ...item, options: { ...item.options, tool_modules: { ...closed, project_tasks: 'read' } } }
				: item,
		),
	})
	await page.reload()
	await setup()
	stages.push('follow the revised named profile without picking it again')
	await expect(reduced).toHaveCount(0)
	await expect(await config()).toHaveValue(restrictedProfile.id)
	await model.locator('[data-scenarios]').click()
	await expect(editor.locator('[data-scenario]')).toHaveValue(restrictedProfile.id)
	await expect(editor.locator('[data-module=project_tasks]')).toHaveValue('read')
	for (const module of ['notes', 'compass', 'wellness'])
		await expect(editor.locator('[data-module=' + module + ']')).toHaveValue('off')
	await editor.getByRole('button', { name: 'Close', exact: true }).last().click()
	await closeProfile.click()
	await expect(reduced).toHaveCount(0)
	await send('read')
	const latest = (await completed('read', stable)).result.configuration
	assert.equal(latest.max_rounds, 24)
	assert.deepEqual(latest.tool_modules, { ...closed, project_tasks: 'read' })
	assert.deepEqual(
		policies.map(({ mode, approval }) => [mode, approval]),
		[
			['write', 'review'],
			['write', 'review'],
			['write', 'unattended'],
			['write', 'unattended'],
			['read', 'unattended'],
			['read', 'review'],
			['read', 'review'],
			['read', 'review'],
			['read', 'review'],
		],
	)
	assert.deepEqual(
		policies.map((row) => row.tool_modules),
		[mixed, tasks, tasks, tasks, tasks, closed, closed, closed, { ...closed, project_tasks: 'read' }],
	)
	assert.deepEqual(
		policies.slice(1, 5).map((row) => row.write_project_ids),
		[[project.id], [project.id], [project.id], [project.id]],
	)
	assert.deepEqual(usedReviews, ['approve', 'reject'])
	assert.ok(streams.length > 0)
	assert.deepEqual(problems, [])
	assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false)
	await page.screenshot({ path: join(evidence, 'scope-results-390.png') })

	const tabOpened = context.waitForEvent('page')
	await page.evaluate(() => {
		window.open('/user/settings', 'copied-profile-tab')
	})
	const copy = await tabOpened
	await copy.waitForLoadState('domcontentloaded')
	const entry = (page) =>
		page.evaluate((id) => {
			const current = JSON.parse(sessionStorage.getItem('astering.arona.profile.v1') ?? 'null')
			return current?.chats?.[id]?.id ?? null
		}, stable.id)
	await expect.poll(() => entry(copy)).toBe(restrictedProfile.id)
	await copy.getByRole('button', { name: 'Account and display' }).click()
	await copy.getByRole('dialog').getByRole('button', { name: 'Sign out', exact: true }).click()
	await expect(copy.locator('input[autocomplete=username]')).toBeVisible()
	assert.equal(await entry(copy), null)
	await copy.locator('input[autocomplete=username]').fill(users[1].username)
	await copy.locator('#password').fill(users[1].password)
	await copy.getByRole('button', { name: 'Sign in', exact: true }).click()
	await expect(copy.getByRole('button', { name: 'Account and display' })).toBeVisible()
	assert.equal(await entry(copy), null)
	assert.deepEqual(problems, [])
	console.log(
		'PASS real tool scope, approval policies, named profile reload and edits, recovery after deletion, and copied-tab account isolation',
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
