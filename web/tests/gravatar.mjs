import { chromium, webkit, firefox } from '@playwright/test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const { LAB_ORIGIN: home, EXPECTED, ENGINE = 'chromium', BROWSER_PATH } = process.env
assert.ok(home?.startsWith('http://127.0.0.1:'))
assert.ok(['enabled', 'off'].includes(EXPECTED))
const browser = await { chromium, webkit, firefox }[ENGINE].launch({ executablePath: BROWSER_PATH })
try {
	const page = await browser.newPage({
		locale: 'zh-CN',
		viewport: { width: 320, height: 860 },
		serviceWorkers: 'block',
	})
	const errors = []
	page.on('pageerror', (err) => errors.push(err.name))
	await page.route('**/*', (route) => {
		if (new URL(route.request().url()).origin !== home) {
			errors.push('external')
			return route.abort()
		}
		return route.continue()
	})
	const path = '/user/settings/avatar'
	await page.goto(home + path)
	await page.locator('input[autocomplete=username]:visible').fill('mapper')
	await page.locator('#password').fill(readFileSync(0, 'utf8'))
	await page.locator('button[type=submit]').click()
	await page.locator('input[autocomplete=username]:visible').waitFor({ state: 'hidden' })
	if (new URL(page.url()).pathname !== path) await page.goto(home + path)
	const body = page.locator('.profile-content')
	await body.locator('select').first().selectOption('gravatar')
	await body
		.getByText(
			EXPECTED === 'off' ? /未启用 Gravatar|Gravatar is disabled/ : /邮箱哈希值|a hash of your email/,
		)
		.waitFor()
	for (const width of [320, 390, 1366]) {
		await page.setViewportSize({ width, height: 860 })
		await page.evaluate(() => document.fonts.ready)
		assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
		assert.ok(await body.evaluate((el) => el.scrollWidth <= el.clientWidth + 1))
	}
	assert.deepEqual(errors, [])
	console.log('PASS', ENGINE, EXPECTED, '320/390/1366 Gravatar settings and no external links')
} finally {
	await browser.close()
}
