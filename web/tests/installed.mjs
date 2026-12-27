/** File delivery and installed shortcuts against the real Rust router. */
import { chromium, webkit } from '@playwright/test'
import assert from 'node:assert/strict'
const { LAB_ORIGIN: home, LAB_LOGIN, ENGINE = 'chromium', BROWSER_PATH } = process.env
assert.ok(/^http:\/\/127\.0\.0\.1:\d+$/.test(home))
assert.ok(LAB_LOGIN)
const browser = await { chromium, webkit }[ENGINE].launch({ executablePath: BROWSER_PATH })
try {
	for (const width of ENGINE === 'chromium' ? [1366, 390] : [320]) {
		const mobile = width < 600
		const context = await browser.newContext({
			viewport: { width, height: width === 320 ? 640 : 844 },
			hasTouch: mobile,
			isMobile: mobile,
			locale: 'zh-CN',
			timezoneId: 'Asia/Shanghai',
		})
		const login = await context.request.post(home + '/api/v2/login', {
			data: { username: 'mapper', password: LAB_LOGIN },
		})
		assert.equal(login.status(), 200)
		const page = await context.newPage()
		const errors = []
		page.on('pageerror', (error) => errors.push(error.name))
		page.setDefaultTimeout(15000)
		try {
			for (const [shortcut, days] of [
				['week', 7],
				['month', 30],
			]) {
				const tasks = page.waitForResponse((r) => new URL(r.url()).pathname === '/api/v2/tasks' && r.ok())
				await page.goto(home + '/tasks/by/' + shortcut)
				await page.locator('.calendar-screen .cal-controls select').first().waitFor()
				assert.equal(
					await page.locator('.calendar-screen .cal-controls select').first().inputValue(),
					'next' + days + 'Days',
				)
				await tasks
				const url = new URL(page.url())
				assert.equal(url.pathname, '/tasks/by/upcoming')
				assert.equal(url.searchParams.get('to'), 'now+' + days + 'd')
				assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
				await page.waitForFunction(() => navigator.serviceWorker?.controller?.state === 'activated')
				assert.equal(await page.locator('link[rel="manifest"]').getAttribute('href'), '/manifest.webmanifest')
			}
			await page.goto(home + '/projects/9/64')
			await page.locator('[data-card]').first().waitFor()
			const entries = await page.evaluate(async () => {
				const cacheNames = await caches.keys()
				const urls = []
				for (const name of cacheNames)
					for (const req of await (await caches.open(name)).keys()) {
						const u = new URL(req.url)
						if (u.origin !== location.origin || u.search || !u.pathname.startsWith('/assets/'))
							throw Error('non-static cache')
						urls.push(u.pathname)
					}
				return [cacheNames.length, urls.length]
			})
			assert.equal(entries[0], 1)
			assert.ok(entries[1] > 1)
			assert.deepEqual(errors, [])
			console.log(
				'PASS',
				ENGINE,
				width,
				'legacy shortcuts, navigation, controller, static-only entries',
				entries[1],
			)
		} finally {
			await context.close()
		}
	}
} finally {
	await browser.close()
}
