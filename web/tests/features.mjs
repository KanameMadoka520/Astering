import { chromium, webkit, expect } from '@playwright/test'
import assert from 'node:assert/strict'
import { mkdirSync } from 'node:fs'

const { LAB_ORIGIN, LAB_LOGIN, ENGINE, ASTERING_LAB_DIR } = process.env
assert.ok(LAB_LOGIN && ASTERING_LAB_DIR && process.env.DATABASE_URL?.endsWith('/candidate'))
assert.match(LAB_ORIGIN, /^http:\/\/127\.0\.0\.1:[0-9]+$/)
const out = ASTERING_LAB_DIR + '/features'
mkdirSync(out, { recursive: true })
const engine = ENGINE === 'webkit' ? webkit : chromium
const browser = await engine.launch({ executablePath: process.env.BROWSER_PATH })
try {
	for (const [width, locale] of [
		[320, 'zh-CN'],
		[1366, 'en-US'],
	]) {
		const page = await browser.newPage({
			locale,
			viewport: { width, height: width === 320 ? 720 : 868 },
			reducedMotion: 'reduce',
		})
		page.setDefaultTimeout(15000)
		const errors = []
		const unexpected = []
		page.on('pageerror', (e) => errors.push(String(e.message).slice(0, 120)))
		page.on('request', (req) => {
			const url = new URL(req.url())
			if (/^\/api\/v\d\/tasks\/\d+\/(comments|attachments)/.test(url.pathname)) unexpected.push(url.pathname)
		})
		await page.route('**/*', (route) => {
			if (new URL(route.request().url()).origin === LAB_ORIGIN) return route.continue()
			return route.abort()
		})
		await page.goto(LAB_ORIGIN)
		await expect(page.locator('.bulletin')).toHaveText('工作台 <b>maintenance</b>')
		await expect(page.locator('.bulletin b')).toHaveCount(0)
		await expect(page.locator('a[href^="javascript:"]')).toHaveCount(0)
		await expect(page.locator('a[href="https://legal.example.test/private"]')).toHaveAttribute(
			'target',
			'_blank',
		)
		await page.locator('input[autocomplete=username]').fill('editor')
		await page.locator('#password').fill(LAB_LOGIN)
		await page.locator('button[type=submit]').click()
		await page.locator('.identity').waitFor()
		await page.goto(LAB_ORIGIN + '/projects/10/68')
		await page.locator('[data-card] [data-open]').first().click()
		await expect(page.locator('.discussion h4')).toHaveText(/任务回应|Task reactions/, { timeout: 15000 })
		await expect(page.locator('.discussion .write')).toHaveCount(0)
		await expect(page.locator('.discussion .responses')).toBeVisible()
		await expect(page.locator('.discussion [role=alert]')).toHaveCount(0)
		await page.screenshot({ path: out + '/' + engine.name() + '-' + width + '.png' })
		assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false)
		assert.deepEqual(errors, [])
		assert.deepEqual(unexpected, [])
		await page.close()
		console.log(
			engine.name(),
			width,
			'literal bulletin, legal links, no comment/attachment requests, task reactions passed',
		)
	}
} finally {
	await browser.close()
}
