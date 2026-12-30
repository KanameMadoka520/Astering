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
	isMobile: width < 500,
	hasTouch: width < 500,
	serviceWorkers: 'block',
})
const page = await context.newPage()
const errors = []
const button = (parent, name) => parent.getByRole('button', { name, exact: true })
const exercise = 'Use the saved review model.'
const configuration = page.getByRole('dialog', { name: 'Profile and model', exact: true })
const editor = page.getByRole('dialog', { name: 'Scenarios and preferences', exact: true })
const input = page.locator('.ar-composer textarea')
const scenario = editor.getByRole('combobox', { name: 'Scenario', exact: true })
const model = editor.getByRole('combobox', { name: 'Model', exact: true })
const target = 'custom-weekly-target'
const untouched = 'custom-weekly-other'
const alternate = 'arona-saved-review'
page.setDefaultTimeout(13_000)
page.on('pageerror', (error) => errors.push(error.name))

async function open() {
	const trigger = button(page, 'Choose profile and model')
	await expect(trigger).toBeEnabled()
	const options = page.locator('dialog.ar-config:not(.ar-operation)')
	await expect(options.locator('select')).toHaveCount(0)
	await trigger.click()
	await expect(configuration.getByRole('combobox', { name: 'Profile', exact: true })).toBeVisible()
	await expect(button(configuration, 'Close')).toBeFocused()
	await page.keyboard.press('Escape')
	await expect(trigger).toBeFocused()
	await expect(options.locator('[data-scenarios]')).toHaveCount(1)
	await trigger.press('Enter')
	await button(configuration, 'Scenarios, permissions and preferences…').click()
	await expect(scenario).toBeVisible()
}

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
	const preferences = api + '/ai/preferences'
	const opts = {
		mode: 'read',
		approval: 'review',
		search_mode: 'off',
		max_operations: 8,
		timeout_seconds: 45,
		tool_modules: { project_tasks: 'off', compass: 'off', notes: 'off' },
	}
	await call(preferences, {
		revision: (await call(preferences)).revision,
		default_profile: 'ask',
		profiles: [
			{ id: untouched, name: 'Weekly review', options: { ...opts, max_rounds: 6 } },
			{ id: target, name: 'Weekly review', options: { ...opts, max_rounds: 9 } },
		],
	})
	const chat = await call(chats, { title: 'The named scenario' })
	const detail = `${chats}/${chat.id}`
	const url = `${base}/ai?chat=${chat.id}`
	const auth = page.locator('input[autocomplete=username]')
	await page.goto(url)
	await auth.or(input).first().waitFor()
	if (await auth.isVisible()) {
		await auth.fill(users[0].username)
		await page.locator('#password').fill(users[0].password)
		await page.locator('button[type=submit]').click()
	}
	await open()
	await expect(scenario).toHaveValue('ask')
	await expect(scenario.getByRole('option', { name: 'Weekly review', exact: true })).toHaveCount(2)
	await scenario.selectOption(target)
	await expect(model).toHaveValue('')
	await model.selectOption(alternate)
	await expect(scenario).toHaveValue(target)
	const budget = editor.locator('[data-budget=max_rounds]')
	await expect(budget).toHaveValue('9')
	await budget.fill('24')
	await button(editor, 'Update').click()
	await expect(editor.getByText('Saved. Also available in voice control.', { exact: true })).toBeVisible()
	await expect(scenario).toHaveValue(target)
	const recorded = await call(preferences)
	assert.equal(recorded.default_profile, 'ask')
	const saved = recorded.profiles.find((item) => item.id === target)
	const old = recorded.profiles.find((item) => item.id === untouched)
	assert.equal(saved.options.connection_id, alternate)
	assert.equal(saved.options.max_rounds, 24)
	assert.ok(!old.options.connection_id)
	assert.equal(old.options.max_rounds, 6)
	await button(editor, 'Use for this chat').click()
	await expect(editor).toHaveCount(0)
	await page.reload()
	await open()
	await expect(scenario).toHaveValue(target)
	await expect(model).toHaveValue(alternate)
	await expect(budget).toHaveValue('24')
	await page.screenshot({ path: join(evidence, 'scenario-model-after-reload.png') })
	await page.keyboard.press('Escape')
	await expect(editor).toHaveCount(0)
	await button(configuration, 'Done').click()
	await input.fill(exercise)
	const submitted = page.waitForResponse(
		(response) => response.url() === `${base}${detail}/messages` && response.request().method() === 'POST',
	)
	await button(page, 'Send').click()
	const response = await submitted
	assert.equal(response.status(), 201)
	assert.equal(response.request().postDataJSON().connection_id, alternate)
	assert.equal(response.request().postDataJSON().max_rounds, 24)
	await expect(page.getByText('The saved review model answered.', { exact: true })).toBeVisible()
	const turns = (await call(detail)).turns
	assert.equal(turns.length, 1)
	assert.equal(turns[0].result.configuration.connection_id, alternate)
	assert.equal(turns[0].result.configuration.max_rounds, 24)
	assert.deepEqual(errors, [])
	console.log(
		'PASS editing and reloading the same named scenario retained its alternate model and 24-round budget',
		engine,
		width,
	)
} catch (error) {
	await page.screenshot({ path: join(evidence, 'profile-model-failure.png') }).catch(() => {})
	throw error
} finally {
	await browser.close()
}
