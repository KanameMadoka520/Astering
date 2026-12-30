import assert from 'node:assert/strict'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { expect as baseExpect } from '@playwright/test'
import { api, base, browser, chats, engine, english, evidence, login, sameOrigin, users } from './arona-flow-lab.mjs'

const expect = baseExpect.configure({ timeout: 10000 })
const mode = process.env.ARONA_PRIVATE_MODE
assert.ok(mode?.endsWith('/peer/mode'))
const mobile = engine === 'webkit'
const width = mobile ? 320 : 1440
const context = await browser.newContext({
	baseURL: base, locale: 'en', viewport: { width, height: 900 },
	isMobile: mobile, hasTouch: mobile, serviceWorkers: 'block',
})
const outsider = await browser.newContext({ baseURL: base })
const page = await context.newPage()
page.setDefaultTimeout(10000)
const issues = []
const stages = []
page.on('pageerror', (error) => issues.push(error.name))
await sameOrigin(context, issues)
await english(page, users[0].uid)

try {
	const headers = await login(context, users[0])
	const outside = await login(outsider, users[1])
	const made = await context.request.post(chats, { headers, data: { title: 'Saved budget demonstration' } })
	assert.equal(made.status(), 201)
	const chat = await made.json()
	const path = chats + '/' + chat.id
	const preferences = api + '/ai/preferences'
	const read = async (target) => {
		const response = await context.request.get(target, { headers })
		assert.equal(response.status(), 200)
		return response.json()
	}
	const record = () => read(path)
	const status = async () => (await record()).turns.at(-1)?.status
	const send = page.getByRole('button', { name: 'Send', exact: true })
	const input = page.locator('.ar-composer textarea')
	const profile = page.getByRole('dialog', { name: 'Profile and model', exact: true })
	const scenarios = page.getByRole('dialog', { name: 'Scenarios and preferences', exact: true })
	const name = 'Parallel audit'
	const select = scenarios.locator('[data-scenario]')
	const parallel = scenarios.getByRole('checkbox', { name: /Allow parallel subagents/ })
	const pause = scenarios.getByRole('checkbox', { name: 'Pause at segment limits', exact: true })
	const rounds = scenarios.locator('[data-budget=max_rounds]')
	const reopen = async () => {
		await page.getByRole('button', { name: 'Choose profile and model', exact: true }).click()
		await profile.locator('[data-scenarios]').click()
		await expect(select).toBeVisible()
	}
	const responseTo = (target) => page.waitForResponse((response) =>
		response.url() === base + target && response.request().method() === 'POST')
	await page.goto(base + '/ai?chat=' + chat.id)
	const userField = page.locator('input[autocomplete=username]')
	await userField.or(input).first().waitFor()
	if (await userField.isVisible()) {
		await userField.fill(users[0].username)
		await page.locator('#password').fill(users[0].password)
		await page.locator('button[type=submit]').click()
	}

	stages.push('save both switches and an exact budget without applying the scenario')
	const defaultId = (await read(preferences)).default_profile
	assert.equal(defaultId, 'full')
	await page.getByRole('button', { name: 'Choose profile and model' }).click()
	const preset = profile.getByRole('combobox', { name: 'Profile', exact: true })
	await expect(preset).toHaveValue('full')
	await expect(profile.locator('[data-delegate]')).toBeChecked()
	await preset.selectOption('ask')
	await profile.locator('[data-scenarios]').click()
	await expect(select).toHaveValue('ask')
	await expect(parallel).not.toBeChecked()
	await expect(pause).not.toBeChecked()
	await parallel.check()
	await pause.check()
	await rounds.fill('3')
	await scenarios.locator('[data-profile-name]').fill(name)
	const saved = responseTo(preferences)
	await scenarios.locator('[data-create]').click()
	assert.equal((await saved).status(), 200)
	await expect(scenarios.getByRole('status')).toContainText('Saved.')
	const savedPreferences = await read(preferences)
	assert.equal(savedPreferences.default_profile, defaultId)
	const template = savedPreferences.profiles.find((item) => item.name === name)
	assert.ok(template?.id)
	assert.equal(template.options.enable_subagents, true)
	assert.equal(template.options.stop_at_segment_limit, true)
	assert.equal(template.options.max_rounds, 3)
	await page.keyboard.press('Escape')
	await expect(scenarios).toBeHidden()
	await page.reload()
	await reopen()
	await expect(select).toHaveValue('ask')
	await expect(parallel).not.toBeChecked()
	await expect(pause).not.toBeChecked()
	await select.selectOption(template.id)
	await expect(parallel).toBeChecked()
	await expect(pause).toBeChecked()
	await expect(rounds).toHaveValue('3')
	await scenarios.getByRole('button', { name: 'Use for this chat', exact: true }).click()
	await expect(scenarios).toBeHidden()
	await profile.getByRole('button', { name: 'Done', exact: true }).click()

	stages.push('run both delegated investigations in one segment and pause at the saved limit')
	const prompt = 'Compare two synthetic observations in a saved scenario.'
	await input.fill(prompt)
	const submission = responseTo(path + '/messages')
	await send.click()
	const submitted = await submission
	assert.equal(submitted.status(), 201)
	const options = submitted.request().postDataJSON()
	assert.equal(options.enable_subagents, true)
	assert.equal(options.stop_at_segment_limit, true)
	assert.equal(options.max_rounds, 3)
	await expect.poll(status).toBe('paused')
	await expect(page.getByText('Segment limit reached', { exact: true })).toBeVisible()
	const savedRun = (await record()).turns[0]
	assert.equal(savedRun.result.segment_count, 1)
	assert.equal(savedRun.result.budget.rounds, 3)
	assert.equal(savedRun.result.budget.round_limit, 3)
	assert.equal(savedRun.result.configuration.stop_at_segment_limit, true)
	assert.deepEqual(savedRun.result.subagents.map((child) => child.status), ['completed', 'completed'])
	assert.equal(savedRun.result.reply, '')
	const foreign = await outsider.request.post(path + '/review', {
		headers: outside, data: { turn_id: savedRun.id, decision: 'continue' },
	})
	assert.ok([403, 404].includes(foreign.status()))
	await page.screenshot({ path: join(evidence, 'segment-profile-paused.png') })

	stages.push('reload the paused run and continue the same turn explicitly')
	await page.reload()
	const advance = page.getByRole('button', { name: 'Continue', exact: true })
	await expect(advance).toBeVisible()
	assert.equal((await record()).turns[0].id, savedRun.id)
	await writeFile(mode, 'resume-segment')
	const review = responseTo(path + '/review')
	await advance.click()
	const continued = await review
	assert.ok([200, 201, 202].includes(continued.status()))
	assert.deepEqual(continued.request().postDataJSON(), { turn_id: savedRun.id, decision: 'continue' })
	await expect(page.getByText('Both observations were compared after the segment continued.', { exact: true })).toBeVisible()
	await expect.poll(status).toBe('completed')
	const done = await record()
	assert.deepEqual(done.turns.map((turn) => turn.id), [savedRun.id])
	assert.equal(done.turns[0].request_id, savedRun.request_id)
	assert.equal(done.turns[0].result.segment_count, 2)
	assert.deepEqual(done.turns[0].result.subagents, savedRun.result.subagents)

	stages.push('remove the selected template without changing the saved run')
	await reopen()
	await select.selectOption(template.id)
	await scenarios.locator('[data-remove]').click()
	const removed = responseTo(preferences)
	await scenarios.locator('[data-confirm-remove]').click()
	assert.equal((await removed).status(), 200)
	await expect(scenarios.getByRole('status')).toContainText('Scenario removed.')
	assert.ok(!(await read(preferences)).profiles?.some((item) => item.id === template.id))
	assert.deepEqual((await record()).turns, done.turns)
	assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
	assert.deepEqual(issues, [])
	console.log('PASS saved parallel and pause options, real segment limit, and same-turn continuation', engine, width)
} catch (error) {
	console.log('Segment profile stages:', stages)
	await page.screenshot({ path: join(evidence, 'segment-profile-failure.png') }).catch(() => {})
	throw error
} finally {
	await context.close()
	await outsider.close()
	await browser.close()
}
