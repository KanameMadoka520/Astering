import assert from 'node:assert/strict'
import { writeFile } from 'node:fs/promises'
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
const mobile = engine === 'webkit'
const width = mobile ? 320 : 1440
const context = await browser.newContext({
	baseURL: base,
	locale: 'en',
	viewport: { width, height: 900 },
	hasTouch: mobile,
	isMobile: mobile,
	serviceWorkers: 'block',
})
const page = await context.newPage()
const mode = process.env.ARONA_PRIVATE_MODE
assert.ok(mode?.endsWith('/peer/mode'))
const issues = []
page.on('pageerror', (error) => issues.push(error.name))
const input = page.locator('.ar-composer textarea')
const row = page.getByRole('article', { name: 'Turn 1', exact: true })
const execution = row.locator('.ar-execution')
const metric = (scope) => execution.locator(`[data-scope="${scope}"]`)
const total = metric('turn').getByText('Total input / output', { exact: true }).locator('..').locator('dd')
const completed = metric('turn')
	.getByText('Completed model requests', { exact: true })
	.locator('..')
	.locator('dd')
const openLog = () => execution.locator(':scope > summary').click()
const format = (number) => number.toLocaleString('en')
const matched = /Compiling the tenth result\./
const phases = []

try {
	await writeFile(mode, 'hold-usage-scopes')
	await sameOrigin(context, issues)
	await english(page, users[0].uid)
	const headers = await login(context, users[0])
	const preferences = api + '/ai/preferences'
	const revision = await context.request.get(preferences, { headers })
	assert.equal(revision.status(), 200)
	const prepared = await context.request.post(preferences, { headers, data: {
		revision: (await revision.json()).revision,
		default_profile: 'custom-usage-scopes',
		profiles: [{ id: 'custom-usage-scopes', name: 'Usage scopes', options: {
			connection_id: 'arona-fixture', mode: 'read', approval: 'review', max_rounds: 16,
			max_operations: 16, timeout_seconds: 75,
			tool_modules: { notes: 'off', compass: 'off', project_tasks: 'read' },
		} }],
	} })
	assert.equal(prepared.status(), 200)
	const project = await context.request.post(api + '/projects', { headers, data: { title: 'Usage fixture project' } })
	assert.equal(project.status(), 201)
	const task = await context.request.post(`${api}/projects/${(await project.json()).id}/tasks/bulk`, {
		headers, data: { tasks: [{ title: 'Usage fixture task' }] },
	})
	assert.equal(task.status(), 201)
	const created = await context.request.post(chats, { headers, data: { title: 'Usage across ten requests' } })
	assert.equal(created.status(), 201)
	const { id } = await created.json()
	const path = chats + '/' + id
	async function turn() {
		const response = await context.request.get(path, { headers })
		assert.equal(response.status(), 200)
		return (await response.json()).turns[0]
	}
	const stream = page.waitForResponse(
		(response) =>
			response.url().endsWith(path + '/events') &&
			response.headers()['content-type']?.startsWith('text/event-stream'),
	)
	await page.goto(base + '/ai?chat=' + id, { waitUntil: 'domcontentloaded' })
	const username = page.locator('input[autocomplete=username]')
	await username.or(input).first().waitFor()
	if (await username.isVisible()) {
		await username.fill(users[0].username)
		await page.locator('#password').fill(users[0].password)
		await page.locator('button[type=submit]').click()
	}
	await input.fill('Inspect ten requests while their usage is recorded.')
	await page.getByRole('button', { name: 'Send', exact: true }).click()
	await stream
	await expect.poll(async () => {
		const current = await turn()
		return current?.result?.budget?.rounds === 10 || !!current && current.status !== 'running'
	}, { timeout: 30_000 }).toBe(true)
	const position = await turn()
	assert.equal(position.status, 'running', JSON.stringify({
		status: position.status, error: position.result?.error_code, budget: position.result?.budget,
		context: position.result?.context_status,
	}))
	await expect(row.getByText(matched)).toBeVisible({ timeout: 30_000 })

	phases.push('nine settled model requests, active tenth request and current context remain distinct')
	const active = await turn()
	assert.equal(active.status, 'running')
	assert.equal(active.result.steps.length, 9)
	assert.equal(active.result.budget.rounds, 10)
	assert.equal(active.result.usage.input, 1_108_119)
	assert.equal(active.result.usage.output, 6310)
	assert.equal(active.result.context_status.context_window, 200_000)
	assert.equal(active.result.context_status.threshold_tokens, 180_000)
	await openLog()
	await expect(execution.locator(':scope > summary')).toContainText('9 rounds')
	await expect(metric('request')).toContainText('Round 9')
	await expect(metric('request')).toContainText('135,029 / 640')
	await expect(metric('inflight')).toContainText('Round 10')
	await expect(metric('inflight')).toContainText('Waiting for usage')
	await expect(metric('context')).toContainText(format(active.result.context_status.tokens))
	await expect(metric('context')).toContainText('200,000')
	await expect(metric('context')).toContainText('180,000')
	await expect(metric('context')).not.toContainText('1,108,119')
	await expect(total).toHaveText('1,108,119 / 6,310')
	await page.screenshot({ path: join(evidence, 'usage-ten-running.png') })

	phases.push('settlement counts the tenth request once and distinguishes missing output from a real zero')
	await writeFile(mode, 'finish-usage-scopes')
	await expect.poll(async () => (await turn())?.status).toBe('completed')
	const finished = await turn()
	assert.equal(finished.result.steps.length, 10)
	assert.deepEqual(finished.result.steps[9].usage.output_reported, false)
	assert.equal(finished.result.usage.input, 1_248_119)
	assert.equal(finished.result.usage.output, 6310)
	assert.equal(finished.result.usage.partial, true)
	await expect(metric('inflight')).toHaveCount(0)
	await expect(metric('request')).toContainText('Round 10')
	await expect(metric('request')).toContainText('140,000 / —')
	await expect(completed).toHaveText('10')
	await expect(total).toHaveText('1,248,119 / 6,310')
	await expect(metric('turn')).toContainText('The provider reported partial usage.')
	await expect(metric('context')).toContainText(format(finished.result.context_status.tokens))
	await expect(metric('context')).not.toContainText('1,248,119')
	const first = execution.locator('summary').filter({ hasText: /^1 · arona-lab/ })
	await first.click()
	await expect(first.locator('..')).toContainText('120,000 / 0')
	const tenth = execution.locator('summary').filter({ hasText: /^10 · arona-lab/ })
	await tenth.click()
	await expect(tenth.locator('..')).toContainText('140,000 / —')
	assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
	await page.screenshot({ path: join(evidence, 'usage-ten-settled.png') })
	await page.reload({ waitUntil: 'domcontentloaded' })
	await openLog()
	await expect(completed).toHaveText('10')
	await expect(total).toHaveText('1,248,119 / 6,310')
	assert.equal((await turn()).id, finished.id)
	assert.deepEqual(issues, [])
	console.log(
		'PASS ten real model requests distinguish live, settled, context, cumulative and missing usage',
		engine,
		width,
	)
} catch (error) {
	console.log('Usage scope phases:', phases)
	await page.screenshot({ path: join(evidence, 'usage-ten-failure.png') }).catch(() => {})
	throw error
} finally {
	await writeFile(mode, 'finish-usage-scopes')
	await context.close()
	await browser.close()
}
