/** Measured period changes on the same isolated dataset with and without page grouping. */
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { writeFile } from 'node:fs/promises'
import { chromium } from '@playwright/test'
const {
	LAB_ORIGIN: base,
	LAB_DATABASE: db,
	APP_EVIDENCE: folder,
	SYNTHETIC_LAB_LOGIN: password,
} = process.env
const round = Number(process.env.WINDOW_ROUND)
assert.ok(
	!process.env.DATABASE_URL && password && folder && Number.isInteger(round) && round >= 0 && round < 4,
)
assert.match(db, /^rehearsal_[0-9a-f]{12}_b$/)
assert.match(base, /^http:\/\/127\.0\.0\.1:\d+$/)
const grouped = round === 1 || round === 2 || process.env.WINDOW_BEFORE_BATCHED === '1'
const profile = process.env.WINDOW_PROFILE === '1'
const checkFocus = grouped && process.env.WINDOW_FOCUS === '1'
const browser = await chromium.launch()
const runs = []
let stage = 'start'
async function measure(width, weak) {
	const context = await browser.newContext({
		locale: 'zh-CN',
		timezoneId: 'Asia/Shanghai',
		serviceWorkers: 'block',
		viewport: { width, height: 844 },
		hasTouch: weak,
		isMobile: weak,
	})
	try {
		const auth = await context.request.post(base + '/api/v2/login', {
			data: { username: 'mapper', password },
		})
		assert.equal(auth.status(), 200)
		const page = await context.newPage()
		const frames = await context.newCDPSession(page)
		const errors = [],
			calls = [],
			writes = []
		let counting = false
		page.on('pageerror', (e) => errors.push(e.name))
		context.on('request', (req) => {
			const u = new URL(req.url())
			if (u.origin !== base && /^https?:/.test(u.protocol)) errors.push('external')
			if (u.pathname === '/api/v2/tasks/calendar' && counting)
				calls.push({
					page: Number(u.searchParams.get('page')),
					hint: req.headers()['x-astering-calendar-pages'],
				})
			if (
				u.pathname.startsWith('/api/') &&
				!['GET', 'HEAD', 'OPTIONS'].includes(req.method()) &&
				!u.pathname.endsWith('/user/token/refresh')
			)
				writes.push(req.method())
		})
		stage = 'warm-' + width
		// The preceding week primes the same route, CSS and application code. The following
		// week is absent from both TanStack's cache and the HTTP cache.
		await page.goto(base + '/calendar?project=12&view=week&date=2026-12-21&days=7&at=12:00&done=all', {
			waitUntil: 'domcontentloaded',
		})
		const title = page.locator('.cal-controls .period p span')
		await title.filter({ hasText: /\d+\s*(?:个任务|tasks)/ }).waitFor({ timeout: 40000 })
		await page.evaluate(() => document.fonts.ready)
		if (weak) {
			await frames.send('Network.enable')
			await frames.send('Network.emulateNetworkConditions', {
				offline: false,
				latency: 180,
				downloadThroughput: (768 * 1024) / 8,
				uploadThroughput: (512 * 1024) / 8,
			})
			await frames.send('Emulation.setCPUThrottlingRate', { rate: 4 })
		}
		await page.evaluate(() => {
			performance.clearResourceTimings()
			performance.setResourceTimingBufferSize(2000)
			window.roundStats = { long: [] }
			const out = window.roundStats
			const observer = new PerformanceObserver((entries) => {
				for (const e of entries.getEntries()) if (e.startTime >= out.start) out.long.push(e.duration)
			})
			observer.observe({ entryTypes: ['longtask'] })
			document.addEventListener(
				'click',
				() => {
					out.start = performance.now()
					const ready = () => {
						const badge = document.querySelector('.cal-controls .period p span')
						const count = Number(badge?.textContent?.match(/\d+/)?.[0])
						// Hundreds of concurrent items collapse into one interactive group per day.
						const start = document.querySelector('[data-timeline-date="2026-12-27"]')
						if (
							count !== 4242 ||
							!start?.querySelector('[data-event], button.overflow') ||
							new URL(location.href).searchParams.get('date') !== '2026-12-27'
						)
							return
						changes.disconnect()
						requestAnimationFrame(() =>
							requestAnimationFrame(() => {
								out.elapsed = performance.now() - out.start
								out.count = count
								observer.disconnect()
							}),
						)
					}
					const changes = new MutationObserver(ready)
					changes.observe(document.querySelector('.calendar-screen'), {
						childList: true,
						subtree: true,
						characterData: true,
					})
				},
				{ once: true, capture: true },
			)
		})
		if (profile) {
			await frames.send('Profiler.enable')
			await frames.send('Profiler.start')
		}
		stage = 'measure-' + width
		const trigger = page.locator('.cal-controls .steps [aria-label="下一段"]')
		counting = true
		await (weak ? trigger.tap() : trigger.click())
		try {
			await page.waitForFunction(() => window.roundStats.elapsed > 0, undefined, {
				timeout: weak ? 115000 : 22000,
			})
		} catch (e) {
			console.error(
				'Target page state',
				await page.evaluate(() => ({
					date: new URL(location.href).searchParams.get('date'),
					events: document.querySelectorAll('[data-event]').length,
					groups: document.querySelectorAll('button.overflow').length,
					dates: [...document.querySelectorAll('[data-timeline-date]')].map((e) => e.dataset.timelineDate),
					count: document.querySelector('.cal-controls .period p span')?.innerText,
				})),
				calls.length,
			)
			await page.screenshot({ path: join(folder, 'failure-' + round + '-' + width + '.png') })
			throw e
		}
		counting = false
		if (profile) {
			const trace = await frames.send('Profiler.stop')
			await writeFile(join(folder, 'week-' + width + '.cpuprofile'), JSON.stringify(trace.profile), {
				flag: 'wx',
			})
		}
		const sample = await page.evaluate(() => {
			const perf = performance
				.getEntriesByType('resource')
				.filter((r) => new URL(r.name).pathname === '/api/v2/tasks/calendar')
			const out = window.roundStats
			return {
				count: out.count,
				ms: Math.round(out.elapsed),
				longTasks: out.long.length,
				worstTask: Math.round(Math.max(...out.long, 0)),
				requests: perf.length,
				bytes: perf.reduce((n, r) => n + r.transferSize, 0),
				body: perf.reduce((n, r) => n + r.encodedBodySize, 0),
				dom: document.querySelectorAll('.calendar-screen *').length,
				overflow: document.documentElement.scrollWidth > innerWidth + 1,
			}
		})
		console.log('SAMPLE', JSON.stringify({ round, grouped, width, ...sample }))
		assert.equal(sample.overflow, false)
		assert.ok(sample.count > 1000 && sample.bytes > 0 && sample.requests > 0)
		assert.equal(calls.length, sample.requests)
		assert.equal(new Set(calls.map((c) => c.page)).size, calls.length)
		assert.ok(calls.every((c) => (grouped ? c.hint === '16' : !c.hint)))
		assert.equal(calls.length, Math.ceil(sample.count / (grouped ? 800 : 50)))
		assert.deepEqual(errors, [])
		assert.deepEqual(writes, [])
		await page.screenshot({ path: join(folder, 'window-' + round + '-' + width + '.png') })
		if (checkFocus) {
			const group = page.locator('[data-timeline-date="2026-12-27"] button.overflow')
			assert.equal(await group.count(), 1)
			const inView = await group.evaluate((node) => {
				const v = node.closest('.viewport')
				const box = node.getBoundingClientRect()
				return (
					box.top >= v.querySelector('.heads').getBoundingClientRect().bottom - 1 &&
					box.bottom <= v.getBoundingClientRect().bottom + 1 &&
					box.left >= v.querySelector('.hours').getBoundingClientRect().right - 1 &&
					box.right <= v.getBoundingClientRect().right + 1
				)
			})
			assert.ok(inView, 'an actual event or group must be visible without user scrolling')
		}
		const group = page.locator('[data-timeline-date="2026-12-27"] button.overflow')
		await (weak ? group.tap() : group.click())
		const dialog = page.locator('dialog[open]')
		await dialog.locator('[data-task-id]').first().waitFor()
		assert.ok((await dialog.locator('.stats').innerText()).includes('606'))
		assert.equal(await dialog.locator('[data-task-id]').count(), 40)
		assert.ok((await dialog.locator('[data-task-id] strong').first().innerText()).trim())
		await dialog.locator('.more').click()
		assert.equal(await dialog.locator('[data-task-id]').count(), 80)
		assert.deepEqual(writes, [])
		assert.deepEqual(errors, [])
		runs.push({ round, grouped, width, ...sample })
	} finally {
		await context.close()
	}
}
try {
	await measure(1366, false)
	await measure(390, true)
	await writeFile(join(folder, 'sample-' + round + '.json'), JSON.stringify(runs), { flag: 'wx' })
} catch (error) {
	console.error(
		'FAIL',
		stage,
		error.name,
		error.stack
			?.split('\n')
			.filter((l) => l.includes('calendar-window.mjs'))
			.slice(-3),
	)
	process.exitCode = 1
} finally {
	await browser.close()
}
