import { chromium, webkit, firefox, expect as baseExpect } from '@playwright/test'
import assert from 'node:assert/strict'
const {
	LAB_ORIGIN: base,
	ENGINE = 'chromium',
	WALK_OUTPUT: folder,
	ASTERING_LAB_DIR,
	PROJECT: id,
} = process.env
assert.ok(/^http:\/\/127\.0\.0\.1:\d+$/.test(base) && /^\d+$/.test(id))
assert.ok(ASTERING_LAB_DIR && folder.startsWith(ASTERING_LAB_DIR + '/photos-'))
const browser = await { chromium, webkit, firefox }[ENGINE].launch({
	executablePath: process.env.BROWSER_PATH,
})
const expect = baseExpect.configure({ timeout: 9500 })
async function run(width, height) {
	const touch = width < 600,
		zh = width !== 390
	const ctx = await browser.newContext({
		locale: zh ? 'zh-CN' : 'en',
		timezoneId: 'Asia/Shanghai',
		viewport: { width, height },
		hasTouch: touch,
		isMobile: touch && ENGINE !== 'firefox',
	})
	const p = await ctx.newPage()
	p.setDefaultTimeout(12800)
	const ui = (cn, en) => (zh ? cn : en)
	const tap = (t) => (touch ? t.tap() : t.click())
	const errors = [],
		visits = []
	p.on('pageerror', (e) => errors.push(e.name))
	p.on('request', (req) => {
		const u = new URL(req.url())
		if (u.origin !== base && !['data:', 'blob:'].includes(u.protocol)) errors.push('external')
	})
	p.on('response', (r) => {
		if (r.url().includes('unsplash'))
			visits.push([r.request().method(), new URL(r.url()).pathname.split('/').pop(), r.status()])
	})
	const photos = p.locator('.photos')
	const query = photos.getByRole('searchbox')
	const clickPage = (name) => tap(photos.getByRole('button', { name, exact: true }))
	try {
		const login = await ctx.request.post(base + '/api/v2/login', {
			data: { username: 'survey5678', password: 'survey5678' },
		})
		assert.equal(login.status(), 200)
		const profile = await ctx.request.get(base + '/api/v2/user', {
			headers: { Authorization: 'Bearer ' + (await login.json()).token },
		})
		assert.equal(profile.status(), 200)
		const account = await profile.json()
		const saved = ['zh-CN', 'en'].includes(account.settings?.language) ? account.settings.language : 'auto'
		const pref = 'astering.ui.person.' + account.id + '.lang.' + saved
		await ctx.addInitScript(
			([key, value]) => localStorage.setItem(key, value),
			[pref, ui('zh-CN', 'en')],
		)
		await p.goto(base + '/projects/' + id + '/settings/background')
		await query.fill('北站观测')
		await query.press('Enter')
		const next = ui('下一页', 'Next')
		const preview = photos.getByRole('button', { name: /^(预览|Preview) / })
		await expect(preview).toBeVisible()
		await preview.scrollIntoViewIfNeeded()
		await expect.poll(() => preview.locator('img').evaluate((n) => n.naturalWidth)).toBe(48)
		await expect(photos.locator('a').first()).toHaveAttribute('target', '_blank')
		await clickPage(next)
		await expect(photos.getByRole('button', { name: next, exact: true })).toBeDisabled()
		await clickPage(ui('上一页', 'Previous'))
		await expect(photos.getByRole('button', { name: next, exact: true })).toBeEnabled()
		await tap(preview)
		const apply = p.getByRole('button', { name: ui('应用背景', 'Apply background'), exact: true })
		await expect(apply).toBeEnabled()
		await apply.scrollIntoViewIfNeeded()
		await p.screenshot({ path: folder + '/' + width + '-preview.png' })
		const applied = p.waitForResponse(
			(r) => r.request().method() === 'PUT' && r.url().endsWith('/backgrounds/unsplash'),
		)
		await tap(apply)
		assert.equal((await applied).status(), 200)
		await expect(
			p.getByRole('button', { name: ui('移除背景', 'Remove background'), exact: true }),
		).toBeVisible()
		assert(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
		assert.deepEqual(errors, [])
		assert(visits.some((r) => r[1] === 'thumb' && r[2] === 200))
		assert(visits.some((r) => r[1] === 'PX_1' && r[2] === 200))
		assert.equal(visits.filter((r) => r[1] === 'search' && r[2] === 200).length, 3)
		console.log('PASS', ENGINE, width, 'local provider, paging, thumbnail, preview, assignment')
	} catch (e) {
		console.log('observed', visits, errors)
		await p.screenshot({ path: folder + '/' + width + '-failure.png' })
		throw e
	} finally {
		await ctx.close()
	}
}
try {
	for (const dims of [
		[1366, 820],
		[390, 844],
		[320, 640],
	])
		await run(...dims)
} finally {
	await browser.close()
}
