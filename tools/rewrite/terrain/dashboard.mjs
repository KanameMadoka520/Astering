import { build } from 'vite'
import { chromium, expect } from '@playwright/test'
import { mkdtempSync, mkdirSync } from 'node:fs'
import assert from 'node:assert/strict'
const { LAB_LOGIN } = process.env
assert.ok(LAB_LOGIN && process.env.DATABASE_URL?.endsWith('/candidate'))
const base = 'http://127.0.0.1:13457'
const out = process.env.TERRAIN_EVIDENCE ?? mkdtempSync('/tmp/astering-dashboard-')
mkdirSync(out, { recursive: true })
console.log('Saving dashboard views in', out)
const { output } = await build({ logLevel: 'error', build: { write: false } })
const files = new Map(
	output.map((asset) => ['/' + asset.fileName, asset.type === 'chunk' ? asset.code : asset.source]),
)
const types = {
	js: 'application/javascript',
	css: 'text/css',
	html: 'text/html; charset=utf-8',
	woff2: 'font/woff2',
	webp: 'image/webp',
	svg: 'image/svg+xml',
}
const browser = await chromium.launch()
const errors = []
async function check(width, height, lang = 'zh-CN') {
	const page = await browser.newPage({
		locale: lang,
		timezoneId: 'Asia/Shanghai',
		viewport: { width, height },
		hasTouch: width < 580,
		isMobile: width < 580,
	})
	page.setDefaultTimeout(7500)
	page.on('pageerror', (err) => errors.push(err.message))
	page.on('response', (response) => {
		if (response.status() >= 400 && !response.url().endsWith('/token/refresh'))
			console.log('HTTP', response.status(), new URL(response.url()).pathname)
	})
	await page.route('**/*', async (route) => {
		const url = new URL(route.request().url())
		if (url.origin !== base) return route.abort()
		if (url.pathname.startsWith('/api/')) return route.continue()
		const file = files.has(url.pathname) ? url.pathname : '/index.html'
		return route.fulfill({ contentType: types[file.split('.').at(-1)], body: files.get(file) })
	})
	async function capture(name) {
		await page.evaluate(() => document.fonts.ready)
		await page.waitForTimeout(380)
		await page.screenshot({ path: out + '/desk-' + width + '-' + name + '.png' })
		const size = await page.evaluate(() => {
			const root = document.querySelector('.desk')
			const map = document.querySelector('.map')
			return [
				root.scrollWidth - root.clientWidth,
				map?.clientWidth,
				map?.clientHeight,
				document.querySelector('[data-terrain]')?.dataset.terrain,
			]
		})
		console.log(width, name, 'overflow,width,height,mode', size)
		assert.equal(size[0], 0)
	}
	try {
		await page.goto(base)
		await page.locator('input[autocomplete=username]').fill('reader')
		await page.locator('#password').fill(LAB_LOGIN)
		await page.locator('button[type=submit]').click()
		await page.locator('.desk .next').first().waitFor()
		await page.locator('[data-station-index="1"]').waitFor()
		await capture('home')
		const choices = page.locator('[data-station-index]')
		const known = choices.filter({ hasText: /轨道观测|海岸测绘|地貌样本库|极地站/ })
		const project = (await known.count()) ? known.first() : choices.first()
		const tasks = page.waitForResponse((r) => /api\/v2\/projects\/\d+\/tasks\?/.test(r.url()))
		await project.click()
		const response = await tasks
		assert.equal(response.status(), 200)
		const next = (await response.json()).items?.[0]
		if (next) await expect(page.locator('.summary a')).toHaveText(next.title)
		else await page.locator('.summary strong').first().waitFor()
		await capture('selected')
		await page.locator('.date .cap button').click()
		const selects = page.locator('dialog[open] select')
		await selects.nth(0).selectOption('red')
		await selects.nth(1).selectOption('static')
		await capture('options')
		await page.keyboard.press('Escape')
		await page.locator('[data-terrain="static"]').waitFor()
		assert.equal(await page.locator('canvas').count(), 0)
		await capture('static')
		await page.reload()
		await page.locator('.desk .next').first().waitFor()
		await page.locator('.terrain.red[data-terrain="static"]').waitFor()
		await page.locator('[data-station-index="0"]').click()
		await page.locator('.summary').first().waitFor()
		await page.locator('.date .primary').click()
		await page.locator('[data-board]').waitFor()
		await page.goBack()
		await page.locator('.desk .next').first().waitFor()
		await page.locator('.identity').click()
		await page.getByText('退出登录').click()
		await page.locator('#password').waitFor()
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
}
