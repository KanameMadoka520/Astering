/** Called only by the synthetic Rust fixture assistant_board_journey. */
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { renameSync } from 'node:fs'
import { chromium, expect as baseExpect } from '@playwright/test'

const { PROFILE_WIDTH, PROJECT, VIEW, TARGET, TITLE, BEFORE, PASS, WALK_OUTPUT } = process.env
const width = Number(PROFILE_WIDTH)
assert.ok((width === 390 || width === 1366) && WALK_OUTPUT && PASS)
for (const value of [PROJECT, VIEW, TARGET]) assert.match(value, /^\d+$/)
const viewport = { width, height: width === 390 ? 844 : 820 }
const mobile = width === 390
const base = 'http://127.0.0.1:13789'
const expect = baseExpect.configure({ timeout: 9500 })
const browser = await chromium.launch({ executablePath: process.env.BROWSER_PATH })
const context = await browser.newContext({
	locale: 'zh-CN',
	timezoneId: 'Asia/Shanghai',
	viewport,
	hasTouch: mobile,
	isMobile: mobile,
	recordVideo: { dir: WALK_OUTPUT, size: viewport },
})
const page = await context.newPage()
const clip = page.video()
const failed = []
const mark = (label) => join(WALK_OUTPUT, `assistant-` + width + '-' + label + '.png')
const step = async (label, delay = 800) => {
	await page.waitForTimeout(delay)
	assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), label)
	await page.screenshot({ path: mark(label) })
	console.log(width, label)
}
const choose = async (item) => {
	await item.scrollIntoViewIfNeeded()
	if (mobile) return item.tap()
	const box = await item.boundingBox()
	await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2, { steps: 10 })
	await page.waitForTimeout(120)
	await item.click()
}
let navigations = 0,
	events = 0
page.setDefaultTimeout(10500)
page.on('pageerror', (e) => failed.push(e.name))
page.on('request', (req) => {
	const url = new URL(req.url())
	if (url.origin !== base && !['data:', 'blob:'].includes(url.protocol)) failed.push('external')
	if (req.isNavigationRequest() && req.frame() === page.mainFrame()) navigations++
	if (url.pathname.endsWith('/events') && url.pathname.includes('/ai/conversations/')) events++
})
page.on('response', (res) => {
	if (res.status() >= 500) failed.push('http-' + res.status())
})
try {
	const login = await context.request.post(base + '/api/v2/login', {
		data: { username: 'synthetic-72', password: PASS },
	})
	assert.equal(login.status(), 200)
	const target = base + '/projects/' + PROJECT + '/' + VIEW
	await page.goto(target)
	const card = page.locator('[data-card="' + TARGET + '"]')
	await expect(card).toContainText(BEFORE)
	const grid = await card.locator('xpath=ancestor::*[@data-lane]').first().elementHandle()
	await step('board')
	await choose(page.locator('.ar-open'))
	const dock = page.locator('.ar-dock')
	const menu = page.locator('.ar-config[open]')
	await choose(dock.locator('.ar-profile'))
	await menu.locator('select').first().selectOption('plan')
	await choose(menu.locator('button.solid'))
	const field = dock.locator('.ar-composer textarea')
	await field.focus()
	for (const c of '请把「' + BEFORE + '」改名为「' + TITLE + '」，其他内容不变。') {
		await page.keyboard.insertText(c)
		await page.waitForTimeout(42)
	}
	await step('request', 550)
	await choose(dock.locator('.ar-composer .ar-send'))
	await choose(dock.locator('.ar-waiting button.solid'))
	await expect(menu.locator('[data-rename-review]')).toContainText(TITLE)
	await expect(menu.locator('[data-rename-review]')).toContainText(BEFORE)
	await expect(menu.locator('textarea')).toBeHidden()
	await expect(card).toContainText(BEFORE)
	await step('review', 1500)
	if (!mobile) {
		await choose(menu.locator('summary'))
		await expect(menu.locator('textarea')).toBeVisible()
		await expect(menu.locator('textarea')).toHaveValue(new RegExp(TITLE))
		await choose(menu.locator('summary'))
	}
	await choose(menu.locator('button.solid'))
	await expect(dock.locator('.ar-content').last()).toContainText('已更新任务标题为「' + TITLE + '」')
	await expect(card).toContainText(TITLE)
	await step('changed', 1250)
	await choose(dock.locator(':scope > header button:has(.lucide-minus)'))
	await expect(card).toBeVisible()
	await step('confirmed', 1550)
	assert.ok(await grid.evaluate((e) => e.isConnected), 'column was remounted')
	assert.equal(navigations, 1)
	assert.ok(events > 0)
	assert.deepEqual(failed, [])
	console.log('PASS streamed reply and local board update', width, events)
} catch (e) {
	await page.screenshot({ path: mark('failure') }).catch(() => {})
	throw e
} finally {
	await context.close()
	await browser.close()
	renameSync(await clip.path(), join(WALK_OUTPUT, 'assistant-' + width + '.webm'))
}
