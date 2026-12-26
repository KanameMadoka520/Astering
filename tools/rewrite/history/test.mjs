import { createServer } from 'vite'
import { chromium, expect } from '@playwright/test'
import { mkdirSync, mkdtempSync } from 'node:fs'
import assert from 'node:assert/strict'
const { LAB_LOGIN } = process.env
assert.ok(LAB_LOGIN && process.env.DATABASE_URL?.endsWith('/candidate'))
const out = process.env.HISTORY_EVIDENCE ?? mkdtempSync('/tmp/astering-history-')
mkdirSync(out, { recursive: true })
console.log('Saving views in', out)
const server = await createServer({
	logLevel: 'error',
	server: { port: 13983, host: '127.0.0.1', strictPort: true, hmr: false },
})
await server.listen()
const browser = await chromium.launch()
const base = 'http://127.0.0.1:13457'
const errors = []
async function check(width, height) {
	const page = await browser.newPage({
		locale: 'zh-CN',
		timezoneId: 'Asia/Shanghai',
		viewport: { width, height },
		hasTouch: width < 580,
		isMobile: width < 580,
	})
	page.setDefaultTimeout(12000)
	// Serve the current Svelte source from a separate Vite port. Calls to the
	// isolated API keep their same-origin headers and exercise real CSRF checks.
	await page.route('**/*', async (route) => {
		const url = new URL(route.request().url())
		if (url.origin !== base) return route.abort()
		if (url.pathname.startsWith('/api/')) return route.continue()
		const response = await route.fetch({ url: 'http://127.0.0.1:13983' + url.pathname + url.search })
		return route.fulfill({ response })
	})
	page.on('pageerror', (err) => errors.push(err.message))
	page.on('response', (response) => {
		if (response.status() >= 400 && !response.url().endsWith('/token/refresh'))
			console.log('HTTP', response.status(), new URL(response.url()).pathname)
	})
	async function capture(name) {
		await page.evaluate(() => document.fonts.ready)
		await page.waitForTimeout(170)
		await page.screenshot({ path: out + '/history-' + width + '-' + name + '.png' })
		const size = await page.evaluate(() => {
			const root = document.querySelector('.history')
			return [
				root ? root.scrollWidth - root.clientWidth : 0,
				document.querySelectorAll('[data-day]').length,
				document.querySelectorAll('.history article').length,
			]
		})
		console.log(width, name, 'overflow,cells,rows', size)
		assert.equal(size[0], 0)
	}
	try {
		await page.goto(base + '/projects/history?year=2026')
		await page.locator('input[autocomplete=username]').fill('reader')
		await page.locator('#password').fill(LAB_LOGIN)
		const query = page.waitForResponse((r) => r.url().includes('/api/v2/projects/timeline?'))
		await page.locator('button[type=submit]').click()
		const first = await query
		assert.equal(first.status(), 200)
		const data = await first.json()
		assert.ok(data.dated_tasks > 0)
		console.log(
			'Dated tasks,scheduled days,deadline only',
			data.dated_tasks,
			data.scheduled_days,
			data.deadline_only_tasks,
		)
		await page.locator('.history article').first().waitFor()
		await capture('home')
		const annual = page.locator('.stats')
		const summary = await annual.textContent()
		const day = page.locator('[data-day].due').first()
		if (!(await day.count())) await page.getByRole('button', { name: '12月', exact: true }).click()
		await day.waitFor()
		const date = await day.getAttribute('data-day')
		await day.click()
		await page.waitForURL((u) => u.searchParams.get('day') === date)
		await page.locator('.history [inert]').waitFor({ state: 'detached' })
		assert.equal(await annual.textContent(), summary)
		await capture('day')
		await page.getByRole('button', { name: '全年记录' }).click()
		await page.getByRole('button', { name: '12月', exact: true }).click()
		await page.waitForURL((u) => u.searchParams.get('month') === '12')
		await expect(page.locator('[data-day]')).toHaveCount(31)
		const cell = page.locator('[data-day="2026-12-01"]')
		await cell.press('ArrowDown')
		await expect(page.locator('[data-day="2026-12-08"]')).toBeFocused()
		await capture('month')
		await page.getByRole('button', { name: '全年区间' }).click()
		await page.locator('.history [inert]').waitFor({ state: 'detached' })
		await page.locator('.history article summary').first().click()
		await capture('details')
		await page.getByRole('searchbox', { name: '搜索项目' }).fill('海岸测绘')
		await page.waitForURL((u) => u.searchParams.get('q') === '海岸测绘')
		await expect(page.locator('.history article')).toHaveCount(1)
		await page.getByRole('button', { name: '清除筛选' }).click()
		const events = page.waitForResponse((r) => r.url().includes('/api/v2/projects/history?'))
		await page.getByRole('link', { name: '项目里程碑' }).click()
		const life = await events
		assert.equal(life.status(), 200)
		const result = await life.json()
		await page.locator('.history [inert]').waitFor({ state: 'detached' })
		await page.locator('.history .quality').first().waitFor()
		await capture('lifecycle')
		if (result.unknown) {
			await page.getByRole('button', { name: /日期未知/ }).click()
			await page.waitForURL((u) => u.searchParams.get('unknown') === 'true')
			await page.locator('.history [inert]').waitFor({ state: 'detached' })
			await expect(page.locator('.history ol time').first()).toHaveText('日期未知')
			await capture('undated')
			await page.getByRole('button', { name: '全年记录' }).click()
		}
		await page.getByLabel('事件类型').selectOption('all')
		await page.waitForURL((u) => u.searchParams.get('kind') === 'all')
		await page.reload()
		await page.getByLabel('事件类型').waitFor()
		await expect(page.getByLabel('事件类型')).toHaveValue('all')
		await page.getByRole('link', { name: '计划进展' }).click()
		await page.locator('.history article').first().waitFor()
		await page.getByLabel('上一年').click()
		await page.waitForURL((u) => u.searchParams.get('year') === '2025')
		await page.locator('.history [inert]').waitFor({ state: 'detached' })
		await capture('empty')
		await page.getByLabel('下一年').click()
		await page.locator('.history article').first().waitFor()
		await page.locator('.history article a').first().click()
		await page.locator('[data-board]').waitFor()
		await page.goBack()
		await page.locator('.history article').first().waitFor()
	} catch (error) {
		await capture('failure')
		console.log('Page errors', errors)
		throw error
	} finally {
		if (await page.locator('.identity').count()) {
			await page.keyboard.press('Escape')
			await page.locator('.identity').click()
			await page.getByText('退出登录').click()
			await page.locator('#password').waitFor()
		}
		await page.close()
	}
}
try {
	for (const [w, h] of [
		[1440, 900],
		[390, 844],
		[320, 640],
		[768, 960],
	])
		await check(w, h)
	assert.deepEqual(errors, [])
} finally {
	await browser.close()
	await server.close()
}
