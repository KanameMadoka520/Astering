// Starts with a real .81 page. Only the API host and newly opened tabs
// change when we switch to the candidate. Never return credentials to Node.
import { createInterface } from 'node:readline'
import assert from 'node:assert/strict'
import { chromium, firefox, webkit } from '@playwright/test'

const { LAB_ORIGIN: home, LAB_LOGIN, ENGINE, BROWSER_PATH } = process.env
assert.ok(!process.env.DATABASE_URL && home === 'http://127.0.0.1:13456' && LAB_LOGIN)
const browser = await { chromium, firefox, webkit }[ENGINE].launch({ executablePath: BROWSER_PATH })
const phases = createInterface({ input: process.stdin })
const board = home + '/projects/9/64'
const renew = home + '/api/v2/user/token/refresh'
let stage = 'startup'
async function legacy(userAgent) {
	const context = await browser.newContext({
		locale: 'zh-CN',
		userAgent,
		viewport: { width: 1366, height: 840 },
		serviceWorkers: 'block',
	})
	context.setDefaultTimeout(11500)
	await context.route('**/*', (route) =>
		new URL(route.request().url()).origin === home ? route.continue() : route.abort(),
	)
	const old = await context.newPage()
	old.on('response', (resp) => {
		if (resp.url().endsWith('/login') && resp.status() === 429) stage = 'legacy-budget'
	})
	const next = await context.newPage()
	stage = 'reference-login'
	await old.goto(home + '/login')
	await old.locator('#username').fill('mapper')
	await old.locator('input[type=password]').first().fill(LAB_LOGIN)
	await old.locator('.login-submit').click()
	stage = 'reference-session'
	await old.locator('[data-tour=nav-calendar]').first().waitFor()
	stage = 'reference-tasks'
	await old.goto(board)
	await old.locator('[data-task-id]').first().waitFor()
	assert.ok(await old.evaluate(() => !!localStorage.getItem('token')))
	return { old, next }
}
async function revoke(legacy) {
	const status = await legacy.evaluate(async () => {
		const token = localStorage.getItem('token')
		const { sid } = JSON.parse(atob(token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/')))
		const response = await fetch('/api/v2/user/sessions/' + encodeURIComponent(sid), {
			method: 'DELETE',
			headers: { Authorization: 'Bearer ' + token },
		})
		return response.status
	})
	assert.equal(status, 204)
}
async function gone({ old, next }, text = '登录已失效') {
	stage = 'signin'
	await next.locator('#password').waitFor()
	assert.equal(await next.getByText('无法恢复登录。', { exact: false }).count(), 0)
	stage = 'reason'
	await next.locator('.session-rejected').filter({ hasText: text }).waitFor()
	stage = 'legacy-exit'
	await old.locator('#username').waitFor()
	stage = 'purge'
	assert.equal(await old.locator('[data-task-id]').count(), 0)
	assert.equal(await next.locator('[data-card]').count(), 0)
	assert.equal(await old.evaluate(() => localStorage.getItem('token')), null)
}
let active, startup, disabled, expired
try {
	for await (const phase of phases) {
		stage = phase
		if (phase === 'original') {
			active = await legacy()
			startup = await legacy()
			disabled = await legacy()
		} else if (phase === 'original-expiring') {
			expired = await legacy('AsteringExpiry')
		} else if (phase === 'unavailable') {
			stage = 'anonymous'
			const fresh = await browser.newContext({ locale: 'zh-CN', serviceWorkers: 'block' })
			await fresh.route('**/*', (route) =>
				new URL(route.request().url()).origin === home ? route.continue() : route.abort(),
			)
			const empty = await fresh.newPage()
			await empty.goto(home + '/login')
			await empty.locator('#password').waitFor({ timeout: 11000 })
			assert.equal(await empty.locator('.session-rejected').count(), 0)
			await fresh.close()
			stage = 'unavailable'
			const { next, old } = active
			await next.route(renew, (route) => route.fulfill({ status: 503, json: { message: 'unavailable' } }))
			const retry = next.waitForResponse(renew)
			await next.goto(board)
			assert.equal((await retry).status(), 503)
			await next.unroute(renew)
			assert.ok(await old.evaluate(() => !!localStorage.getItem('token')))
			stage = 'focus'
			// Switch focus during the gap between a successful refresh and
			// profile verification. Keep the old credential in place.
			let finish
			const hold = new Promise((resolve) => {
				finish = resolve
			})
			let profileCalls = 0,
				renewCalls = 0
			const profile = home + '/api/v2/user'
			await next.route(renew, async (route) => {
				renewCalls++
				const reply = await route.fetch()
				assert.equal(reply.status(), 200)
				await next.evaluate(() => document.dispatchEvent(new Event('visibilitychange')))
				await route.fulfill({ response: reply })
			})
			await next.route(profile, async (route) => {
				profileCalls++
				await hold
				if (profileCalls === 1) await route.abort('connectionreset')
				else await route.continue()
			})
			const check = next.waitForRequest(profile)
			await next.reload({ waitUntil: 'domcontentloaded' })
			await check
			await next.evaluate(() => document.dispatchEvent(new Event('visibilitychange')))
			finish()
			stage = 'reconnect'
			await next.locator('[data-card]').first().waitFor()
			assert.equal(profileCalls, 2)
			assert.equal(renewCalls, 1)
			await next.unroute(renew)
			await next.unroute(profile)
			assert.ok(await old.evaluate(() => !!localStorage.getItem('token')))
		} else if (phase === 'active') {
			await revoke(active.old)
			const rejected = active.next.waitForResponse(renew)
			await active.next.locator('a[href="/calendar"]:visible').first().click()
			assert.equal((await rejected).status(), 401)
			await gone(active)
		} else if (phase === 'startup') {
			await revoke(startup.old)
			const rejected = startup.next.waitForResponse(renew)
			await startup.next.goto(board)
			assert.equal((await rejected).status(), 401)
			await gone(startup)
		} else if (phase === 'expired') {
			const rejected = expired.next.waitForResponse(renew)
			await expired.next.goto(board)
			const response = await rejected
			assert.equal(response.status(), 401)
			assert.equal((await response.json()).code, 16003)
			await gone(expired)
		} else if (phase === 'pending') {
			const { next } = disabled
			await next.setViewportSize({ width: 320, height: 677 })
			await next.goto(board)
			await next.locator('.identity .warning').click()
			await next.locator('dialog .deletion-link').click()
			await next.waitForURL(home + '/user/settings/deletion')
			const form = next.locator('form.mg-block')
			await form.locator('input[type=password]').fill(LAB_LOGIN)
			stage = 'cancel-request'
			await form.locator('button.primary').click()
			await next.locator('.mg-safe').first().waitFor()
			await next.locator('.identity .warning').waitFor({ state: 'hidden' })
			assert.ok(await disabled.old.evaluate(() => !!localStorage.getItem('token')))
		} else {
			assert.equal(phase, 'disabled')
			const rejected = disabled.next.waitForResponse(renew)
			await disabled.next.goto(board)
			assert.equal((await rejected).status(), 412)
			await gone(disabled, '账号已停用')
		}
		console.log('ok')
		if (phase === 'disabled') break
	}
} catch {
	console.log(stage)
	process.exitCode = 1
} finally {
	phases.close()
	await browser.close()
}
