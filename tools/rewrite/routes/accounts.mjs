/** Synthetic candidate only. No real credentials, production hosts, screenshots of login fields or raw request logs. */
import { chromium, expect as baseExpect } from '@playwright/test'
import { randomBytes } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { mkdirSync } from 'node:fs'
import assert from 'node:assert/strict'
const { LAB_ORIGIN: base, PROFILE_BOARD: evidence } = process.env
assert.ok(process.env.DATABASE_URL?.endsWith('/candidate') && /^http:\/\/127\.0\.0\.1:\d+$/.test(base))
mkdirSync(evidence, { recursive: true })
const expect = baseExpect.configure({ timeout: 9500 })
function create() {
	const login = {
		username: 'profile' + randomBytes(5).toString('hex'),
		password: randomBytes(20).toString('hex'),
	}
	execFileSync('python3', ['-B', '../tools/rewrite/settings/fixture.py'], { input: JSON.stringify(login) })
	return login
}
async function api(url, body, token) {
	const res = await fetch(base + '/api/v2' + url, {
		method: body ? 'POST' : 'GET',
		redirect: 'error',
		headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}) },
		body: body ? JSON.stringify(body) : undefined,
	})
	assert.ok(res.ok, url + ' ' + res.status)
	return res.json()
}
const author = create(),
	reader = create()
