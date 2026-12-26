/** Two real tabs, one isolated Rust account. Never run on an external origin. */
import { chromium, expect as baseExpect } from '@playwright/test'
import { randomBytes } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import assert from 'node:assert/strict'
const { LAB_ORIGIN: base } = process.env
assert.ok(process.env.DATABASE_URL?.endsWith('/candidate') && /^http:\/\/127\.0\.0\.1:\d+$/.test(base))
const expect = baseExpect.configure({ timeout: 9500 })
const login = {
	username: 'profile' + randomBytes(5).toString('hex'),
	password: randomBytes(20).toString('hex'),
}
execFileSync('python3', ['-B', '../tools/rewrite/settings/fixture.py'], { input: JSON.stringify(login) })
let token
async function api(url, body) {
	const res = await fetch(base + '/api/v2' + url, {
		method: body ? 'POST' : 'GET',
		redirect: 'error',
		headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}) },
		body: body ? JSON.stringify(body) : undefined,
	})
	assert.ok(res.ok, url + ' ' + res.status)
	return res.json()
}
token = (await api('/login', login)).token
const project = '/projects/' + (await api('/projects', { title: '隔离测试项目' })).id
const board = (await api(project)).views.find((v) => v.view_kind === 'kanban')
const target = base + project + '/' + board.id
const task = await api(project + '/tasks', { title: '观测日志' })
const browser = await chromium.launch()
const ctx = await browser.newContext({ locale: 'zh-CN', viewport: { width: 1366, height: 720 } })
const failures = []
await ctx.addInitScript(() => {
	const Base = globalThis.BroadcastChannel
	window.hints = []
	globalThis.BroadcastChannel = class extends Base {
		postMessage(message) {
			if (this.name.startsWith('astering.workspace.')) {
				const safe = /^astering\.workspace\.[0-9a-f]{64}$/.test(this.name) && [1, 2, 3].includes(message)
				window.hints.push(safe)
			}
			super.postMessage(message)
		}
	}
})
ctx.on('page', (page) => {
	page.on('pageerror', (e) => failures.push(e.name))
	page.on('request', (req) => {
		const url = new URL(req.url())
		if (url.origin !== base && !['data:', 'blob:'].includes(url.protocol)) failures.push('external')
	})
})
const open = (p) => p.locator('[data-open="' + task.id + '"]')
const field = (p) => p.locator('.inline-editor textarea').first()
async function rename(p, title) {
	await open(p).press('F2')
	await field(p).fill(title)
	await field(p).press('Enter')
	await expect(open(p)).toHaveText(title)
}
try {
	const first = await ctx.newPage()
	await first.goto(target)
	await first.locator('input[autocomplete=username]').fill(login.username)
	await first.locator('#password').fill(login.password)
	await first.locator('button[type=submit]').click()
	await expect(open(first)).toHaveText(task.title)
	const second = await ctx.newPage()
	let reloads = 0,
		writes = 0
	second.on('request', (req) => {
		if (req.method() === 'GET' && new URL(req.url()).pathname.endsWith('/buckets/tasks')) reloads++
		if (req.method() === 'PATCH') writes++
	})
	await second.goto(target)
	await expect(open(second)).toHaveText(task.title)
	const visible = await second.evaluate(() => document.visibilityState)
	assert.equal(visible, 'visible')
	const start = reloads
	await open(second).press('F2')
	await field(second).fill('留在编辑器的草稿')
	await rename(first, '另一页已更新')
	await expect(second.locator('.inline-editor [role=alert]')).toContainText('另一页已更新')
	assert.equal(reloads, start + 1)
	await expect(field(second)).toHaveValue('留在编辑器的草稿')
	await field(second).press('Enter')
	assert.equal(writes, 0)
	await second.getByRole('button', { name: '使用最新标题' }).click()
	await expect(field(second)).toHaveValue('另一页已更新')
	await field(second).press('Escape')
	await second.evaluate(() => {
		Object.defineProperty(document, 'hidden', { value: true, configurable: true })
		document.dispatchEvent(new Event('visibilitychange'))
	})
	await rename(first, '后台更新 A')
	await rename(first, '后台更新 B')
	await second.waitForTimeout(1400)
	assert.equal(reloads, start + 1)
	await second.evaluate(() => {
		delete document.hidden
		document.dispatchEvent(new Event('visibilitychange'))
	})
	await expect(open(second)).toHaveText('后台更新 B')
	assert.equal(reloads, start + 2)
	const hints = await first.evaluate(() => window.hints)
	assert.ok(hints.length >= 3 && hints.every(Boolean))
	assert.deepEqual(await second.evaluate(() => window.hints), [])
	// A second update arriving in the middle of a read must win.
	let release
	const wait = new Promise((resolve) => {
		release = resolve
	})
	let intercepted = 0
	await second.route('**/buckets/tasks?*', async (route) => {
		if (++intercepted > 1) return route.continue()
		const response = await route.fetch()
		await wait
		await route.fulfill({ response }).catch(() => {})
	})
	await rename(first, '中间状态')
	await expect.poll(() => intercepted).toBe(1)
	await rename(first, '最终状态')
	await expect(open(second)).toHaveText('最终状态')
	release()
	await second.waitForTimeout(350)
	await expect(open(second)).toHaveText('最终状态')
	assert.equal(intercepted, 2)
	assert.deepEqual(failures, [])
	console.log(
		'Same-session tabs OK: dirty draft + conflict guard, hidden coalescing, late response, channel shape',
	)
} finally {
	await ctx.close()
	await browser.close()
}
