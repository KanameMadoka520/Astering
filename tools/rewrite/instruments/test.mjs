/** Dashboard and navigation instruments. Only a disposable Rust candidate. */
import { chromium, expect as baseExpect } from '@playwright/test'
import { randomBytes } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync } from 'node:fs'
import assert from 'node:assert/strict'
const { LAB_ORIGIN: base } = process.env
assert.ok(process.env.DATABASE_URL?.endsWith('/candidate') && /^http:\/\/127\.0\.0\.1:\d+$/.test(base))
const expect = baseExpect.configure({ timeout: 11000 })
const login = {
	username: 'profile' + randomBytes(5).toString('hex'),
	password: randomBytes(20).toString('hex'),
}
const out = process.env.METER_EVIDENCE ?? mkdtempSync('/tmp/astering-meters-')
mkdirSync(out, { recursive: true })
execFileSync('python3', ['-B', '../tools/rewrite/settings/fixture.py'], { input: JSON.stringify(login) })
const browser = await chromium.launch()
const failures = []
let storageState
const tests = [
	[1366, 720],
	[320, 640],
	[390, 844],
	[768, 915],
	[900, 845],
	[2048, 1070],
]
try {
	for (const [width, height] of tests) {
		const ctx = await browser.newContext({
			locale: 'zh-CN',
			viewport: { width, height },
			storageState,
			isMobile: width < 600,
			hasTouch: width < 600,
			reducedMotion: 'reduce',
		})
		const p = await ctx.newPage()
		const home = p.locator('.desk button.home')
		const popup = p.getByRole('dialog', { name: '服务器负载' })
		const btn = (scope, name) => scope.getByRole('button', { name, exact: true })
		let sampled = 0,
			checked = 0
		p.on('pageerror', (err) => failures.push(err.name))
		p.on('request', (req) => {
			const url = new URL(req.url())
			if (url.origin !== base && !['data:', 'blob:'].includes(url.protocol)) failures.push('external')
		})
		p.on('response', (resp) => {
			if (new URL(resp.url()).pathname === '/api/v2/system/status' && resp.ok()) sampled++
		})
		await p.route('**/web-version.json', async (route) => {
			const headers = await route.request().allHeaders()
			if (headers.authorization || headers.cookie || headers.referer) failures.push('credentialed-marker')
			checked++
			if (width === 1366 || width === 320) return route.fulfill({ json: { version: '3.0.1' } })
			return route.fulfill({ json: { version: 'v3.0.0-dev' } })
		})
		const shot = async (label) => {
			const fit = await p.evaluate(
				() =>
					document.documentElement.scrollWidth <= innerWidth + 1 &&
					[...document.querySelectorAll('dialog[open],.mast,.release')].every(
						(e) => e.scrollWidth <= e.clientWidth + 2,
					),
			)
			assert.ok(fit, width + ' overflow at ' + label)
			await p.screenshot({ path: out + '/meters-' + width + '-' + label + '.png', animations: 'disabled' })
			console.log(width, label)
		}
		await p.goto(base + '/')
		if (!storageState) {
			await p.locator('input[autocomplete=username]').fill(login.username)
			await p.locator('#password').fill(login.password)
			await p.locator('button[type=submit]').click()
			await home.waitFor()
			storageState = await ctx.storageState()
		}
		await home.waitFor()
		await expect.poll(() => sampled).toBe(1)
		await shot('dashboard')
		await home.click()
		await expect(popup).toContainText('GPU')
		await expect(popup).toContainText('Astering')
		await popup.locator('summary').click()
		await popup.evaluate((d) => d.scrollTo(0, 0))
		await shot('status')
		if (width === 1366) {
			await btn(popup, '刷新').click()
			await expect.poll(() => sampled).toBeGreaterThan(1)
			await p.evaluate(() => {
				Object.defineProperty(document, 'hidden', { value: true, configurable: true })
				document.dispatchEvent(new Event('visibilitychange'))
			})
			await p.waitForTimeout(300)
			const n = sampled
			await p.waitForTimeout(5400)
			assert.equal(sampled, n)
			await p.evaluate(() => {
				delete document.hidden
				document.dispatchEvent(new Event('visibilitychange'))
			})
			await expect.poll(() => sampled).toBeGreaterThan(n)
		}
		await p.keyboard.press('Escape')
		await expect(popup).toHaveCount(0)
		const mobile = await btn(p, '打开导航').isVisible()
		if (mobile) await btn(p, '打开导航').click()
		else if (await p.locator('#rail button.short').isVisible()) await btn(p, '切换侧栏').click()
		const rail = mobile ? p.locator('dialog.side') : p.locator('#rail')
		const meter = btn(rail, '服务器负载')
		await meter.scrollIntoViewIfNeeded()
		await shot('rail')
		await meter.click()
		await expect(popup).toContainText('GPU')
		await btn(popup, '关闭').click()
		await expect(popup).toHaveCount(0)
		if (mobile) await p.keyboard.press('Escape')
		if (width === 1366 || width === 320) {
			await expect.poll(() => checked).toBe(1)
			const bar = p.locator('.release')
			await expect(bar).toContainText('3.0.1')
			await shot('version')
			await btn(bar, '稍后').click()
			await expect(bar).toHaveCount(0)
		}
		if (width === 390) {
			await expect.poll(() => checked).toBe(1)
			await p.waitForTimeout(120)
			await expect(p.locator('.release')).toHaveCount(0)
		}
		assert.deepEqual(failures, [])
		storageState=await ctx.storageState()
		await ctx.close()
	}
} finally {
	await browser.close()
}
