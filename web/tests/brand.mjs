import { chromium, webkit, firefox } from '@playwright/test'
import assert from 'node:assert/strict'

const { LAB_ORIGIN: home, BRAND, ENGINE = 'chromium', BROWSER_PATH } = process.env
assert.ok(home?.startsWith('http://127.0.0.1:'))
assert.ok(['off', 'both', 'fallback'].includes(BRAND))
const browser = await { chromium, webkit, firefox }[ENGINE].launch({ executablePath: BROWSER_PATH })
try {
	const page = await browser.newPage({
		viewport: { width: 320, height: 820 },
		colorScheme: 'light',
		serviceWorkers: 'block',
	})
	const errors = []
	const requested = []
	page.on('pageerror', (err) => errors.push(err.name))
	await page.route('**/*', (route) => {
		const r = route.request()
		const url = new URL(r.url())
		if (url.origin !== home) {
			errors.push('external')
			return route.abort()
		}
		if (url.pathname.startsWith('/assets/brand-')) requested.push([url.pathname, r.headers().referer])
		return route.continue()
	})
	await page.goto(home + '/login')
	const mark = page.locator('.entry .brand .mark')
	await mark.waitFor({ timeout: 8000 })
	await page.evaluate(() => document.fonts.ready)
	for (const [width, tone] of [
		[320, 'light'],
		[390, 'dark'],
		[1366, 'stars'],
		[320, 'light'],
	]) {
		await page.setViewportSize({ width, height: 820 })
		await page.evaluate((t) => {
			document.documentElement.dataset.tone = t
		}, tone)
		if (BRAND === 'both') {
			const image = tone === 'light' ? 'brand-light.svg' : 'brand-dark.svg'
			await page.waitForFunction(
				(name) => {
					const logo = document.querySelector('.entry .mark img')
					return (
						logo?.src.includes(name) &&
						logo.complete &&
						logo.naturalWidth > 0 &&
						getComputedStyle(logo).visibility === 'visible'
					)
				},
				image,
				{ timeout: 5000 },
			)
			assert.ok(!(await mark.locator('svg').isVisible()))
		} else {
			if (BRAND === 'fallback') {
				await page.waitForFunction(() => document.querySelector('.entry .mark img')?.complete, undefined, {
					timeout: 5000,
				})
				assert.ok(!(await mark.locator('img').isVisible()))
			} else assert.equal(await mark.locator('img').count(), 0)
			assert.ok(await mark.locator('svg').isVisible())
		}
		const size = await mark.boundingBox()
		assert.ok(size?.width === 32 && size.height === 32 && size.x >= 0 && size.x + size.width <= width)
		assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
	}
	assert.ok(BRAND === 'off' ? requested.length === 0 : requested.length > 0)
	assert.ok(requested.every(([, referrer]) => !referrer))
	assert.deepEqual(errors, [])
	console.log('PASS', ENGINE, BRAND, '320/390/1366 light, dark, stars, referrer, fallback')
} finally {
	await browser.close()
}
