import assert from 'node:assert/strict'
import { join } from 'node:path'
import { expect as baseExpect } from '@playwright/test'
import { api, base, browser, chats, engine, english, evidence, login, sameOrigin, users } from './arona-flow-lab.mjs'

const expect = baseExpect.configure({ timeout: 12_000 })
const context = await browser.newContext({
	baseURL: base, locale: 'en', viewport: { width: 1440, height: 900 }, serviceWorkers: 'block',
})
const another = await browser.newContext({ baseURL: base, serviceWorkers: 'block' })
const page = await context.newPage()
const issues = []
const trips = []
const input = page.locator('.ar-composer textarea')
const log = page.locator('details.ar-execution')
const turn = log.locator('[data-scope=turn]')
const missing = /Cache hits not reported by the provider/
const loginField = page.locator('input[autocomplete=username]')
page.setDefaultTimeout(13_000)
page.on('pageerror', (err) => issues.push(err.name))

try {
	await sameOrigin(context, issues)
	await english(page, users[0].uid)
	const headers = await login(context, users[0])
	const second = await login(another, users[1])
	const project = (client, who, title) =>
		client.request.post(api + '/projects', { headers: who, data: { title } })
	assert.equal((await project(context, headers, 'Visible cache fixture project')).status(), 201)
	assert.equal((await project(another, second, 'Other account cache fixture')).status(), 201)
	await page.goto(base + '/ai', { waitUntil: 'domcontentloaded' })
	await loginField.or(input).first().waitFor()
	if (await loginField.isVisible()) {
		await loginField.fill(users[0].username)
		await page.locator('#password').fill(users[0].password)
		await page.locator('button[type=submit]').click()
	}
	const prompt = 'Read the visible projects and compare the cache.'
	await input.fill(prompt)
	await page.getByRole('button', { name: 'Send', exact: true }).click()
	await expect(page.getByText('The cache comparison is ready.', { exact: true })).toBeVisible()
	const id = new URL(page.url()).searchParams.get('chat')
	assert.ok(id)
	const info = await context.request.get(chats + '/' + id, { headers })
	assert.equal(info.status(), 200)
	const saved = (await info.json()).turns
	assert.equal(saved.length, 1)
	assert.equal(saved[0].status, 'completed')
	assert.deepEqual(saved[0].result.steps.map(({ usage }) => ({
		input: usage.input, cached: usage.cache_reported ? usage.cached : null,
	})), [{ input: 100, cached: 90 }, { input: 900, cached: 450 }, { input: 100, cached: null }])
	assert.ok(saved[0].result.actions.some((action) => action.tool === 'list_projects' && action.success))

	for (const width of [1440, 390, 320]) {
		await page.setViewportSize({ width, height: 900 })
		if (width > 320) await page.reload({ waitUntil: 'domcontentloaded' })
		await log.locator(':scope > summary').click()
		await expect(turn).toContainText('540 / 1,000')
		await expect(turn).toContainText(/54(?:\.0)?%/)
		await expect(turn).toContainText('460')
		await expect(turn).toContainText(/Reads\s*2\/3/)
		const rows = log.locator(':scope > details').filter({
			has: page.locator('summary').filter({ hasText: /^[1-3]\s*·/ }),
		})
		await expect(rows).toHaveCount(3)
		for (const detail of await rows.all()) {
			await detail.locator('summary').click()
		}
		await expect(rows.nth(0)).toContainText(/90(?:\.0)?%/)
		await expect(rows.nth(1)).toContainText(/50(?:\.0)?%/)
		if (!(await rows.nth(2).getByText(missing).isVisible())) trips.push(width)
		await expect(rows.nth(2)).not.toContainText(/0(?:\.0)?%/)
		assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
		await page.screenshot({ path: join(evidence, 'cache-metrics-' + width + '.png') })
		// Collapsing the run also disposes the per-request rows before moving to the next viewport.
		await log.locator(':scope > summary').click()
	}
	assert.deepEqual(issues, [])
	console.log('PASS real discovery and project read; weighted 54%, phases 90% and 50%, no overflow at 320/390/1440', engine)
	assert.deepEqual(trips, [], 'each missing cache read needs an explicit note')
} catch (error) {
	await page.screenshot({ path: join(evidence, 'cache-metrics-failure.png') }).catch(() => {})
	throw error
} finally {
	await browser.close()
}
