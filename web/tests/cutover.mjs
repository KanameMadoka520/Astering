/** Run only via browser_cutover.py with an isolated nginx on loopback. */
import { chromium, firefox, webkit } from '@playwright/test'
import { createInterface } from 'node:readline'
import assert from 'node:assert/strict'
const { LAB_ORIGIN: home, LAB_LOGIN, ENGINE = 'chromium', BROWSER_PATH } = process.env
assert.ok(!process.env.DATABASE_URL && home === 'http://127.0.0.1:13456' && LAB_LOGIN)
const browser = await { chromium, firefox, webkit }[ENGINE].launch({ executablePath: BROWSER_PATH })
const context = await browser.newContext({
	locale: 'zh-CN',
	serviceWorkers: process.env.CUTOVER_WORKER,
	timezoneId: 'Asia/Shanghai',
	viewport: { width: 1366, height: 840 },
})
context.setDefaultTimeout(15500)
const first = await context.newPage()
const next = await context.newPage()
// Measure only fully decoded SDK pages. Do not fork response streams, record text or change requests.
await next.addInitScript(() => {
	const parse = JSON.parse
	const calendar = new Map()
	const ids = new Set()
	let total = 0,
		pages = 0,
		entries = 0
	JSON.parse = function (...args) {
		const row = Reflect.apply(parse, this, args)
		if (
			row &&
			row.timezone &&
			row.from &&
			row.to &&
			Array.isArray(row.days) &&
			Array.isArray(row.items) &&
			typeof row.total_pages === 'number'
		) {
			calendar.set(row.page, (calendar.get(row.page) ?? 0) + 1)
			for (const item of row.items) ids.add(item.id)
			entries += row.items.length
			total = row.total
			pages = row.total_pages
		}
		return row
	}
	window.readTotals = () => ({
		total,
		pages,
		entries,
		distinct: ids.size,
		decoded: calendar.size,
		complete: Array.from({ length: Math.max(1, pages) }, (_, i) => calendar.get(i + 1) === 1).every(Boolean),
	})
})
const problems = []
let current = ''
// networkidle from a preceding document can resolve immediately while a
// new Vue/Svelte screen still has live reads. Drain them before stopping a
// process or issuing the next navigation, just as a cutover would.
const pending = new Set()
let lastActivity = 0
const calendarReads = new Map()
context.on('request', (r) => {
	if (r.resourceType() === 'websocket' || r.resourceType() === 'eventsource') return
	const url = new URL(r.url())
	if (
		current === 'back-81' &&
		r.method() === 'GET' &&
		url.pathname === '/api/v2/tasks/calendar' &&
		!r.serviceWorker() &&
		r.frame().page() === next
	) {
		const page = Number(url.searchParams.get('page')) || 1
		calendarReads.set(r, { page, delivery: 'pending', response: undefined })
	}
	pending.add(r)
	lastActivity = Date.now()
})
context.on('requestfinished', (r) => {
	if (calendarReads.has(r)) calendarReads.get(r).delivery = 'complete'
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
	const check = calendarReads.get(r)
	// Chromium can signal ERR_ABORTED after 200 even with service workers blocked.
	// Reconcile only the explicitly counted calendar pages. A retry or missing
	// page, truncated JSON or inconsistent rendered count must still fail.
	if (check?.response && ENGINE === 'chromium' && reason === 'net::ERR_ABORTED') {
		check.delivery = 'check-decoding'
		return
	}
	console.error('network', current, r.method(), path.split('/').slice(0, 4).join('/'), reason)
	problems.push(
		'disconnected ' +
			(path.startsWith('/assets/') ? 'asset' : path.startsWith('/api/') ? 'api' : 'document') +
			' ' +
			r.resourceType(),
	)
})
context.on('response', (r) => {
	const check = calendarReads.get(r.request())
	if (check && r.status() === 200) check.response = r.fromServiceWorker() ? 'worker' : 'network'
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
	if (!legacy) {
		const results = await page.evaluate(() => window.readTotals())
		console.error('Calendar totals', JSON.stringify(results))
		const countPages = Math.max(1, results.pages)
		assert.equal(results.decoded, countPages)
		const deliveries = Array.from(calendarReads.values()).sort((a, b) => a.page - b.page)
		assert.equal(deliveries.length, countPages, 'A page was missing or retried')
		for (const [i, row] of deliveries.entries()) {
			assert.equal(row.page, i + 1)
			assert.notEqual(row.delivery, 'pending')
		}
		console.error(
			'HTTP 200 responses requiring body confirmation',
			deliveries.filter((r) => r.delivery === 'check-decoding').length,
			'of which via worker',
			deliveries.filter((r) => r.delivery === 'check-decoding' && r.response === 'worker').length,
		)
		assert.equal(results.total, results.entries)
		assert.equal(results.distinct, results.total)
		assert.ok(results.complete)
		const count = await page.locator('.cal-controls .period p span').innerText()
		assert.equal(Number(count.match(/\d+/)?.[0]), results.total)
	}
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
