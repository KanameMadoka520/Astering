import assert from 'node:assert/strict'
import { join } from 'node:path'
import { expect } from '@playwright/test'
import {
	api,
	base,
	browser,
	chats,
	english,
	evidence,
	login,
	model,
	sameOrigin,
	users,
} from './arona-flow-lab.mjs'

const options = {
	connection_id: 'fixture',
	mode: 'write',
	approval: 'review',
	max_rounds: 9,
	max_operations: 8,
	timeout_seconds: 30,
	tool_modules: { notes: 'off', compass: 'off', project_tasks: 'off' },
}
const first = { id: 'custom-field-plan-a', name: 'Field plan', options: { ...options, max_rounds: 6 } }
const second = { id: 'custom-field-plan-b', name: 'Field plan', options }

async function journey(width, user, other) {
	const context = await browser.newContext({
		baseURL: base,
		viewport: { width, height: 900 },
		locale: 'en',
		serviceWorkers: 'block',
	})
	const outsider = await browser.newContext({ baseURL: base })
	const page = await context.newPage()
	const issues = []
	page.on('pageerror', (error) => issues.push(error.name))
	await sameOrigin(context, issues)
	await english(page, user.uid)
	try {
		const headers = await login(context, user)
		const otherHeaders = await login(outsider, other)
		await model(context, headers)
		const preferences = api + '/ai/preferences'
		const read = async () => {
			const result = await context.request.get(preferences, { headers })
			assert.equal(result.status(), 200)
			return result.json()
		}
		const write = async (revision, default_profile, profiles) => {
			const response = await context.request.post(preferences, {
				headers,
				data: { revision, default_profile, profiles },
			})
			assert.equal(response.status(), 200)
			return response.json()
		}
		const saved = await write((await read()).revision, 'ask', [first, second])
		const opened = await context.request.post(chats, { headers, data: { title: 'Field plan consumption' } })
		assert.equal(opened.status(), 201)
		const chat = await opened.json()
		await page.goto(base + '/ai?chat=' + chat.id, { waitUntil: 'domcontentloaded' })
		const launcher = page.getByRole('button', { name: 'Choose profile and model' })
		const loginForm = page.locator('input[autocomplete=username]')
		await loginForm.or(launcher).waitFor()
		if (await loginForm.isVisible()) {
			await loginForm.fill(user.username)
			await page.locator('#password').fill(user.password)
			await page.locator('button[type=submit]').click()
		}

		const dialog = page.getByRole('dialog', { name: 'Scenarios and preferences', exact: true })
		const open = async () => {
			await launcher.click()
			await page.getByRole('button', { name: 'Scenarios, permissions and preferences…' }).click()
			await expect(dialog.locator('[data-scenario]')).toBeVisible()
		}
		const profile = dialog.locator('[data-scenario]')
		const update = dialog.getByRole('button', { name: 'Update', exact: true })
		const rounds = dialog.locator('[data-budget=max_rounds]')
		const notes = dialog.getByRole('combobox', { name: 'Notes', exact: true })
		const compass = dialog.getByRole('combobox', { name: 'Compass', exact: true })
		const projects = dialog.getByRole('combobox', { name: 'Projects & tasks', exact: true })
		const review = dialog.getByRole('combobox', { name: 'Review policy' })
		await open()
		await expect(profile).toHaveValue('ask')
		await expect(notes).toHaveValue('off')
		await expect(compass).toHaveValue('off')
		await profile.selectOption(second.id)
		await expect(rounds).toHaveValue('9')
		const applyFields = async () => {
			await projects.selectOption('off')
			await notes.selectOption('read')
			await compass.selectOption('write')
			await rounds.fill('24')
		}
		await applyFields()
		await review.selectOption('unattended')
		await expect(
			dialog.getByText('Allowed actions run immediately within account and project permissions.'),
		).toBeVisible()
		await review.selectOption('review')
		await expect(profile).toHaveValue(second.id)
		let attempts = 0
		await page.route(base + preferences, async (route) => {
			if (route.request().method() !== 'POST') return route.fallback()
			attempts++
			if (attempts === 1) return route.fulfill({ status: 503 })
			if (attempts === 2)
				await write(saved.revision, 'ask', [{ ...first, name: 'Other window edit' }, second])
			return route.continue()
		})
		await update.click()
		await expect(dialog.getByRole('alert')).toHaveText('Save not confirmed. Your edits are still here.')
		await expect(rounds).toHaveValue('24')
		await expect(compass).toHaveValue('write')
		await update.click()
		await expect(dialog.getByRole('alert')).toHaveText(
			'Preferences changed elsewhere. Keep a copy of your edits before reloading.',
		)
		await expect(update).toBeDisabled()
		await expect(profile).toHaveValue(second.id)
		await expect(rounds).toHaveValue('24')
		assert.equal((await read()).profiles.find((item) => item.id === second.id).options.max_rounds, 9)
		page.once('dialog', (confirmation) => confirmation.accept())
		await dialog.getByRole('button', { name: 'Reload', exact: true }).click()
		await expect(profile).toHaveValue(second.id)
		await expect(rounds).toHaveValue('9')
		await expect(profile.locator('option[value="' + first.id + '"]')).toHaveText('Other window edit')
		await applyFields()
		await update.click()
		await expect(dialog.getByText('Saved. Also available in voice control.')).toBeVisible()
		await expect(profile).toHaveValue(second.id)
		await dialog.getByRole('button', { name: 'Make default', exact: true }).click()
		await expect(dialog.getByText('Default updated.')).toBeVisible()
		const savedAgain = await read()
		assert.equal(savedAgain.default_profile, second.id)
		assert.equal(savedAgain.profiles.find((item) => item.id === first.id).name, 'Other window edit')
		assert.equal(savedAgain.profiles.find((item) => item.id === first.id).options.max_rounds, 6)
		const target = savedAgain.profiles.find((item) => item.id === second.id)
		assert.equal(target.options.max_rounds, 24)
		assert.deepEqual(target.options.tool_modules, { project_tasks: 'off', compass: 'write', notes: 'read', wellness: 'off' })
		await dialog.getByRole('button', { name: 'Use for this chat' }).click()
		await expect(dialog).toHaveCount(0)

		await page.reload({ waitUntil: 'domcontentloaded' })
		await open()
		await expect(profile).toHaveValue(second.id)
		await expect(notes).toHaveValue('read')
		await expect(compass).toHaveValue('write')
		await expect(projects).toHaveValue('off')
		await expect(rounds).toHaveValue('24')
		await dialog.getByText('Inspect instructions and tools', { exact: true }).click()
		const definitions = dialog.locator('[data-prompt] pre').last()
		await expect(definitions).toContainText('create_compass_entry')
		await expect(definitions).toContainText('get_note')
		await expect(definitions).not.toContainText('create_note')
		await expect(definitions).not.toContainText('create_task')
		await expect(definitions).not.toContainText('delete_note')
		await page.screenshot({ path: join(evidence, `profiles-${width}.png`) })
		assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true)
		await dialog.getByRole('button', { name: 'Use for this chat' }).click()
		await page
			.getByRole('textbox', { name: 'Message Arona' })
			.fill('Use the selected capabilities within this fixture.')
		const sent = page.waitForRequest(base + chats + '/' + chat.id + '/messages')
		await page.getByRole('button', { name: 'Send', exact: true }).click()
		const request = (await sent).postDataJSON()
		assert.equal(request.approval, 'review')
		assert.equal(request.mode, 'write')
		assert.equal(request.max_rounds, 24)
		assert.deepEqual(request.tool_modules, target.options.tool_modules)
		const details = async () => (await context.request.get(chats + '/' + chat.id, { headers })).json()
		await expect.poll(async () => (await details()).turns.at(-1)?.status).toBe('failed')
		assert.equal((await details()).turns.at(-1).result.actions?.length ?? 0, 0)
		const unrelated = await outsider.request.get(preferences, { headers: otherHeaders })
		assert.equal(unrelated.status(), 200)
		assert.equal((await unrelated.json()).profiles.length, 0)
		assert.equal(attempts, 4)
		assert.deepEqual(issues, [])
		console.log(
			'PASS profile targeting, stale save, confirmed capabilities, and real request with isolated model refusal',
			width,
		)
	} catch (error) {
		await page.screenshot({ path: join(evidence, `profiles-failure-${width}.png`) })
		throw error
	} finally {
		await context.close()
		await outsider.close()
	}
}

try {
	await journey(1440, users[0], users[2])
	await journey(390, users[1], users[2])
} finally {
	await browser.close()
}
