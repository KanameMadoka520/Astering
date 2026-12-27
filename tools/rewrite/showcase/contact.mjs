import { chromium, firefox, webkit, expect } from '@playwright/test'
import assert from 'node:assert/strict'
const { BASE, OUT, LAB_LOGIN } = process.env
assert.ok(/^http:\/\/127\.0\.0\.1:\d+$/.test(BASE))
for (const [engine, width, height] of [
	[chromium, 1366, 850],
	[webkit, 390, 844],
	[firefox, 320, 700],
]) {
	const env = { ...process.env }
	delete env.LAB_LOGIN
	if (engine !== chromium) {
		for (const [key, value] of Object.entries(process.env))
			if (key.startsWith('BROWSER_')) env[key.slice(8)] = value
	}
	const browser = await engine.launch({
		env,
		executablePath: engine === webkit ? process.env.WEBKIT_EXECUTABLE : undefined,
	})
	const ctx = await browser.newContext({
		locale: 'zh-CN',
		timezoneId: 'America/New_York',
		viewport: { width, height },
		hasTouch: width < 600,
		serviceWorkers: 'block',
	})
	const page = await ctx.newPage()
	page.setDefaultTimeout(25000)
	const errors = []
	page.on('pageerror', (err) => errors.push(err.name))
	await ctx.route('**/*', (route) =>
		new URL(route.request().url()).origin === BASE ? route.continue() : route.abort(),
	)
	try {
		const url = BASE + '/user/settings/showcase'
		await page.goto(url)
		await page.locator('input[autocomplete=username]').fill('mapper')
		await page.locator('#password').fill(LAB_LOGIN)
		await page.locator('button[type=submit]').click()
		await page.locator('input[autocomplete=username]').waitFor({ state: 'hidden' })
		if (page.url() !== url) await page.goto(url)
		const ui = page.locator('.showcase-editor')
		const days = ui.locator('.week input')
		const title = ui.getByLabel(/页面标题|Page title/)
		const verify = async () => {
			await ui.waitFor()
			await expect(days).toHaveCount(7)
			await expect(ui.locator('.week input:checked')).toHaveCount(0)
			await expect(ui.getByText(/未选择可联系日|No contact days/)).toBeVisible()
			assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1))
		}
		await verify()
		await ui.locator('.week label').first().click()
		await expect(ui.locator('.week input:checked')).toHaveCount(1)
		await ui.locator('.week label').first().click()
		await verify()
		await title.fill('PRIVATE ' + width)
		const saved = page.waitForResponse(
			(r) => r.request().method() === 'POST' && r.url() === BASE + '/api/v2/showcase/settings',
		)
		await ui.getByRole('button', { name: /保存草稿|Save draft/ }).click()
		const res = await saved
		assert.equal(res.status(), 200)
		assert.deepEqual(res.request().postDataJSON().weekdays, [])
		assert.equal((await res.json()).published.weekdays, null)
		await page.reload()
		await verify()
		await expect(title).toHaveValue('PRIVATE ' + width)
		await ui.locator('.week').scrollIntoViewIfNeeded()
		await page.screenshot({ path: OUT + '/' + width + '.png' })
		assert.deepEqual(errors, [])
		console.log('PASS', engine.name(), width)
	} finally {
		await browser.close()
	}
}
