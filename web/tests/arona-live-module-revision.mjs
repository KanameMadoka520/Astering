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

const expect = baseExpect.configure({ timeout: 12000 })
const mobile = engine === 'webkit'
const direct = process.env.ARONA_MODULE_DRIFT === '1'
const context = await browser.newContext({
	baseURL: base,
	locale: 'en',
	viewport: { width: mobile ? 390 : 1440, height: 900 },
	isMobile: mobile,
	hasTouch: mobile,
	serviceWorkers: 'block',
})
const main = await context.newPage()
const second = await context.newPage()
const issues = []
const stages = []
const preferences = api + '/ai/preferences'
const wide = { project_tasks: 'write', notes: 'read', compass: 'write' }
const selectedModules = direct ? { project_tasks: 'read', notes: 'read', compass: 'read' } : wide
const narrow = { ...wide, project_tasks: 'off' }
const closed = { project_tasks: 'off', notes: 'off', compass: 'off' }
const scenario = 'custom-module-revision'
const form = (page) => page.locator('input[autocomplete=username]')
const field = (page) => page.locator('.ar-composer textarea')
const editor = (page) => page.getByRole('dialog', { name: 'Scenarios and preferences', exact: true })
const config = (page) => page.getByRole('dialog', { name: 'Profile and model', exact: true })
const module = (page, name) => editor(page).locator(`[data-module="${name}"]`)
const button = (parent, name) => parent.getByRole('button', { name, exact: true })

for (const page of [main, second]) {
	page.setDefaultTimeout(12000)
	page.on('pageerror', (error) => issues.push(error.name))
	await english(page, users[0].uid)
}
await sameOrigin(context, issues)

