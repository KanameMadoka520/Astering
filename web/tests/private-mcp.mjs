import { chromium, webkit, firefox, expect } from '@playwright/test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const { LAB_ORIGIN: home, ENGINE = 'chromium', BROWSER_PATH } = process.env
assert.ok(home?.startsWith('http://127.0.0.1:'))
const browser = await { chromium, webkit, firefox }[ENGINE].launch({ executablePath: BROWSER_PATH })
try {
	const { password, url, marker } = JSON.parse(readFileSync(0, 'utf-8'))
	const page = await browser.newPage({
		locale: 'zh-CN',
		viewport: { width: 320, height: 820 },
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
	const path = '/user/settings/ai'
	await page.goto(home + path)
	await page.locator('input[autocomplete=username]:visible').fill('reader')
	await page.locator('#password').fill(password)
	await page.locator('button[type=submit]').click()
	await page.locator('input[autocomplete=username]:visible').waitFor({ state: 'hidden' })
	if (new URL(page.url()).pathname !== path) await page.goto(home + path)
	await page.locator('[data-mcp-tab]').click()
	await page.locator('[data-mcp-add]').click()
	const box = page.locator('dialog[open]').last()
	await box.locator('[data-mcp-name]').fill('Private lab')
	await box.locator('[data-mcp-url]').fill(url)
	await box.locator('[data-mcp-key]').fill(marker)
	await box.locator('[data-mcp-save]').click()
	await page.locator('article').filter({ hasText: 'Private lab' }).locator('button').first().click()
	await expect(box.locator('[data-mcp-key]')).toHaveValue('')
	const binding = box.locator('[data-mcp-binding]')
	await binding.locator('summary').click()
	await expect(binding.locator('code')).toHaveCount(3)
	await expect(binding.locator('code').last()).toHaveText(url)
	assert.ok(!(await binding.textContent()).includes(marker))
	for (const width of [320, 390, 1366]) {
		await page.setViewportSize({ width, height: 820 })
		await page.evaluate(() => document.fonts.ready)
		assert.ok(await box.evaluate((el) => el.scrollWidth <= el.clientWidth + 1))
		assert.ok(await binding.evaluate((el) => el.scrollWidth <= el.clientWidth + 1))
	}
	const denied = page.waitForResponse((r) => r.url().endsWith('/mcp/test'))
	await box.locator('[data-mcp-test]').click()
	assert.equal((await denied).status(), 403)
	await expect(box.locator('[role=alert]')).toContainText(/私网授权|private service/)
	assert.deepEqual(errors, [])
	console.log(
		'PASS',
		ENGINE,
		'MCP binding lookup 320/390/1366, clear key, recheck and explain denied endpoint',
	)
} finally {
	await browser.close()
}
