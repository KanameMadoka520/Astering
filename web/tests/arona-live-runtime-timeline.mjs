import assert from 'node:assert/strict'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { expect as baseExpect } from '@playwright/test'
import { api, base, browser, chats, engine, english, evidence, login, sameOrigin, users } from './arona-flow-lab.mjs'

const expect = baseExpect.configure({ timeout: 12000 })
const prepare = 'Record the launch baseline for the runtime timeline.'
const baseline = 'The launch baseline is ready.'
const summary = 'The synthesized checkpoint retains the launch baseline.'
const taskTitle = 'Saved launch fixture'
const failure = 'Check an unavailable fixture branch.'
const finding = 'The saved launch task was verified without changing it.'
const reply = 'The task was verified. The second investigation failed and needs review.'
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
page.setDefaultTimeout(12000)
const issues = []
const stages = []
page.on('pageerror', (error) => issues.push(error.name))
await sameOrigin(context, issues)
await english(page, users[0].uid)

try {
	const headers = await login(context, users[0])
	async function call(path, data) {
		const response = await context.request.fetch(path, { headers, method: data ? 'POST' : 'GET', data })
		assert.ok([200, 201].includes(response.status()), `${path} HTTP ${response.status()}`)
		return response.json()
	}
	const project = await call(api + '/projects', { title: 'Runtime timeline fixtures' })
	const task = await call(`${api}/projects/${project.id}/tasks`, { title: taskTitle })
	const title = 'Read-only investigations after automatic summary'
	const chat = await call(chats, { title })
	const detail = `${chats}/${chat.id}`
	const record = () => call(detail)
	const turn = async () => (await record()).turns.at(-1)
	const prefs = api + '/ai/preferences'
	const profile = 'custom-runtime-timeline'
	await call(prefs, {
		revision: (await call(prefs)).revision,
		default_profile: profile,
		profiles: [{
			id: profile,
			name: 'Scoped parent with read-only children',
			options: {
				connection_id: 'arona-fixture',
				mode: 'write',
				approval: 'review',
				search_mode: 'off',
				enable_subagents: true,
				max_rounds: 20,
				max_operations: 20,
				timeout_seconds: 90,
				write_project_ids: [project.id],
				tool_modules: { project_tasks: 'write', notes: 'off', compass: 'off' },
			},
		}],
	})
	await page.goto(base + '/ai?chat=' + chat.id, { waitUntil: 'domcontentloaded' })
	const form = page.locator('input[autocomplete=username]')
	const input = page.locator('.ar-composer textarea')
	await form.or(input).waitFor()
	if (await form.isVisible()) {
		await form.fill(users[0].username)
		await page.locator('#password').fill(users[0].password)
		await page.locator('button[type=submit]').click()
	}
	const send = async (prompt) => {
		await input.fill(prompt)
		const submitted = page.waitForResponse(
			(response) => response.url() === base + detail + '/messages' && response.request().method() === 'POST',
		)
		await page.getByRole('button', { name: 'Send', exact: true }).click()
		const response = await submitted
		assert.ok([200, 201, 202].includes(response.status()), `send HTTP ${response.status()}`)
		return response.request().postDataJSON()
	}
	const open = async (details) => {
		const trigger = details.locator(':scope > summary')
		if (!(await details.evaluate((node) => node.open))) await trigger.click()
	}
	const checkUsage = (value, input, output) =>
		assert.deepEqual([value?.reported, value?.input, value?.output], [true, input, output])

	stages.push('save one real prior turn and begin a scoped second turn')
	await send(prepare)
	await expect(page.getByText(baseline, { exact: true })).toBeVisible()
	await expect.poll(async () => (await turn())?.status).toBe('completed')
	const first = await turn()
	const payload = await send(`Investigate saved fixture card ${task.id} with the runtime timeline.`)
	assert.equal(payload.enable_subagents, true)
	assert.equal(payload.mode, 'write')
	assert.deepEqual(payload.write_project_ids, [project.id])

	stages.push('observe a running automatic checkpoint and preserve its expanded disclosure')
	const current = page.getByRole('article', { name: 'Turn 2', exact: true })
	const summaries = current.locator('[data-checkpoint]')
	const checkpoint = summaries.locator(':scope > details')
	const summaryButton = checkpoint.locator(':scope > summary')
	const answer = current.locator(':scope > .ar-content').getByText(reply, { exact: true })
	const execution = current.locator('details.ar-execution')
	const total = execution.locator('[data-scope=turn]')
	const readGroup = current.locator('[data-group]')
	const children = readGroup.locator(':scope > details')
	const readGoal = `Read saved fixture card ${task.id} without changing it.`
	const readChild = children.filter({ hasText: readGoal })
	const failedChild = children.filter({ hasText: failure })
	const disclosuresStack = () => current.locator('footer').evaluate((footer) => {
		const descriptions = [...footer.querySelectorAll(':scope > details[open]')].map((node) => node.getBoundingClientRect())
		return descriptions.length === 3 && descriptions.every((rect, index) =>
			index === 0 || rect.top >= descriptions[index - 1].bottom - 1)
	})

	await expect(summaries).toBeVisible()
	await open(summaries)
	await expect(summaryButton).toContainText('Summarizing')
	await open(checkpoint)
	const before = (await turn()).result
	assert.equal(before.auto_compactions.length, 1)
	assert.equal(before.auto_compactions[0].status, 'running')
	assert.ok(before.auto_compactions[0].before_tokens > 4100)
	assert.ok(!before.auto_compactions[0].after_tokens)
	await expect(checkpoint).toContainText(String(before.auto_compactions[0].before_tokens))
	await open(execution)
	await expect(total).toContainText('4,200 / 27')
	const openCheckpoint = await checkpoint.elementHandle()
	await page.screenshot({ path: join(evidence, 'runtime-timeline-summarizing.png') })
	await writeFile(mode, 'release-summary')

	stages.push('two parallel investigations start after the checkpoint')
	await expect(summaryButton).toContainText('Completed')
	await expect(checkpoint.getByText(summary, { exact: true })).toBeVisible()
	assert.equal(await openCheckpoint.evaluate((node) => node.open && node.isConnected), true)
	await expect(readGroup).toBeVisible()
	await open(readGroup)
	await expect(children).toHaveCount(2)
	await expect(readChild.locator(':scope > summary')).toContainText(`Working · ${readGoal}`)
	await expect(failedChild.locator(':scope > summary')).toContainText(`Working · ${failure}`)
	await expect(readGroup.locator('[data-child-receipt]')).toContainText('Read-only access this turn')
	await expect.poll(disclosuresStack).toBe(true)
	const running = (await turn()).result
	const [initialCheckpoint] = running.auto_compactions
	assert.equal(initialCheckpoint.id, before.auto_compactions[0].id)
	assert.equal(initialCheckpoint.summary, summary)
	assert.ok(initialCheckpoint.after_tokens < initialCheckpoint.before_tokens)
	checkUsage(initialCheckpoint.usage, 1200, 73)
	checkUsage(running.usage, 6306, 132)
	await expect(total).toContainText('6,306 / 132')
	await page.screenshot({ path: join(evidence, 'runtime-timeline-working.png') })

	stages.push('read-only child rejects a write and successfully reads the saved task')
	await writeFile(mode, 'release-read')
	await expect(readChild.locator(':scope > summary')).toContainText(`Completed · ${readGoal}`)
	await expect(failedChild.locator(':scope > summary')).toContainText(`Working · ${failure}`)
	await open(readChild)
	await expect(readChild.getByText(finding, { exact: true })).toBeVisible()
	const partial = (await turn()).result
	checkUsage(partial.subagents[0].usage, 2020, 105)
	checkUsage(partial.usage, 8326, 237)
	const write = partial.subagents[0].actions.find((action) => action.tool === 'update_task')
	assert.equal(write.success, false)
	assert.equal(JSON.parse(write.result).error_code, 'TOOL_PERMISSION_DENIED')
	const read = partial.subagents[0].actions.find((action) => action.tool === 'get_task')
	assert.equal(read.success, true)
	assert.equal(JSON.parse(read.result).id, task.id)
	assert.equal((await call(`${api}/tasks/${task.id}`)).title, taskTitle)

	stages.push('isolated provider failure contributes observed usage once and remains incomplete')
	await writeFile(mode, 'release-failure')
	await expect(failedChild.locator(':scope > summary')).toContainText(`Incomplete · ${failure}`)
	await open(failedChild)
	await expect(failedChild).toContainText('PROVIDER_HTTP_503')
	const joined = (await turn()).result
	assert.deepEqual(joined.subagents.map((row) => row.status), ['completed', 'failed'])
	assert.equal(joined.subagents[1].error, 'PROVIDER_HTTP_503')
	checkUsage(joined.subagents[1].usage, 312, 13)
	checkUsage(joined.usage, 8638, 250)
	await expect(total).toContainText('8,638 / 250')
	await writeFile(mode, 'release-parent')
	await expect(answer).toBeVisible()
	await expect.poll(async () => (await turn()).status).toBe('completed')
	const complete = await record()
	assert.equal(complete.turns.length, 2)
	assert.equal(complete.turns[0].id, first.id)
	assert.equal(complete.turns[0].result.reply, baseline)
	const final = complete.turns[1].result
	checkUsage(final.usage, 9588, 291)
	assert.equal(final.auto_compactions.length, 1)
	assert.deepEqual(final.subagents.map((row) => row.status), ['completed', 'failed'])
	assert.equal(final.pending, undefined)
	await expect(total).toContainText('9,588 / 291')

	stages.push('reload the real history and expand its permanent receipts')
	await page.reload({ waitUntil: 'domcontentloaded' })
	await expect(answer).toBeVisible()
	await open(summaries)
	await open(checkpoint)
	await expect(checkpoint.getByText(summary, { exact: true })).toBeVisible()
	await open(readGroup)
	await open(readChild)
	await open(failedChild)
	await expect(readChild.getByText(finding, { exact: true })).toBeVisible()
	await expect(failedChild).toContainText('PROVIDER_HTTP_503')
	await open(execution)
	await expect(total).toContainText('9,588 / 291')
	await expect.poll(disclosuresStack).toBe(true)
	assert.deepEqual((await turn()).result, final)
	assert.ok((await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)) <= 1)
	assert.deepEqual(issues, [])
	await page.screenshot({ path: join(evidence, 'runtime-timeline-restored.png') })
	console.log('PASS real Rust automatic checkpoint, simultaneous limited child investigations, exact usage, and reload', engine, width)
} catch (error) {
	console.log('Runtime timeline stages:', stages)
	await page.screenshot({ path: join(evidence, 'runtime-timeline-failure.png') }).catch(() => {})
	throw error
} finally {
	await writeFile(mode, 'finish-timeline')
	await context.close()
	await browser.close()
}
