import assert from 'node:assert/strict'
import { join } from 'node:path'
import { expect } from '@playwright/test'
import { api, base, browser, evidence, login, sameOrigin, users } from './arona-flow-lab.mjs'

const context = await browser.newContext({
	baseURL: base,
	viewport: { width: 768, height: 390 },
	serviceWorkers: 'block',
})
const page = await context.newPage()
page.setDefaultTimeout(11000)
const issues = []
try {
	await sameOrigin(context, issues)
	const headers = await login(context, users[0])
	const path = api + '/ai/preferences'
	const current = await context.request.get(path, { headers })
	assert.equal(current.status(), 200)
	const updated = await context.request.post(path, {
		headers,
		data: { revision: (await current.json()).revision ?? 0, default_profile: 'ask', profiles: [] },
	})
	assert.equal(updated.status(), 200)
	await page.addInitScript(
		({ origin, token }) => {
			localStorage.setItem('API_URL', origin)
			localStorage.setItem('token', token)
			Object.assign(window, { API_URL: origin })
		},
		{ origin: base, token: headers.Authorization.slice('Bearer '.length) },
	)
	await page.goto(base + '/ai')
	const composer = page.getByLabel('Your request')
	const reload = page.getByRole('button', { name: 'Reload page', exact: true })
	await composer.or(reload).first().waitFor()
	if (await reload.isVisible()) await reload.click()
	await expect(composer).toBeVisible()
	assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
	await page.screenshot({ path: join(evidence, 'legacy-landscape.png') })
	const trigger = page.locator('.configuration-toggle:visible')
	await trigger.click()
	const config = page.getByRole('dialog', { name: 'Chat configuration', exact: true })
	await expect(config).toBeVisible()
	const tools = page.getByRole('button', { name: 'Tool capabilities', exact: true })
	await tools.click()
	const picker = page.locator('.tool-module-picker')
	const level = (name) => picker.getByRole('combobox', { name, exact: true })
	await expect(level('Projects and tasks')).toHaveValue('read')
	await level('Compass').selectOption('write')
	await level('Projects and tasks').selectOption('off')
	await level('Notes & collaboration').selectOption('read')
	await page.keyboard.press('Escape')
	await expect(picker).toBeHidden()
	await config.getByRole('button', { name: 'Permissions and execution', exact: true }).click()
	const scenarios = page.getByRole('dialog', { name: 'Scenarios & preferences' })
	await scenarios
		.getByLabel('Save a personal template', { exact: true })
		.fill('Legacy isolated browser scope')
	await scenarios.getByRole('button', { name: 'Save as new template', exact: true }).click()
	await scenarios.getByRole('button', { name: 'Make my default', exact: true }).click()
	await scenarios.getByRole('button', { name: 'Use for upcoming messages', exact: true }).click()
	const prefs = await (await context.request.get(path, { headers })).json()
	const saved = prefs.profiles.find((item) => item.name === 'Legacy isolated browser scope')
	assert.equal(prefs.default_profile, saved.id)
	assert.deepEqual(saved.options.tool_modules, { project_tasks: 'off', compass: 'write', notes: 'read', wellness: 'off' })
	await page.evaluate(() => sessionStorage.clear())
	await page.reload()
	await trigger.click()
	await tools.click()
	await expect(level('Projects and tasks')).toHaveValue('off')
	await expect(level('Compass')).toHaveValue('write')
	await expect(level('Notes & collaboration')).toHaveValue('read')
	await page.screenshot({ path: join(evidence, 'legacy-saved-scope.png') })
	await page.keyboard.press('Escape')
	await config.getByRole('button', { name: 'Permissions and execution', exact: true }).click()
	const parallel = scenarios.getByRole('checkbox', { name: /^Parallel subtasks/ })
	const pause = scenarios.getByRole('checkbox', { name: 'Pause when a segment reaches its limit', exact: true })
	const advanced = scenarios.getByText('Advanced execution budget', { exact: true })
	const segmentName = 'Legacy parallel audit'
	await expect(parallel).not.toBeChecked()
	await parallel.check()
	await advanced.click()
	await expect(pause).not.toBeChecked()
	await pause.check()
	await scenarios.getByLabel('Save a personal template', { exact: true }).fill(segmentName)
	await scenarios.getByRole('button', { name: 'Save as new template', exact: true }).click()
	const templates = scenarios.getByLabel('My templates')
	await expect(templates).toContainText(segmentName)
	const preferences = async () => (await context.request.get(path, { headers })).json()
	const configured = await preferences()
	assert.equal(configured.default_profile, saved.id)
	const segment = configured.profiles.find((item) => item.name === segmentName)
	assert.equal(segment.options.enable_subagents, true)
	assert.equal(segment.options.stop_at_segment_limit, true)
	await page.keyboard.press('Escape')
	await expect(scenarios).toBeHidden()
	await page.reload()
	await trigger.click()
	await config.getByRole('button', { name: 'Permissions and execution', exact: true }).click()
	await expect(parallel).not.toBeChecked()
	await templates.selectOption({ label: segmentName })
	await expect(parallel).toBeChecked()
	await advanced.click()
	await expect(pause).toBeChecked()
	await page.screenshot({ path: join(evidence, 'legacy-segment-profile.png') })
	await scenarios.getByRole('button', { name: 'Delete this template' }).click()
	await scenarios.getByRole('button', { name: 'Delete template', exact: true }).click()
	await expect(templates).not.toContainText(segmentName)
	const remaining = await preferences()
	assert.equal(remaining.default_profile, saved.id)
	assert.deepEqual(remaining.profiles.map((item) => item.id), [saved.id])
	assert.deepEqual(issues, [])
	console.log(
		'PASS isolated .81 tool profiles and independent save, reload, and deletion of parallel and segment limits',
	)
} catch (error) {
	await page.screenshot({ path: join(evidence, 'legacy-controls-failure.png') }).catch(() => {})
	throw error
} finally {
	await context.close()
	await browser.close()
}
