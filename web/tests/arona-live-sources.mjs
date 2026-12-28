import assert from 'node:assert/strict'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { expect } from '@playwright/test'
import {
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

const reference = 'https://arona-references.invalid'
const text = 'Compare the two fixture public route reports. Private draft marker stays out of search.'
const context = await browser.newContext({
	baseURL: base,
	viewport: { width: 320, height: 640 },
	hasTouch: true,
	isMobile: engine !== 'firefox',
	serviceWorkers: 'block',
})
const page = await context.newPage()
page.setDefaultTimeout(11000)
const issues = []
const reached = []
const mode = process.env.ARONA_PRIVATE_MODE
assert.ok(mode?.endsWith('/peer/mode'))
try {
	await english(page, users[0].uid)
	await sameOrigin(context, issues)
	page.on('pageerror', (error) => issues.push(error.name))
	await context.route(reference + '/**', (route) => {
		const request = route.request()
		const path = new URL(request.url()).pathname
		if (request.isNavigationRequest() && ['/first', '/second', '/final'].includes(path)) {
			reached.push(path)
			return route.fulfill({ contentType: 'text/html', body: '<p>Protected local reference fixture</p>' })
		}
		issues.push('unexpected reference request')
		return route.abort()
	})
	const headers = await login(context, users[0])
	const made = await context.request.post(chats, { headers, data: { title: 'Verified search citations' } })
	assert.equal(made.status(), 201)
	const { id } = await made.json()
	const path = `${chats}/${id}`
	const turn = async () => {
		const saved = await context.request.get(path, { headers })
		assert.equal(saved.status(), 200)
		return (await saved.json()).turns.at(-1)
	}
	const route = `${base}/ai?chat=${id}`
	await page.goto(route)
	const form = page.locator('input[autocomplete=username]')
	const input = page.locator('.ar-composer textarea')
	await form.or(input).first().waitFor()
	if (await form.isVisible()) {
		await form.fill(users[0].username)
		await page.locator('#password').fill(users[0].password)
		await page.locator('button[type=submit]').click()
	}
	await input.fill(text)
	await page.getByRole('button', { name: 'Send', exact: true }).click()
	await expect(page.getByText('The two reports were compared.', { exact: false }).first()).toBeVisible({
		timeout: 25000,
	})
	const active = await turn()
	assert.equal(active.status, 'running')
	assert.equal(active.result.steps.length, 2)
	assert.equal(active.result.budget.rounds, 3)
	assert.ok(active.result.usage.input > 240 && active.result.usage.input < 3200)
	const execution = page.locator('.ar-execution')
	await execution.locator('summary').first().press('Enter')
	const metric = (scope) => execution.locator(`[data-scope="${scope}"]`)
	const format = (number) => number.toLocaleString('en')
	await expect(metric('request')).toContainText('Round 2')
	await expect(metric('request')).toContainText('240 / 22')
	await expect(metric('inflight')).toContainText('Round 3')
	await expect(metric('inflight')).toContainText('Waiting for usage')
	await expect(metric('context')).toContainText(format(active.result.context_status.tokens))
	const total = metric('turn').getByText('Total input / output', { exact: true }).locator('..').locator('dd')
	await expect(total).toContainText(format(active.result.usage.input))
	await expect(total).not.toContainText('3,200')
	await page.screenshot({ path: join(evidence, 'usage-running.png') })
	await writeFile(mode, 'finish-sources')
	await expect.poll(async () => (await turn()).status).toBe('completed')
	const { result } = await turn()
	assert.equal(result.steps.at(-1).usage.input, 3200)
	assert.equal(result.usage.input, active.result.usage.input + 3200)
	await expect(metric('request')).toContainText('Round 3')
	await expect(metric('request')).toContainText('3,200 / 56')
	await expect(metric('request')).toContainText('2,100')
	await expect(metric('inflight')).toHaveCount(0)
	await expect(metric('context')).toContainText(format(result.context_status.tokens))
	await expect(total).toContainText(format(result.usage.input))
	await expect(total).not.toContainText('3,200')
	const cache = metric('turn').getByText('Cached input', { exact: true }).locator('..').locator('dd')
	await expect(cache).toHaveText('2,100 / 3,200 · 65.6%')
	await expect(metric('turn')).toContainText('Reads 1/3')
	const capacity = result.context_status.context_window
	if (capacity > 0) {
		await expect(metric('context')).toContainText(
			((result.context_status.tokens / capacity) * 100).toFixed(1) + '%',
		)
	} else {
		await expect(metric('context')).not.toContainText('%')
	}
	assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
	await page.screenshot({ path: join(evidence, 'usage-completed.png') })
	await execution.locator('summary').first().press('Enter')
	const searches = result.actions.filter((action) => action.tool === 'web_search')
	assert.equal(searches.length, 2)
	assert.deepEqual(
		searches.map(({ search }) => [search.verified, search.sources.length]),
		[
			[true, 1],
			[true, 2],
		],
	)
	assert.ok(!JSON.stringify(result).includes('Provider fixture card never shown'))
	assert.ok(!JSON.stringify(result).includes('Unsafe fixture citation'))
	const draft = 'A separate local draft must survive reading all three links.'
	await input.fill(draft)
	const original = await input.elementHandle()
	const sources = page.locator('details.ar-sources').filter({ has: page.getByText(/^Sources · /) })
	const sourceLink = sources.getByRole('link', { name: 'First public survey', exact: true })
	await expect(sources).not.toHaveAttribute('open', '')
	await expect(sourceLink).toHaveCount(0)
	await expect(sources.locator('summary')).toHaveText('Sources · 2')
	const summary = sources.locator('summary')
	await summary.focus()
	await page.keyboard.press('Enter')
	await expect(sources).toHaveAttribute('open', '')
	await expect(sources.getByRole('link')).toHaveCount(2)
	async function independent(link, suffix) {
		await expect(link).toHaveAttribute('target', '_blank')
		await expect(link).toHaveAttribute('rel', /\bnoopener\b/)
		const [tab] = await Promise.all([page.waitForEvent('popup'), link.click()])
		await expect(tab.getByText('Protected local reference fixture')).toBeVisible()
		await expect(tab).toHaveURL(reference + suffix)
		assert.equal(await tab.evaluate(() => window.opener), null)
		await tab.close()
		await expect(page).toHaveURL(route)
		await expect(input).toHaveValue(draft)
		assert.ok(await input.evaluate((node, previous) => node === previous, original))
	}
	await independent(sourceLink, '/first')
	await independent(sources.getByRole('link', { name: 'Second public survey', exact: true }), '/second')
	await independent(page.getByRole('link', { name: 'Final public report', exact: true }), '/final')
	await summary.focus()
	await page.keyboard.press('Space')
	await expect(sources).not.toHaveAttribute('open', '')
	await expect(sources.getByRole('link')).toHaveCount(0)
	assert.deepEqual(reached, ['/first', '/second', '/final'])
	assert.deepEqual(issues, [])
	assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
	await page.screenshot({ path: join(evidence, 'sources-collapsed.png') })
	console.log(
		'PASS separate live and final usage scopes, actual Rust citations, keyboard disclosure, and source popups at 320px',
	)
} catch (error) {
	await page.screenshot({ path: join(evidence, 'sources-failure.png') }).catch(() => {})
	throw error
} finally {
	await writeFile(mode, 'finish-sources')
	await context.close()
	await browser.close()
}
