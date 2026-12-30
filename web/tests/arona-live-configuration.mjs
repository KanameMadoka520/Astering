import assert from 'node:assert/strict'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { expect as baseExpect } from '@playwright/test'
import { api, base, browser, chats, engine, english, evidence, login, sameOrigin, users } from './arona-flow-lab.mjs'

const expect = baseExpect.configure({ timeout: 10000 })
const mode = process.env.ARONA_PRIVATE_MODE
assert.ok(mode?.endsWith('/peer/mode'))
const mobile = engine === 'webkit'
const width = mobile ? 390 : 1440
const context = await browser.newContext({
	baseURL: base,
	locale: 'en',
	viewport: { width, height: 900 },
	isMobile: mobile,
	hasTouch: mobile,
	serviceWorkers: 'block',
})
const page = await context.newPage()
page.setDefaultTimeout(10000)
const issues = []
const phases = []
page.on('pageerror', (error) => issues.push(error.name))
await sameOrigin(context, issues)
await english(page, users[0].uid)

try {
	const headers = await login(context, users[0])
	const settings = await context.request.get(`${api}/ai/settings`, { headers })
	assert.equal(settings.status(), 200)
	assert.ok((await settings.json()).connections.some(({ id }) => id === 'arona-alternate'))
	const prepared = await context.request.post(chats, { headers, data: { title: 'Configuration fixtures' } })
	assert.equal(prepared.status(), 201)
	const { id } = await prepared.json()
	const nearby = await context.request.post(chats, { headers, data: { title: 'Separate draft fixture' } })
	assert.equal(nearby.status(), 201)
	const other = (await nearby.json()).id
	await page.goto(base + '/ai?chat=' + id)
	const loginForm = page.locator('input[autocomplete=username]')
	const input = page.locator('.ar-composer textarea')
	await loginForm.or(input).first().waitFor()
	if (await loginForm.isVisible()) {
		await loginForm.fill(users[0].username)
		await page.locator('#password').fill(users[0].password)
		await page.locator('button[type=submit]').click()
	}
	const message = 'Confirm the composed runtime configuration.'
	const hold = 'The private ledger catalogue is ready.'
	const reply = 'The composed model and tool scope were applied.'
	const trigger = page.getByRole('button', { name: 'Choose profile and model' })
	const config = page.getByRole('dialog', { name: 'Profile and model', exact: true })
	const scenarios = page.getByRole('dialog', { name: 'Scenarios and preferences', exact: true })
	const menu = config.getByRole('button', { name: /External tools/ })
	const ledger = config.getByRole('checkbox', { name: 'Fixture ledger · Read only', exact: true })
	const preferences = config.getByRole('button', { name: 'Scenarios, permissions and preferences…', exact: true })
	const model = config.locator('select').filter({ has: page.locator('option[value=arona-alternate]') })
	const run = async () => {
		const response = await context.request.get(`${chats}/${id}`, { headers })
		assert.equal(response.status(), 200)
		return (await response.json()).turns[0]
	}
	await input.fill(message)
	const field = await input.elementHandle()
	let submissions = 0
	page.on('request', (request) => {
		const path = new URL(request.url()).pathname
		if (path.startsWith(chats + '/') && path.endsWith('/messages') && request.method() === 'POST') submissions++
	})

	phases.push('pick another model and dismiss only the expanded MCP picker with Escape')
	await trigger.click()
	const preset = config.getByRole('combobox', { name: 'Profile', exact: true })
	await expect(preset).toHaveValue('full')
	await preset.selectOption('ask')
	await expect(config.locator('[data-delegate]')).not.toBeChecked()
	await model.selectOption('arona-alternate')
	await menu.click()
	await ledger.check()
	await ledger.focus()
	await page.keyboard.press('Escape')
	await expect(config).toBeVisible()
	await expect(ledger).toBeHidden()
	await expect(menu).toBeFocused()
	await expect(menu).toHaveAttribute('aria-expanded', 'false')
	await menu.click()
	await expect(ledger).toBeChecked()
	await menu.click()

	phases.push('apply narrowed module choices and return focus to the previous level')
	await preferences.click()
	await expect(scenarios).toBeVisible()
	await scenarios.getByRole('button', { name: 'Allow changes', exact: true }).click()
	await scenarios.getByRole('combobox', { name: 'Review policy', exact: true }).selectOption('review')
	await scenarios.locator('[data-module=project_tasks]').selectOption('read')
	await scenarios.locator('[data-module=compass]').selectOption('read')
	await expect(scenarios.locator('[data-module=notes]')).toHaveValue('off')
	assert.equal(submissions, 0)
	await scenarios.getByRole('button', { name: 'Use for this chat', exact: true }).click()
	await expect(scenarios).toBeHidden()
	await expect(config).toBeVisible()
	await expect(preferences).toBeFocused()
	await expect(model).toHaveValue('arona-alternate')
	await menu.click()
	await expect(ledger).toBeChecked()
	await menu.click()
	await page.screenshot({ path: join(evidence, 'configuration-before-send.png') })
	await config.getByRole('button', { name: 'Done', exact: true }).click()
	await expect(trigger).toBeFocused()
	await expect(input).toHaveValue(message)
	assert.ok(await field.evaluate((node) => node.isConnected && node === document.querySelector('.ar-composer textarea')))

	phases.push('switch conversations without transferring temporary permissions or either draft')
	async function switchTo(chat) {
		const entry = page.locator(`.ar-entry a[href*="${chat}"]`)
		if (!(await entry.isVisible())) await page.getByRole('button', { name: 'Conversation history', exact: true }).click()
		await entry.click()
		await expect.poll(() => new URL(page.url()).searchParams.get('chat')).toBe(chat)
	}
	await switchTo(other)
	await expect(input).toHaveValue('')
	await input.fill('My separate unsent draft.')
	await trigger.click()
	await expect(preset).toHaveValue('full')
	await expect(model).toHaveValue('arona-fixture')
	await menu.click()
	await expect(ledger).not.toBeChecked()
	await config.getByRole('button', { name: 'Done', exact: true }).click()
	await switchTo(id)
	await expect(input).toHaveValue(message)
	await trigger.click()
	await expect(model).toHaveValue('arona-alternate')
	await menu.click()
	await expect(ledger).toBeChecked()
	await page.keyboard.press('Escape')
	await expect(menu).toBeFocused()
	await page.keyboard.press('Escape')
	await expect(config).toBeHidden()
	await expect(trigger).toBeFocused()
	assert.equal(submissions, 0)

	phases.push('send a single real turn with the visible choices and prevent edits while it runs')
	const submitted = page.waitForResponse((response) => response.url() === `${base}${chats}/${id}/messages`
		&& response.request().method() === 'POST')
	await page.getByRole('button', { name: 'Send', exact: true }).click()
	const response = await submitted
	assert.equal(response.status(), 201)
	const payload = response.request().postDataJSON()
	assert.equal(payload.message, message)
	assert.equal(payload.connection_id, 'arona-alternate')
	assert.equal(payload.mode, 'write')
	assert.equal(payload.approval, 'review')
	assert.notEqual(payload.enable_subagents, true)
	assert.notEqual(payload.allow_delete, true)
	assert.deepEqual(payload.tool_modules, { project_tasks: 'read', compass: 'read', notes: 'off', wellness: 'off' })
	assert.deepEqual(payload.mcp_server_ids, ['arona-layout-remote'])
	await expect(page.getByText(hold, { exact: true })).toBeVisible()
	await expect(page.getByRole('button', { name: 'Stop', exact: true })).toBeVisible()
	await expect(trigger).toHaveCount(0)
	await expect(config).toBeHidden()
	await expect(scenarios).toHaveCount(0)
	assert.equal(submissions, 1)
	await writeFile(mode, 'release-configuration')
	await expect(page.locator('article > .ar-content').getByText(reply, { exact: true })).toBeVisible()
	await expect(trigger).toBeVisible()
	await expect.poll(async () => (await run())?.status).toBe('completed')
	const saved = (await run()).result.configuration
	assert.equal(saved.connection_id, payload.connection_id)
	assert.deepEqual(saved.tool_modules, payload.tool_modules)
	assert.deepEqual(saved.mcp_server_ids, payload.mcp_server_ids)
	await switchTo(other)
	await expect(input).toHaveValue('My separate unsent draft.')
	assert.equal(submissions, 1)
	assert.ok((await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)) <= 1)
	assert.deepEqual(issues, [])
	console.log('PASS model, MCP and permission focus, original draft, and locked real submission', engine, width)
} catch (error) {
	console.log('Configuration stages:', phases)
	await page.screenshot({ path: join(evidence, 'configuration-failure.png') }).catch(() => {})
	throw error
} finally {
	await writeFile(mode, 'release-configuration')
	await context.close()
	await browser.close()
}
