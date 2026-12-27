/** Run only via browser_cutover.py with an isolated nginx on loopback. */
import { chromium, webkit } from '@playwright/test'
import { createInterface } from 'node:readline'
import assert from 'node:assert/strict'
const { LAB_ORIGIN: home, LAB_LOGIN, ENGINE = 'chromium', BROWSER_PATH } = process.env
assert.ok(home === 'http://127.0.0.1:13456' && LAB_LOGIN)
const browser = await { chromium, webkit }[ENGINE].launch({ executablePath: BROWSER_PATH })
const context = await browser.newContext({
	locale: 'zh-CN',
	timezoneId: 'Asia/Shanghai',
	viewport: { width: 1366, height: 840 },
})
context.setDefaultTimeout(15500)
const first = await context.newPage()
const next = await context.newPage()
const problems = []
let current = ''
// networkidle from a preceding document can resolve immediately while a
// new Vue/Svelte screen still has live reads. Drain them before stopping a
// process or issuing the next navigation, just as a cutover would.
const pending = new Set()
let lastActivity = 0
context.on('request', (r) => {
	if (r.resourceType() === 'websocket' || r.resourceType() === 'eventsource') return
	pending.add(r)
	lastActivity = Date.now()
})
context.on('requestfinished', (r) => {
	pending.delete(r)
	lastActivity = Date.now()
})
async function drained() {
	const start = Date.now()
	lastActivity = start
	while (pending.size || Date.now() - lastActivity < 600) {
		assert.ok(Date.now() - start < 15500, 'Pending requests did not drain before navigation')
		await new Promise((resolve) => setTimeout(resolve, 70))
	}
}
context.on('weberror', (issue) => problems.push(issue.error().name))
context.on('requestfailed', (r) => {
	pending.delete(r)
	const path = new URL(r.url()).pathname
	const reason = (r.failure()?.errorText ?? '').replace(/https?:.*/, '').slice(0, 59)
	console.error('network', current, r.method(), path.split('/').slice(0, 4).join('/'), reason)
	problems.push(
		'disconnected ' +
			(path.startsWith('/assets/') ? 'asset' : path.startsWith('/api/') ? 'api' : 'document') +
			' ' +
			r.resourceType(),
	)
})
context.on('response', (r) => {
	if (new URL(r.url()).pathname.startsWith('/assets/') && !r.ok() && r.status() !== 304)
		problems.push(r.status())
})
const address = home + '/projects/9/64'
async function see(page, legacy) {
	await page.goto(address, { waitUntil: 'domcontentloaded' })
	const lane = page.locator(legacy ? '[data-bucket-id="46"]' : '[data-lane="46"]').first()
	await lane
		.locator(legacy ? '[data-task-id]' : '[data-open]')
		.first()
		.waitFor()
	await drained()
	await page.evaluate(() => {
		window.keepOpen = 'loaded'
	})
}
async function write(page, legacy, title) {
	const lane = page.locator(legacy ? '[data-bucket-id="46"]' : '[data-lane="46"]').first()
	await lane
		.locator(legacy ? '.bucket-footer .is-fullwidth' : '[data-add="46"]')
		.first()
		.click()
	const draft = lane.locator(legacy ? '.kanban-quick-add input' : 'textarea.ba-field')
	await draft.fill(title)
	const result = page.waitForResponse(
		(r) => r.request().method() === 'POST' && new URL(r.url()).pathname.endsWith('/projects/9/tasks'),
	)
	await draft.press('Enter')
	assert.equal((await result).status(), 201)
	await lane.getByText(title, { exact: true }).first().waitFor()
	await drained()
	const scripts = new Set()
	const record = (r) => {
		if (r.url().includes('/assets/') && r.url().endsWith('.js') && r.ok()) scripts.add(r.url())
	}
	page.on('response', record)
	await page.locator('a[href="/calendar"]:visible').first().click()
	await page
		.locator(legacy ? '.calendar-control' : '.cal-controls')
		.first()
		.waitFor()
	assert.equal(await page.evaluate(() => window.keepOpen), 'loaded')
	page.off('response', record)
	await drained()
	assert.ok(scripts.size > 0, 'Expected to load a lazy page module from the retired frontend')
	console.error('PASS in-place calendar transition with', scripts.size, 'script requests')
}
const lines = createInterface({ input: process.stdin, terminal: false })
try {
	for await (const phase of lines) {
		current = phase
		if (phase.startsWith('maintenance-')) {
			const statuses = await first.evaluate(async () => {
				const result = []
				for (const method of ['GET', 'POST']) {
					const r = await fetch('/api/v2/info', { method, cache: 'no-store' })
					const error = await r.json()
					if (!error.message) throw new Error('maintenance body')
					result.push([r.status, r.headers.get('cache-control'), r.headers.get('retry-after')])
				}
				return result
			})
			assert.deepEqual(statuses, [
				[503, 'no-store', '10'],
				[503, 'no-store', '10'],
			])
		} else if (phase === 'open-81') {
			await first.goto(home + '/login')
			await first.locator('#username').fill('mapper')
			const pass = first.locator('input[type=password]').first()
			await pass.fill(LAB_LOGIN)
			await first.locator('.login-submit').click()
			await pass.waitFor({ state: 'hidden' })
			await first.locator('[data-tour=nav-calendar]').first().waitFor()
			await drained()
			await see(first, true)
		} else if (phase === 'move-3') {
			await write(first, true, 'A3 old tab on Rust')
			await see(next, false)
			await next.getByText('A3 old tab on Rust', { exact: true }).first().waitFor()
		} else {
			assert.equal(phase, 'back-81')
			await write(next, false, 'A3 new tab on Go')
			await see(first, true)
			for (const name of ['A3 new tab on Go', 'A3 old tab on Rust'])
				await first.getByText(name, { exact: true }).first().waitFor()
			assert.ok(await first.evaluate(() => !!localStorage.getItem('token')))
			const fromOld = process.env.SIGN_OUT === 'legacy'
			if (fromOld) {
				await first.locator('[data-tour=account-menu]:visible').first().click()
				await first
					.getByText(/^(注销|Logout)$/)
					.first()
					.click()
			} else {
				await next.locator('.identity').click()
				await next.getByText(/^(退出登录|Sign out)$/).click()
			}
			await next.locator('#password').waitFor()
			await first.locator('#username').waitFor()
			assert.equal(await first.locator('[data-task-id]').count(), 0)
			assert.equal(await first.evaluate(() => localStorage.getItem('token') !== null), false)
			assert.ok(!(await first.locator('body').innerText()).includes('A3 old tab on Rust'))
			assert.equal(await next.locator('.cal-controls').count(), 0)
			console.error(
				'PASS signing out on',
				fromOld ? '.81' : '3.0',
				'cleared both workspaces and the persisted token',
			)
		}
		assert.deepEqual(problems, [])
		console.log('ok')
		if (phase === 'back-81') break
	}
} finally {
	lines.close()
	await browser.close()
}
