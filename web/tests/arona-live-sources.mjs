import assert from 'node:assert/strict'
import { join } from 'node:path'
import { expect } from '@playwright/test'
import { base, browser, chats, english, evidence, login, sameOrigin, users } from './arona-flow-lab.mjs'

const reference = 'https://arona-references.invalid'
const text = 'Compare the two fixture public route reports. Private draft marker stays out of search.'
const context = await browser.newContext({
	baseURL: base,
	viewport: { width: 390, height: 844 },
	serviceWorkers: 'block',
})
const page = await context.newPage()
page.setDefaultTimeout(11000)
const issues = []
const reached = []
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
	const saved = await context.request.get(path, { headers })
	assert.equal(saved.status(), 200)
	const result = (await saved.json()).turns.at(-1).result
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
		'PASS actual Rust citations, unique link count, keyboard disclosure, and independent popups preserving the draft',
	)
} catch (error) {
	await page.screenshot({ path: join(evidence, 'sources-failure.png') }).catch(() => {})
	throw error
} finally {
	await context.close()
	await browser.close()
}