const owner = (await api('/login', author)).token
const member = (await api('/login', reader)).token
const project = '/projects/' + (await api('/projects', { title: '隔离测试项目' }, owner)).id
const board = (await api(project, null, owner)).views.find((v) => v.view_kind === 'kanban')
const target = base + project + '/' + board.id
await api(project + '/users', { username: reader.username, permission: 1 }, owner)
const browser = await chromium.launch()
try {
	const width = Number(process.env.ACCOUNTS_WIDTH || 1366)
	assert.ok([1366, 320].includes(width))
	{
		const task = await api(project + '/tasks', { title: '评论阅读测试' }, owner)
		const path = '/tasks/' + task.id
		await api(
			path + '/comments',
			{ comment: '<mention-user data-id="' + reader.username + '" data-label="User"></mention-user>' },
			owner,
		)
		const unread = async () => !!(await api(path + '?expand=is_unread', null, member)).is_unread
		assert.ok(await unread())
		const ctx = await browser.newContext({ locale: 'zh-CN', viewport: { width, height: 720 } })
		const p = await ctx.newPage()
		p.setDefaultTimeout(10500)
		const failures = []
		p.on('pageerror', (e) => failures.push(e.name))
		const button = (name) => p.getByRole('button', { name, exact: true })
		const submit = async (login) => {
			await p.locator('input[autocomplete=username]').fill(login.username)
			await p.locator('#password').fill(login.password)
			await p.locator('button[type=submit]').click()
			await expect(button('账户与显示')).toBeVisible()
		}
		await p.goto(target)
		await submit(reader)
		const open = p.locator('[data-open="' + task.id + '"]')
		const dot = open.locator('i.unread')
		await expect(dot).toHaveCount(1)
		let receipts = 0
		await p.route('**/api/v2' + path + '/read', (route) => {
			assert.equal(route.request().method(), 'PUT')
			return ++receipts === 1 ? route.fulfill({ status: 503, json: {} }) : route.continue()
		})
		await p.evaluate(() => Object.defineProperty(document, 'hidden', { value: true, configurable: true }))
		await open.click()
		await expect(p.locator('dialog.detail')).toContainText(task.title)
		await p.waitForTimeout(300)
		assert.equal(receipts, 0)
		await p.evaluate(() => {
			delete document.hidden
			document.dispatchEvent(new Event('visibilitychange'))
		})
		const retry = button('未读标记尚未清除，点击重试')
		await expect(retry).toBeVisible()
		assert.ok(await unread())
		await expect(dot).toHaveCount(1)
		await retry.click()
		await expect(dot).toHaveCount(0)
		assert.equal(await unread(), false)
		assert.equal(receipts, 2)
		await p.keyboard.press('Escape')
		await expect(p.locator('dialog.detail')).toHaveCount(0)
		await button('账户与显示').click()
		await button('记住此账号并切换').click()
		await expect(p.locator('.remember')).toHaveCount(1)
		await submit(author)
		const second = await ctx.newPage()
		await second.goto(base)
		await expect(second.getByRole('button', { name: '账户与显示' })).toBeVisible()
		await button('账户与显示').click()
		const all = '退出此浏览器全部账号'
		const modal = p.getByRole('dialog', { name: all, exact: true })
		const confirm = '确认全部退出'
		const remembered = '/api/v2/user/account-sessions/clear'
		let clears = 0
		await p.route('**' + remembered, (route) => {
			clears++
			if (width === 320 && clears === 1) return route.fulfill({ status: 503, json: {} })
			if (width === 320 && clears === 2)
				return route.fulfill({ status: 429, headers: { 'Retry-After': '2' }, json: {} })
			return route.continue()
		})
		await button(all).click()
		await expect(modal).toBeVisible()
		await p.screenshot({ path: evidence + '/accounts-' + width + '.png' })
		await modal.getByRole('button', { name: '取消' }).click()
		await expect(modal).toHaveCount(0)
		assert.equal(clears, 0)
		if (width === 1366) {
			let signs = 0
			await p.route('**/api/v2/logout', (r) =>
				++signs === 1 ? r.fulfill({ status: 429, headers: { 'retry-after': '2' }, json: {} }) : r.continue(),
			)
			await button('退出登录').click()
			await expect(button('退出登录')).toBeDisabled()
			await expect(button(all)).toBeDisabled()
			await expect(button('记住此账号并切换')).toBeEnabled()
			await expect(p.getByRole('timer')).toContainText('秒')
			await expect(button(all)).toBeEnabled()
			assert.equal(signs, 1)
			assert.equal(clears, 0)
		}
		await button(all).click()
		await button(confirm).click()
		await expect(second.locator('input[autocomplete=username]')).toBeVisible()
		await expect(second.locator('.remember')).toHaveCount(0)
		if (width === 320) {
			await expect(p.getByText('当前登录已退出', { exact: false })).toBeVisible()
			await expect(p.locator('.remember')).toHaveCount(1)
			await button(all).click()
			await button(confirm).click()
			await expect(button(all)).toBeDisabled()
			await expect(p.getByRole('timer')).toContainText('秒')
			await expect(button(all)).toBeEnabled()
			assert.equal(clears, 2)
			await expect(p.locator('.remember')).toHaveCount(1)
			await button(all).click()
			await button(confirm).click()
			await expect(button(all)).toHaveCount(0)
			await expect(p.getByText('当前登录已退出', { exact: false })).toHaveCount(0)
		}
		await expect(p.locator('input[autocomplete=username]')).toBeVisible()
		await expect(p.locator('.remember')).toHaveCount(0)
		assert.equal(clears, width === 320 ? 3 : 1)
		await p.reload()
		await expect(p.locator('input[autocomplete=username]')).toBeVisible()
		await expect(p.locator('.remember')).toHaveCount(0)
		assert.ok((await api('/user', null, member)).id)
		assert.ok((await api('/user', null, owner)).id)
		assert.deepEqual(failures, [])
		await ctx.close()
		console.log(
			width,
			'real unread, hidden guard, manual retry after 503/429, current+remembered signout, separate session alive',
			width === 320 ? 'partial clear/retry' : '',
		)
	}
} catch (error) {
	// Playwright may include user-entered values in accessibility snapshots.
	const msg = String(error?.stack ?? error)
		.split('Aria snapshot')[0]
		.replace(/[a-f0-9]{32,}/gi, '[redacted]')
	throw new Error(msg)
} finally {
	await browser.close()
}