try {
	const headers = await login(context, users[0])
	async function call(path, body) {
		const response = await context.request.fetch(path, { headers, method: body ? 'POST' : 'GET', data: body })
		assert.ok([200, 201].includes(response.status()), `${path} HTTP ${response.status()}`)
		return response.json()
	}
	const project = await call(`${api}/projects`, { title: 'Module scope fixture' })
	const note = await call(`${api}/notes`, {
		title: 'Scope ledger',
		content: 'An unchanged synthetic route survey.',
	})
	const space = await call(`${api}/compass/spaces`, { title: 'Module scope library' })
	const original = {
		id: scenario,
		name: 'Project and Compass changes',
		options: {
			connection_id: 'arona-fixture',
			mode: direct ? 'read' : 'write',
			approval: 'review',
			search_mode: 'off',
			max_rounds: 16,
			max_operations: 18,
			timeout_seconds: 45,
			tool_modules: selectedModules,
			write_project_ids: [project.id],
		},
	}
	const before = await call(preferences, {
		revision: (await call(preferences)).revision,
		default_profile: direct ? scenario : 'ask',
		profiles: [original],
	})
	const oldChat = await call(chats, { title: 'First module conversation' })
	const nextChat = await call(chats, { title: 'Second module conversation' })
	async function enter(page, chat) {
		await page.goto(`${base}/ai?chat=${chat.id}`)
		await form(page).or(field(page)).first().waitFor()
		if (await form(page).isVisible()) {
			await form(page).fill(users[0].username)
			await page.locator('#password').fill(users[0].password)
			await page.locator('button[type=submit]').click()
		}
		await expect(field(page)).toBeVisible()
	}
	async function showScenarios(page) {
		await button(page, 'Choose profile and model').click()
		await config(page).locator('[data-scenarios]').click()
	}
	async function open(page) {
		await showScenarios(page)
		await editor(page).locator('[data-scenario]').selectOption(scenario)
		for (const [name, value] of Object.entries(selectedModules))
			await expect(module(page, name)).toHaveValue(value)
	}
	async function apply(page) {
		await editor(page).locator('[data-apply]').click()
		await button(config(page), 'Close').click()
	}
	const nextSave = (page) =>
		page.waitForResponse(
			(response) =>
				new URL(response.url()).pathname === preferences && response.request().method() === 'POST',
		)
	const detail = `${chats}/${oldChat.id}`
	const requestText = (kind) =>
		`Scope ${kind} note ${note.id} revision ${note.revision} space ${space.id} project ${project.id}.`

	async function applyWithStaleRevision() {
		stages.push('apply a temporary scope while its original template is still current')
		await enter(main, oldChat)
		await open(main)
		await module(main, 'project_tasks').selectOption('off')
		await apply(main)
		await expect(main.locator('[data-profile-restricted]')).toHaveCount(0)
		await expect
			.poll(() =>
				main.evaluate((id) => {
					const entry = JSON.parse(sessionStorage.getItem('astering.arona.profile.v1') ?? '{}')
					return entry.chats?.[id]
				}, oldChat.id),
			)
			.toBe(false)
		await enter(second, nextChat)
		await open(second)
		for (const name of Object.keys(closed)) await module(second, name).selectOption('off')
		const revised = nextSave(second)
		await editor(second).locator('[data-update]').click()
		assert.equal((await revised).status(), 200)
		const updated = await call(preferences)
		assert.deepEqual(updated.profiles.find((item) => item.id === scenario).options.tool_modules, closed)

		stages.push('send with stale access, then continue with chat-only using the retained draft')
		const name = `${detail}/messages`
		const posted = main.waitForResponse(
			(response) => new URL(response.url()).pathname === name && response.request().method() === 'POST',
		)
		await field(main).fill(requestText('drift'))
		await button(main, 'Send').click()
		assert.equal((await posted).status(), 409)
		assert.equal((await call(detail)).turns?.length ?? 0, 0)
		await expect(field(main)).toHaveValue(requestText('drift'))
		await expect(main.locator('[data-profile-restricted]')).toContainText(
			'Workspace tools and web search are disabled.',
		)
		await main.screenshot({ path: join(evidence, 'module-stale-chat-only.png') })
		await button(main, 'Send').click()
		await expect(main.getByText('The drift scope check finished.', { exact: true })).toBeVisible()
		const { turns } = await call(detail)
		assert.equal(turns.length, 1)
		assert.deepEqual(turns[0].result.configuration.tool_modules, closed)
		assert.equal(turns[0].result.configuration.search_mode, 'off')
		assert.equal((await call(`${api}/compass/spaces/${space.id}/entries`)).total, 0)
		assert.equal((await call(`${api}/notes/${note.id}`)).revision, note.revision)
	}

	async function updateFromTheCurrentRevision() {
		await enter(main, oldChat)
		await field(main).fill('Keep the original current conversation draft.')
		await open(main)
		const unsavedName = 'Unconfirmed edit in the first tab'
		const name = editor(main).locator('[data-profile-name]')
		await name.fill(unsavedName)
		await enter(second, nextChat)
		await field(second).fill('An independent draft in the second conversation.')
		await open(second)

		stages.push('turn projects off while preserving Compass write and note read')
		await module(second, 'project_tasks').selectOption('off')
		await expect(module(second, 'compass')).toHaveValue('write')
		await expect(module(second, 'notes')).toHaveValue('read')
		const accepted = nextSave(second)
		await editor(second).locator('[data-update]').click()
		assert.equal((await accepted).status(), 200)
		const current = await call(preferences)
		assert.ok(current.revision > before.revision)
		assert.deepEqual(current.profiles.find((item) => item.id === scenario).options.tool_modules, narrow)
		const defaultName = 'Compass writes and note reading'
		await editor(second).locator('[data-profile-name]').fill(defaultName)
		const created = nextSave(second)
		await editor(second).locator('[data-create]').click()
		assert.equal((await created).status(), 200)
		const defaultScenario = (await call(preferences)).profiles.find((item) => item.name === defaultName)
		assert.ok(defaultScenario && defaultScenario.id !== scenario)
		const savedDefault = nextSave(second)
		await editor(second).locator('[data-default]').click()
		assert.equal((await savedDefault).status(), 200)
		const afterDefault = await call(preferences)
		assert.equal(afterDefault.default_profile, defaultScenario.id)
		assert.deepEqual(
			afterDefault.profiles.find((item) => item.id === defaultScenario.id).options.tool_modules,
			narrow,
		)
		await apply(second)
		await expect(field(second)).toHaveValue('An independent draft in the second conversation.')
		assert.equal(await second.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true)

		stages.push('reject the first tab stale update and prevent applying its old tool options')
		const conflicted = nextSave(main)
		await editor(main).locator('[data-update]').click()
		assert.equal((await conflicted).status(), 409)
		await expect(editor(main).getByText(/Preferences changed elsewhere/)).toBeVisible()
		await expect(name).toHaveValue(unsavedName)
		await expect(module(main, 'project_tasks')).toHaveValue('write')
		await expect(editor(main).locator('[data-apply]')).toBeDisabled()
		await main.screenshot({ path: join(evidence, 'module-old-revision.png') })
		main.once('dialog', (confirmation) => confirmation.dismiss())
		await button(editor(main), 'Reload').click()
		await expect(name).toHaveValue(unsavedName)
		await expect(editor(main).locator('[data-apply]')).toBeDisabled()
		main.once('dialog', (confirmation) => confirmation.accept())
		await button(editor(main), 'Reload').click()
		await expect(module(main, 'project_tasks')).toHaveValue('off')
		await expect(module(main, 'compass')).toHaveValue('write')
		await expect(module(main, 'notes')).toHaveValue('read')
		await apply(main)
		await expect(field(main)).toHaveValue('Keep the original current conversation draft.')

		stages.push('apply current scope and verify the actual workspace calls')
		await field(main).fill(requestText('mixed'))
		await button(main, 'Send').click()
		const reviewButton = button(main, 'Review changes')
		await reviewButton.click()
		const turn = (await call(detail)).turns?.at(-1)
		assert.deepEqual(turn.result.configuration.tool_modules, narrow)
		assert.equal(turn.result.pending.tool, 'create_compass_entry')
		const review = main.getByRole('dialog', { name: 'Review changes', exact: true })
		await button(review, 'Approve').click()
		await expect(main.getByText('The mixed scope check finished.', { exact: true })).toBeVisible()
		assert.equal((await call(`${api}/compass/spaces/${space.id}/entries`)).total, 1)
		assert.equal((await call(`${api}/notes/${note.id}`)).revision, note.revision)
		assert.equal(((await call(`${api}/projects/${project.id}/tasks`)).items ?? []).length, 0)
		assert.equal((await call(`${chats}/${nextChat.id}`)).turns?.length ?? 0, 0)
		await expect(field(second)).toHaveValue('An independent draft in the second conversation.')

		stages.push('load the saved default after wiping storage, without applying a tab-specific profile')
		const fresh = await context.newPage()
		fresh.on('pageerror', (error) => issues.push(error.name))
		await enter(fresh, nextChat)
		await fresh.evaluate(() => sessionStorage.clear())
		await fresh.reload()
		await expect(field(fresh)).toHaveValue('')
		await showScenarios(fresh)
		await expect(editor(fresh).locator('[data-scenario]')).toHaveValue(defaultScenario.id)
		await expect(editor(fresh).locator('[data-default]')).toBeDisabled()
		for (const [name, value] of Object.entries(narrow)) await expect(module(fresh, name)).toHaveValue(value)
		assert.deepEqual((await call(`${chats}/${nextChat.id}`)).turns, [])
		await fresh.screenshot({ path: join(evidence, 'module-authoritative-default.png') })
		await fresh.close()
	}

	if (direct) await applyWithStaleRevision()
	else await updateFromTheCurrentRevision()
	assert.deepEqual(issues, [])
	console.log(
		'PASS expired tool scope with actual guarded workspace tools',
		direct ? 'temporary selection' : 'editor conflict',
		engine,
	)
} catch (error) {
	console.log('Tool module revision stages:', stages)
	await main.screenshot({ path: join(evidence, 'module-revision-failure.png') }).catch(() => {})
	throw error
} finally {
	await context.close()
	await browser.close()
}
