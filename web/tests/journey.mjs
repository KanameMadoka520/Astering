import { chromium, webkit, firefox, expect } from '@playwright/test'
import { mkdirSync } from 'node:fs'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'

const { LAB_LOGIN, ASTERING_LAB_DIR, ENGINE = 'chromium' } = process.env
assert.ok(LAB_LOGIN && ASTERING_LAB_DIR && process.env.DATABASE_URL?.endsWith('/candidate'))
const url = 'http://127.0.0.1:13457'
const out = ASTERING_LAB_DIR + '/journey/' + ENGINE
mkdirSync(out, { recursive: true })
const engine = { chromium, webkit, firefox }[ENGINE]
const browser = await engine.launch({ executablePath: process.env.BROWSER_PATH })
const errors = []
async function login(page, username) {
	await page.locator('input[autocomplete=username]').fill(username)
	await page.locator('#password').fill(LAB_LOGIN)
	await page.locator('button[type=submit]').click()
	await page.locator('.identity').waitFor()
}
async function shot(page, name) {
	await page.evaluate(() => document.fonts.ready)
	await page.evaluate(() =>
		Promise.all(
			document
				.getAnimations()
				.filter((a) => a.effect?.getTiming().iterations !== Infinity)
				.map((a) => a.finished.catch(() => {})),
		),
	)
	await page.screenshot({ path: out + '/' + name + '.png' })
	assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false, name)
}
async function go(layout, width, username = 'editor') {
	const p = await browser.newPage({
		locale: 'zh-CN',
		timezoneId: 'Asia/Shanghai',
		viewport: { width, height: width < 600 ? 840 : 900 },
		hasTouch: width < 600,
	})
	const tag = layout + '-' + width
	p.setDefaultTimeout(7500)
	p.on('pageerror', (err) => errors.push(err.message.slice(0, 200)))
	p.on('response', (r) => {
		if (r.status() >= 400 && !r.url().endsWith('/token/refresh'))
			console.log('HTTP', r.status(), new URL(r.url()).pathname)
	})
	try {
		await p.goto(url)
		await p.locator('#password').waitFor()
		await shot(p, tag + '-login')
		await login(p, username)
		await p.locator('.record').first().waitFor()
		await shot(p, tag + '-home')
		const line = p.locator('.record').filter({ hasText: '轨道观测与资料整理' })
		if (!(await line.count())) await p.locator('section.compact a[href="/projects"]').click()
		await line.click()
		await p.locator('[data-card]').first().waitFor()
		const boardUrl = p.url()
		if (layout === 'ledger') await p.goto(boardUrl + '?layout=ledger')
		await p.locator('[data-card]').first().waitFor()
		await shot(p, tag + '-board')
		const title = '复核剖面图 ' + randomUUID().slice(-6)
		const lane = p.locator('[data-lane]').first()
		await lane.locator('[data-add]').click()
		const entry = lane.locator('.composer textarea')
		await entry.fill(title)
		const created = p.waitForResponse((r) => r.request().method() === 'POST' && r.url().endsWith('/tasks'))
		await entry.press('Enter')
		const res = await created
		assert.equal(res.status(), 201)
		const { id } = await res.json()
		const item = p.locator('[data-card="' + id + '"]')
		await expect(item).toContainText(title)
		const from = await lane.getAttribute('data-lane')
		if (await entry.isVisible()) await entry.press('Escape')
		await item.locator('[data-open]').click()
		await expect(p).toHaveURL(new RegExp('task=' + id))
		await p.locator('dialog[open]').first().waitFor()
		await shot(p, tag + '-detail')
		await p.goBack()
		await expect(p.locator('dialog[open]')).toHaveCount(0)
		await item.locator('[data-move]').click()
		const target = p.locator('[data-destination]:not([data-destination="' + from + '"])').first()
		await target.waitFor()
		const dest = await target.getAttribute('data-destination')
		const moved = p.waitForResponse((r) => r.request().method() === 'PUT' && r.url().endsWith('/tasks'))
		await target.click()
		assert.equal((await moved).status(), 200)
		await expect(p.locator('[data-lane="' + dest + '"] [data-card="' + id + '"]')).toBeVisible()
		await p.reload()
		await p.locator('[data-card]').first().waitFor()
		const after = p.locator('[data-lane="' + dest + '"] [data-card="' + id + '"]')
		if (!(await after.count())) await p.locator('[data-station="' + dest + '"]').click()
		await expect(after).toContainText(title)
		const updated = p.waitForResponse(
			(r) => r.request().method() === 'PATCH' && r.url().endsWith('/tasks/' + id),
		)
		await after.locator('.tick').click()
		const change = await updated
		assert.equal(change.status(), 200)
		const record = await change.json()
		assert.equal(record.done, true)
		const completed = record.buckets[0].id
		await expect(after).toHaveCount(0)
		await p.locator('[data-station="' + completed + '"]').click()
		await expect(p.locator('[data-card="' + id + '"] .tick')).toHaveAttribute('aria-checked', 'true')
		await p.locator('.identity').click()
		await p.getByText('记住此账号并切换').click()
		await p.locator('input[autocomplete=username]').waitFor()
		await expect(p.locator('.remember')).toContainText(username)
		await login(p, 'visitor')
		await expect(p.locator('.record').first()).toBeVisible()
		assert.equal(await p.getByText('轨道观测与资料整理').count(), 0)
		await p.goto(boardUrl)
		await expect(p.getByText(/页面不存在或/)).toBeVisible()
		assert.equal(await p.locator('[data-card]').count(), 0)
		await p.locator('.identity').click()
		await p.getByText('记住此账号并切换').click()
		await p.locator('.remember .action').filter({ hasText: username }).click()
		await expect(p.locator('.record').filter({ hasText: '轨道观测与资料整理' })).toBeVisible()
		await p.locator('.identity').click()
		await p.getByText('退出登录').click()
		await expect(p.locator('#password')).toBeVisible()
		assert.deepEqual(errors, [])
		console.log(
			tag,
			'login, board, create, detail, back, move, reload, complete, private switch and logout OK',
		)
	} catch (error) {
		await shot(p, tag + '-error')
		console.log('Page errors', errors)
		throw error
	} finally {
		await p.close()
	}
}
try {
	await go('rail', 1440)
	await go('ledger', 1440)
	await go('rail', 390)
	await go('ledger', 320)
} finally {
	await browser.close()
}
