// Use the disposable warm HTTP lab via wellness_browser.py --section review.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { chromium, expect as baseExpect } from '@playwright/test'

const { site, password, today, width, evidence } = JSON.parse(readFileSync(0, 'utf8'))
assert.match(site, /^http:\/\/127\.0\.0\.1:\d+$/)
assert.equal(process.env.DATABASE_URL, undefined)
const expect = baseExpect.configure({ timeout: 10000 })
const browser = await chromium.launch({
	args: ['--disable-background-networking', '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1'],
})
const errors = [],
	writes = []
const context = await browser.newContext({
	baseURL: site,
	viewport: { width, height: width < 600 ? 840 : 1100 },
	isMobile: width < 600,
	hasTouch: width < 600,
	locale: 'zh-CN',
	timezoneId: 'Asia/Shanghai',
	serviceWorkers: 'block',
})
await context.route('**/*', (route) => {
	const request = route.request()
	const url = new URL(request.url())
	if (url.protocol.startsWith('http') && url.origin !== site) {
		errors.push('external request')
		return route.abort()
	}
	if (
		!['GET', 'HEAD', 'OPTIONS'].includes(request.method()) &&
		url.pathname.startsWith('/api/v2/wellness/')
	) {
		writes.push([request.method(), url.pathname])
	}
	return route.continue()
})
const page = await context.newPage()
page.setDefaultTimeout(10000)
page.on('pageerror', (err) => errors.push(err.name))
const view = page.locator('[data-reviews]')
const period = (name) => view.locator('[data-period="' + name + '"]')
const metric = (name) => view.locator('[data-review-metric="' + name + '"]')
const sleep = page.locator('[data-include-sleep]')
const go = page.locator('[data-generate-review]')
const summary = page.locator('[data-review-summary]')
async function evidenceFor(name) {
	await page.evaluate(() => document.fonts.ready)
	const over = await page.evaluate(() =>
		[
			document.documentElement,
			...document.querySelectorAll(
				'.wj,.wj-head,.wj-tabs,.wr-facts,.wr-select,.wr-sheet,.wr-periods,.wr-metric,.wr-date,.wr-plot,.wr-actions,.wr-archive',
			),
		]
			.filter((el) => el.clientWidth > 0 && el.scrollWidth > el.clientWidth + 2)
			.map((el) => [String(el.className), el.clientWidth, el.scrollWidth]),
	)
	await page.screenshot({ path: join(evidence, 'review-' + name + '.png'), animations: 'disabled' })
	assert.deepEqual(over, [], name + ' must fit viewport')
}
try {
	await page.goto('/wellness')
	await page.locator('input[autocomplete=username]').fill('mapper')
	await page.locator('#password').fill(password)
	await page.locator('button[type=submit]').click()
	await expect(page.locator('.wj-meter.water')).toBeVisible()
	await page.locator('.wj-tabs').getByText('复盘', { exact: true }).click()
	await expect(view).toBeVisible()
	await expect(sleep).not.toBeChecked()
	await expect(metric('meal')).toContainText('1 餐')
	await expect(metric('sleep')).toHaveCount(0)
	await expect(view.locator('.wr-plot')).toHaveCount(0)
	await evidenceFor('day')
	for (const p of ['week', 'month', 'quarter', 'year', 'custom']) {
		await period(p).click()
		await expect(period(p)).toHaveAttribute('aria-pressed', 'true')
		await expect(go).toBeEnabled()
	}
	await view.locator('[data-from]').fill('1900-01-01')
	await expect(view.getByRole('alert')).toBeVisible()
	await expect(go).toHaveCount(0)
	await view.locator('[data-from]').fill(today)
	await expect(go).toBeEnabled()
	await expect(view.locator('.wr-plot')).toHaveCount(0)
	await evidenceFor('custom')
	await period('month').click()
	await sleep.check()
	await expect(metric('sleep')).toBeVisible()
	await metric('sleep').click()
	await expect(metric('sleep')).toHaveAttribute('aria-pressed', 'true')
	await metric('water').click()
	await expect(metric('water')).toHaveAttribute('aria-pressed', 'true')
	if (Number(today.slice(-2)) > 1) {
		const slider = view.getByRole('slider')
		await slider.focus()
		await slider.press('Home')
		await expect(slider).toHaveValue('0')
	}
	await view.locator('[data-review-focus]').fill('想了解饮食规律')
	await expect(go).toBeEnabled()
	await page.locator('.wj').evaluate((el) => (el.scrollTop = 0))
	await evidenceFor('month')
	assert.deepEqual(writes, [])
	await go.click()
	await expect(summary).toContainText('这个月')
	await expect(view.locator('.wr-reading')).toContainText('长期建议')
	await expect(view.locator('.wr-reading')).toContainText('睡眠与休息')
	await expect(view.locator('.wr-actions li')).toHaveCount(2)
	await expect(view.locator('.wr-identity')).toContainText('lab-wellness-owner')
	await expect(view.locator('[data-review-id]')).toHaveCount(1)
	await evidenceFor('result')
	const id = new URL(page.url()).searchParams.get('review_id')
	assert.ok(Number(id) > 0)
	await page.reload()
	await expect(summary).toBeVisible()
	await view.locator('[data-refresh-review]').click()
	await expect(sleep).toBeChecked()
	await expect(period('month')).toHaveAttribute('aria-pressed', 'true')
	await expect(go).toBeEnabled()
	await view.locator('[data-review-id="' + id + '"]').click()
	await expect(summary).toBeVisible()
	await view.locator('[data-delete-review]').click()
	await page.locator('[data-confirm-delete-review]').click()
	await expect(go).toBeEnabled()
	await expect(view.locator('[data-review-id]')).toHaveCount(0)
	await page.reload()
	await expect(metric('meal')).toContainText('1 餐')
	assert.deepEqual(writes, [
		['POST', '/api/v2/wellness/reviews'],
		['DELETE', '/api/v2/wellness/reviews/' + id],
	])
	assert.deepEqual(errors, [])
	console.log(
		'PASS',
		width,
		'private periods, custom range, explicit sleep, facts, generate, read, rerun setup and delete',
	)
} catch (error) {
	await page.screenshot({ path: join(evidence, 'failure.png') }).catch(() => {})
	console.error('Review test failed', error.message.slice(0, 800), JSON.stringify(errors))
	process.exitCode = 1
} finally {
	await context.close()
	await browser.close()
}
