/** Browser recovery test for the authenticated general WebSocket. Run only on
 * preview.py and a disposable /candidate DB. Socket frames are local fixtures;
 * all session/REST data is owned by a new synthetic account. */
import { chromium, expect as baseExpect } from '@playwright/test'
import { randomBytes } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import assert from 'node:assert/strict'
const { LAB_ORIGIN: base } = process.env
assert.ok(process.env.DATABASE_URL?.endsWith('/candidate') && /^http:\/\/127\.0\.0\.1:\d+$/.test(base))
const expect = baseExpect.configure({ timeout: 10000 })
const login = {
	username: 'profile' + randomBytes(5).toString('hex'),
	password: randomBytes(20).toString('hex'),
}
execFileSync('python3', ['-B', '../tools/rewrite/settings/fixture.py'], { input: JSON.stringify(login) })
const auth = await fetch(base + '/api/v2/login', {
	method: 'POST',
	headers: { 'Content-Type': 'application/json' },
	redirect: 'error',
	body: JSON.stringify(login),
})
const actor = await (
	await fetch(base + '/api/v2/user', {
		headers: { authorization: 'Bearer ' + (await auth.json()).token },
		redirect: 'error',
	})
).json()
assert.ok(actor.id > 0)
const browser = await chromium.launch()
const c = await browser.newContext({
	locale: 'zh-CN',
	viewport: { width: 390, height: 844 },
	isMobile: true,
	hasTouch: true,
})
const p = await c.newPage()
const errors = []
let socket,
	opened = 0,
	models = 0,
	inbox = 0,
	auths = 0,
	fail = false
const subscribed = []
p.setDefaultTimeout(10500)
p.on('pageerror', (e) => errors.push(e.name))
await p.route('**/*', (r) => {
	const req = r.request(),
		url = new URL(req.url())
	if (url.origin !== base) {
		errors.push('external')
		return r.abort()
	}
	if (req.method() === 'GET' && url.pathname === '/api/v2/notifications') {
		inbox++
		if (fail) {
			fail = false
			return r.fulfill({ status: 401, contentType: 'application/json', body: '{}' })
		}
	}
	if (req.method() === 'GET' && url.pathname === '/api/v2/ai/settings') models++
	return r.continue()
})
await p.routeWebSocket('**/api/v2/ws', (ws) => {
	if (ws.url() !== base.replace(/^http/, 'ws') + '/api/v2/ws') errors.push('invalid-address')
	socket = ws
	opened++
	ws.onMessage((raw) => {
		const msg = JSON.parse(raw)
		if (msg.action === 'auth') {
			if (!msg.token || Object.keys(msg).length !== 2) errors.push('auth')
			auths++
			ws.send(JSON.stringify({ action: 'auth.success', success: true }))
		} else if (msg.action === 'subscribe' && !msg.token) subscribed.push(msg.event)
		else errors.push('unexpected')
	})
})
const btn = (name) => p.getByRole('button', { name, exact: true })
const send = (event, data) => socket.send(JSON.stringify({ event, data }))
try {
	await p.goto(base + '/notifications')
	await p.locator('input[autocomplete=username]:visible').fill(login.username)
	await p.locator('#password').fill(login.password)
	await p.locator('button[type=submit]').click()
	await btn('刷新通知').waitFor()
	await expect.poll(() => subscribed.length).toBe(2)
	assert.deepEqual(subscribed, ['notification.created', 'ai.connections.changed'])
	await p.waitForTimeout(1600)
	const before = inbox
	for (let i = 0; i < 60; i++)
		send('notification.created', { id: 4, notification: { title: '不受信任的正文' } })
	await expect.poll(() => inbox).toBe(before + 1)
	await p.waitForTimeout(1700)
	send('notification.created', { id: 4 })
	await p.waitForTimeout(270)
	assert.equal(inbox, before + 1)
	await expect(p.locator('body')).not.toContainText('不受信任的正文')
	fail = true
	await btn('刷新通知').click()
	await expect.poll(() => auths).toBe(2)
	assert.equal(opened, 1)
	assert.equal(subscribed.length, 2)
	console.log('account-only subscription, dedup and in-place renewal ✓')
	await p.evaluate(() => window.dispatchEvent(new Event('offline')))
	await p.waitForTimeout(550)
	assert.equal(opened, 1)
	await p.evaluate(() => window.dispatchEvent(new Event('online')))
	await expect.poll(() => opened).toBe(2)
	await expect.poll(() => subscribed.length).toBe(4)
	await expect.poll(() => inbox).toBeGreaterThan(before + 3)
	await socket.close({ code: 1008, reason: 'synthetic' })
	await p.waitForTimeout(3900)
	assert.equal(opened, 2)
	const fallback = inbox
	await btn('刷新通知').click()
	await expect.poll(() => inbox).toBe(fallback + 1)
	console.log('reconnect + catch-up, 1008 fallback to HTTP ✓')
	await p.goto(base + '/user/settings/ai')
	await expect.poll(() => opened).toBe(3)
	await expect.poll(() => models).toBeGreaterThan(0)
	const current = models
	send('ai.connections.changed', { user_id: actor.id + 1 })
	await p.waitForTimeout(200)
	assert.equal(models, current)
	send('ai.connections.changed', { user_id: actor.id })
	await expect.poll(() => models).toBe(current + 1)
	assert.deepEqual(errors, [])
	console.log('only this account refreshes shared settings ✓')
} finally {
	await c.close()
	await browser.close()
}
