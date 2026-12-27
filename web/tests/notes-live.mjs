/** Run only via live::tests::browser::notes_browser_journey.
 * Chromium captures PCM from a fake microphone. Only the ASR and LLM are fixtures.
 */
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { renameSync } from 'node:fs'
import { chromium, expect as baseExpect } from '@playwright/test'

const { PROFILE_WIDTH, NOTE, PASS, WALK_OUTPUT } = process.env
const width = Number(PROFILE_WIDTH)
assert.ok([320, 390, 1366].includes(width) && PASS && WALK_OUTPUT)
assert.match(NOTE, /^\d+$/)
const viewport = { width, height: width === 320 ? 640 : width === 390 ? 844 : 820 }
const mobile = width < 600
const base = 'http://127.0.0.1:13789'
const expect = baseExpect.configure({ timeout: 12500 })
const browser = await chromium.launch({
	executablePath: process.env.BROWSER_PATH,
	args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'],
})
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
const errors = []
const mark = (name) => join(WALK_OUTPUT, 'notes-' + width + '-' + name + '.png')
const step = async (label, delay = 670) => {
	await page.waitForTimeout(delay)
	assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), label)
	await page.screenshot({ path: mark(label) })
	console.log(width, label)
}
const button = (name) => page.getByRole('button', { name, exact: true })
const choose = async (item) => {
	await item.scrollIntoViewIfNeeded()
	if (mobile) await item.tap()
	else await item.click()
}
const path = '/notes/' + NOTE
let sockets = 0,
	pcm = 0,
	closed = 0,
	navigations = 0,
	writes = 0
page.setDefaultTimeout(11000)
page.on('pageerror', (e) => errors.push(e.name))
page.on('response', (res) => {
	if (res.status() >= 500) errors.push('http-' + res.status())
})
page.on('request', (req) => {
	const url = new URL(req.url())
	if (url.origin !== base && !['data:', 'blob:'].includes(url.protocol)) errors.push('offsite')
	if (req.isNavigationRequest() && req.frame() === page.mainFrame()) navigations++
	if (url.pathname.endsWith('/apply') && req.method() === 'POST') writes++
})
page.on('websocket', (socket) => {
	if (socket.url() !== 'ws://127.0.0.1:13789/api/v2/notes/live') return
	sockets++
	socket.on('framesent', ({ payload }) => {
		if (Buffer.isBuffer(payload)) pcm += payload.length
	})
	socket.on('close', () => closed++)
})
try {
	const login = await context.request.post(base + '/api/v2/login', {
		data: { username: 'synthetic-71', password: PASS },
	})
	assert.equal(login.status(), 200)
	await page.goto(base + path + '?section=transcript')
	await expect(button('开始听写')).toBeVisible()
	await step('ready')
	await choose(button('开始听写'))
	await expect.poll(() => pcm).toBeGreaterThan(3200)
	await choose(button('展开录音仪'))
	await step('live', 1500)
	await choose(button('收起录音仪'))
	await choose(button('结束'))
	await expect(button('开始听写')).toBeEnabled()
	await expect.poll(() => closed).toBe(1)
	await expect(page.locator('[data-segment]')).toHaveCount(1)
	await expect(page.locator('[data-segment]')).toContainText('语音转写')
	await step('segment')
	await choose(button('整理'))
	await page.locator('.organize select').first().selectOption('transcript')
	await choose(button('开始整理'))
	await expect(page.locator('.organize')).toContainText('整理结果')
	await expect(button('追加到正文')).toBeEnabled()
	await step('review')
	await choose(button('追加到正文'))
	await step('confirm', 400)
	assert.equal(writes, 0)
	await choose(button('确认'))
	await expect(page.locator('.organize')).toHaveCount(0)
	await choose(button('正文'))
	const article = page.getByLabel('笔记正文', { exact: true })
	await expect(article).toHaveValue(/码头集合。[\s\S]*整理结果/)
	await step('saved', 900)
	assert.deepEqual(errors, [])
	assert.equal(writes, 1)
	assert.equal(sockets, 1)
	assert.equal(navigations, 1)
	console.log(width, 'bytes sent', pcm, 'saved once, no reload')
} catch (err) {
	await page.screenshot({ path: mark('failure') }).catch(() => {})
	console.error('Notes integration failed', width, errors, sockets, pcm, closed)
	throw err
} finally {
	await context.close()
	if (clip) renameSync(await clip.path(), join(WALK_OUTPUT, 'notes-' + width + '.webm'))
	await browser.close()
}
