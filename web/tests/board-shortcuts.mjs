/** Shortcuts operate only on the active real task in a disposable project.
 * Clipboard calls go to a local sink, never to the host's clipboard. */
import assert from 'node:assert/strict'
import { expect as baseExpect } from '@playwright/test'
import { browser, out, url, ENGINE, request } from './lab.mjs'
import { randomBytes } from 'node:crypto'
import { execFileSync } from 'node:child_process'
const expect = baseExpect.configure({ timeout: 11000 })
const who = {
	username: 'profile' + randomBytes(5).toString('hex'),
	password: randomBytes(20).toString('hex'),
}
execFileSync('python3', ['-B', '../tools/rewrite/settings/fixture.py'], { input: JSON.stringify(who) })
const { token } = await request('/login', who)
const call = (path, data) => request(path, data, token)
const errors = []
let state
async function exercise(width) {
	const touch = width < 500
	const page = await browser.newPage({
		locale: 'zh-CN',
		hasTouch: touch,
		isMobile: touch && ENGINE !== 'firefox',
		storageState: state,
		viewport: { width, height: width === 390 ? 844 : 720 },
	})
	const p = await call('/projects', { title: '试验台 · 快捷键与输入法' })
	const path = '/projects/' + p.id
	const v = p.views.find((view) => view.view_kind === 'kanban')
	const row = await call(path + '/tasks', { title: '获取测站记录' })
	const task = '/tasks/' + row.id
	const onBoard = url + path + '/' + v.id
	const writes = []
	page.setDefaultTimeout(11000)
	page.on('pageerror', (e) => errors.push(e.name))
	page.on('request', (req) => {
		const u = new URL(req.url())
		if (u.origin !== url && !['data:', 'blob:'].includes(u.protocol)) errors.push('external')
		if (u.pathname === '/api/v2' + task && req.method() !== 'GET') writes.push(req.method())
	})
	await page.addInitScript(() => {
		globalThis.pasteSink = []
		Object.defineProperty(navigator, 'clipboard', {
			value: {
				writeText: async (text) => {
					globalThis.pasteSink.push(text)
				},
			},
		})
	})
	const detail = page.locator('dialog.detail[open]')
	const title = detail.getByRole('button', { name: '任务快捷键', exact: true })
	const activate = (node) => (touch ? node.tap() : node.click())
	const open = async () => {
		await activate(page.locator('[data-card="' + row.id + '"] [data-open]'))
		await expect(detail.locator('.discussion')).toBeVisible()
	}
	const hot = async (key) => {
		await title.focus()
		await title.press(key)
	}
	const action = async (key) => {
		const [response] = await Promise.all([
			page.waitForResponse(
				(r) => r.request().method() === 'PATCH' && new URL(r.url()).pathname === '/api/v2' + task,
			),
			hot(key),
		])
		assert.equal(response.status(), 200)
		return response.json()
	}
	const shoot = async (label) => {
		await page.screenshot({ path: out + '/keys-' + width + '-' + label + '.png' })
		assert.ok(
			await page.evaluate(
				() =>
					document.documentElement.scrollWidth <= innerWidth + 1 &&
					[
						...document.querySelectorAll('dialog[open] .content,dialog[open] .inner,dialog[open] .tools'),
					].every((n) => n.scrollWidth <= n.clientWidth + 2),
			),
			label,
		)
	}
	const panel = page.locator('dialog.drive-ui[open]')
	try {
		if (!state) assert.equal((await page.request.post(url + '/api/v2/login', { data: who })).status(), 200)
		await page.goto(onBoard)
		await open()
		await hot('t')
		await hot('s')
		await expect(title).toHaveText('')
		await activate(title)
		await expect(panel.getByRole('checkbox')).not.toBeChecked()
		await panel.getByRole('checkbox').check()
		await page.keyboard.press('t')
		await page.keyboard.press('s')
		await shoot('help')
		await activate(panel.getByRole('button', { name: '返回任务' }))
		await expect(title).toBeFocused()
		assert.deepEqual(writes, [])
		await hot('?')
		await expect(panel.getByRole('checkbox')).toBeChecked()
		await page.keyboard.press('Escape')
		await expect(panel).toHaveCount(0)
		await title.evaluate((el) => el.dispatchEvent(new KeyboardEvent('keydown', { key: 't', bubbles: true })))
		assert.deepEqual(writes, [])
		await hot('.')
		await hot('Control+.')
		assert.deepEqual(await page.evaluate(() => globalThis.pasteSink), [
			row.identifier || '#' + (row.index || row.id),
			url + task,
		])
		const mac = await page.evaluate(() => /Mac|iP(ad|hone|od)/.test(navigator.platform))
		for (const [key, selector] of [
			['p', 'select'],
			['c', 'button.swatch'],
			['d', 'input[type=datetime-local]'],
			[mac ? 'Shift+r' : 'Alt+r', 'button.add'],
		]) {
			await hot(key)
			await expect(panel.locator(selector + ':focus')).toHaveCount(1)
			await page.keyboard.press('Escape')
			await expect(panel).toHaveCount(0)
		}
		for (const [key, name] of [
			['a', '搜索项目成员'],
			['l', '搜索标签'],
			['r', '搜索要关联的任务'],
		]) {
			await hot(key)
			const input = detail.getByLabel(name)
			await expect(input).toBeFocused()
			await input.pressSequentially('stre')
			await expect(input).toHaveValue('stre')
			await input.fill('')
		}
		await hot('m')
		await expect(panel).toHaveAttribute('aria-label', '移到其他项目')
		await page.keyboard.press('Escape')
		await hot(mac ? 'Backspace' : 'Delete')
		await expect(panel).toHaveAttribute('aria-label', '删除这项任务？')
		await page.keyboard.press('Escape')
		await expect(panel).toHaveCount(0)
		const choose = page.waitForEvent('filechooser')
		await hot('f')
		await (await choose).setFiles([])
		assert.deepEqual(writes, [])
		await hot('e')
		const editor = detail.locator('.description [contenteditable=true]')
		await expect(editor).toBeFocused()
		await editor.pressSequentially('stre')
		await editor.dispatchEvent('compositionstart', { data: 'zh' })
		await editor.press('Control+s')
		await page.waitForTimeout(140)
		assert.deepEqual(writes, [])
		await editor.dispatchEvent('compositionend', { data: '中' })
		const response = page.waitForResponse(
			(r) => r.request().method() === 'PATCH' && new URL(r.url()).pathname === '/api/v2' + task,
		)
		await editor.press('Control+s')
		assert.equal((await response).status(), 200)
		await activate(detail.locator('.description').getByRole('button', { name: '完成', exact: true }))
		await shoot('ready')
		assert.equal((await action('s')).is_favorite, true)
		await expect(detail.getByRole('button', { name: '收藏任务' })).toHaveAttribute('aria-pressed', 'true')
		await expect(detail.getByRole('button', { name: '收藏任务' })).toBeEnabled()
		assert.equal((await action('t')).done, true)
		await expect(detail.getByRole('button', { name: '收藏任务' })).toBeEnabled()
		await hot('u')
		await expect(detail).toHaveCount(0)
		await page.keyboard.press('t')
		assert.deepEqual(writes, ['PATCH', 'PATCH', 'PATCH'])
		const saved = await call(task)
		assert.equal(saved.done, true)
		assert.equal(saved.is_favorite, true)
		assert.match(saved.description, /stre/)
		state = await page.context().storageState()
		console.log(
			'PASS',
			ENGINE,
			width,
			'opt-in help, reader+IME guards, U/T/S/A/L/F/R/M/D/P/C/E, reminder, delete confirmation, copy, save',
		)
	} catch (error) {
		await page.screenshot({ path: out + '/keys-' + width + '-issue.png' })
		throw error
	} finally {
		await page.close()
	}
}
try {
	for (const width of [1366, 390, 320]) await exercise(width)
	assert.deepEqual(errors, [])
} finally {
	await browser.close()
}
