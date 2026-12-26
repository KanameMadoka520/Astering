/** Warm-cache project timings and a CDP CPU trace. Run only on the synthetic
 * Rust candidate. Nothing is written to the project. Storage is in memory.
 * No cookies, request parameters, task text or network trace are persisted. */
import { mkdirSync, writeFileSync, mkdtempSync } from 'node:fs'
import { chromium, expect } from '@playwright/test'
import assert from 'node:assert/strict'
const { LAB_ORIGIN: url, LAB_LOGIN } = process.env
assert.ok(
	LAB_LOGIN && process.env.DATABASE_URL?.endsWith('/candidate') && /^http:\/\/127\.0\.0\.1:\d+$/.test(url),
)
const out = process.env.PROFILE_BOARD ?? mkdtempSync('/tmp/astering-profile-')
mkdirSync(out, { recursive: true })
const traverse = process.env.PROFILE_TRAVERSE === '1'
const browser = await chromium.launch()
const projects = new Map()
const all = []
async function trial(width, height, state) {
	const c = await browser.newContext({
		storageState: state,
		locale: 'zh-CN',
		viewport: { width, height },
		hasTouch: width < 600,
		isMobile: width < 600,
	})
	// Preserve browser caching (routing would disable it) and fail closed
	// if a UI gesture unexpectedly tries to mutate a fixture.
	await c.addInitScript(() => {
		const fetch = globalThis.fetch
		globalThis.fetch = function (resource, options) {
			const u = new URL(resource instanceof Request ? resource.url : resource, location.href)
			const method = options?.method ?? (resource instanceof Request ? resource.method : 'GET')
			const login = method === 'POST' && ['/api/v2/login', '/api/v2/user/token/refresh'].includes(u.pathname)
			if (u.origin !== location.origin || (!login && !['GET', 'HEAD'].includes(method))) {
				globalThis.blockedAction = true
				return Promise.reject(new Error('Unexpected non-read operation'))
			}
			return fetch.call(this, resource, options)
		}
	})
	const page = await c.newPage()
	page.setDefaultTimeout(12000)
	const errors = []
	const totals = {}
	page.on('pageerror', (err) => errors.push(err.name))
	page.on('request', (req) => {
		const u = new URL(req.url())
		if (u.origin !== url && !['data:', 'blob:'].includes(u.protocol)) errors.push('external')
		if (u.pathname.startsWith('/api/v2/')) {
			const op = req.method() + ' ' + u.pathname.slice(7).replace(/\d+/g, ':id')
			totals[op] = (totals[op] ?? 0) + 1
		}
	})
	page.on('response', async (r) => {
		if (
			new URL(r.url()).pathname === '/api/v2/projects' &&
			r.request().method() === 'GET' &&
			r.status() === 200
		) {
			const data = await r.json().catch(() => ({}))
			for (const p of data.items ?? [])
				if (['ICE', 'ATLAS'].includes(p.identifier)) projects.set(p.identifier, p)
		}
	})
	const cdp = await c.newCDPSession(page)
	await cdp.send('Performance.enable')
	await cdp.send('Network.enable')
	await page.goto(url + '/projects')
	if (!state) {
		await page.locator('input[autocomplete=username]').fill('mapper')
		await page.locator('#password').fill(LAB_LOGIN)
		await page.locator('button[type=submit]').click()
		await expect.poll(() => projects.size, { timeout: 15000 }).toBe(2)
	}
	await page.locator('.mast').waitFor()
	for (const name of traverse ? ['ATLAS'] : ['ICE', 'ATLAS']) {
		const p = projects.get(name)
		const v = p.views.find((v) => v.view_kind === 'kanban')
		await page.goto(url + '/projects/' + p.id + '/' + v.id)
		const first = page.locator('[data-card] [data-open]').first()
		await first.waitFor()
		await page.evaluate(() => document.fonts.ready)
		const layout = await page.evaluate(() => ({
			columns: document.querySelectorAll('[data-lane]').length,
			cards: document.querySelectorAll('[data-card]').length,
			buttons: document.querySelectorAll('[data-station]').length,
		}))
		assert.equal(layout.columns, name === 'ATLAS' ? 30 : 12)
		await first.click()
		const dialog = page.locator('dialog[open]')
		await expect(dialog.locator('.navigation')).toBeVisible()
		await page.keyboard.press('Escape')
		await expect(dialog).toHaveCount(0)
		await page.waitForTimeout(300)
		const snapshot = async () => {
			const { metrics } = await cdp.send('Performance.getMetrics')
			const values = Object.fromEntries(metrics.map((m) => [m.name, m.value]))
			const { nodes, jsEventListeners } = await cdp.send('Memory.getDOMCounters')
			return {
				nodes,
				jsEventListeners,
				heap: values.JSHeapUsedSize,
				...Object.fromEntries(
					[
						'LayoutCount',
						'RecalcStyleCount',
						'LayoutDuration',
						'RecalcStyleDuration',
						'ScriptDuration',
						'TaskDuration',
					].map((k) => [k, values[k]]),
				),
			}
		}
		// Keep profiler overhead and warm-network measurements separate.
		for (const mode of traverse ? ['traverse'] : ['local', 'weak', 'profile']) {
			if (mode === 'profile' && (width < 600 || name !== 'ATLAS')) continue
			const weak = mode === 'weak'
			if (mode !== 'local') {
				// Fresh history context per sample group. Warm the board before applying latency.
				await page.goto(url + '/projects/' + p.id + '/' + v.id)
				await first.click()
				await expect(dialog.locator('.navigation')).toBeVisible()
				await page.keyboard.press('Escape')
				await expect(dialog).toHaveCount(0)
				await page.waitForTimeout(300)
			}
			await cdp.send('Network.emulateNetworkConditions', {
				offline: false,
				latency: weak ? 180 : 0,
				downloadThroughput: weak ? 768000 / 8 : -1,
				uploadThroughput: weak ? 768000 / 8 : -1,
			})
			if (mode === 'profile') {
				await cdp.send('Profiler.enable')
				await cdp.send('Profiler.setSamplingInterval', { interval: 1000 })
				await cdp.send('Profiler.start')
			}
			await cdp.send('HeapProfiler.collectGarbage')
			const start = await snapshot(),
				network = { ...totals }
			const values = await page.evaluate(
				async ({ passes, weak, traverse }) => {
					const at = () => performance.now()
					const wait = () => new Promise((r) => requestAnimationFrame(r))
					const ms = (t) => Math.round((at() - t) * 10) / 10
					const actions = { open: [], close: [], stations: [], switchTask: [], cycleFrames: [], long: [] }
					const watch = new PerformanceObserver((events) => {
						for (const e of events.getEntries()) actions.long.push(Math.round(e.duration))
					})
					watch.observe({ type: 'longtask' })
					let prior = 0
					let cycle = 0
					const frame = (now) => {
						if (prior) actions.cycleFrames.push(Math.round((now - prior) * 10) / 10)
						prior = now
						cycle = requestAnimationFrame(frame)
					}
					cycle = requestAnimationFrame(frame)
					const stations = [...document.querySelectorAll('[data-station]')]
					const tick = async (action, ready, samples) => {
						await wait()
						const begin = at()
						action()
						for (let n = 0; n < 150; n++) {
							await wait()
							if (ready()) {
								// First paint after a DOM update. Include next frame,
								// not just JavaScript execution or a microtask tick.
								await wait()
								samples.push(ms(begin))
								return
							}
						}
						throw Error('Timed out waiting for project render')
					}
					for (let i = 0; i < passes; i++) {
						const station = stations[(i + 1) % (traverse ? stations.length : 3)]
						const lane = () => document.querySelector('[data-lane="' + station.dataset.station + '"]')
						await tick(
							() => station.click(),
							() => lane()?.classList.contains('active') && lane()?.querySelector('[data-card]'),
							actions.stations,
						)
						const rows = lane().querySelectorAll('[data-card]')
						const row = rows[traverse ? Math.floor(i / stations.length) % rows.length : 0]
						const id = row.dataset.card
						const visible = () => document.querySelector('dialog[open] .navigation')
						const current = () => new URL(location.href).searchParams.get('task')
						await tick(
							() => row.querySelector('[data-open]').click(),
							() => current() === id && visible(),
							actions.open,
						)
						if (i % 2 === 0) {
							const forward = visible().querySelector('button[aria-label="下一项"]:not([aria-disabled=true])')
							if (forward)
								await tick(
									() => forward.click(),
									() => current() && current() !== id && visible(),
									actions.switchTask,
								)
						}
						if (traverse) await new Promise((r) => setTimeout(r, 80))
						if (weak && i === 0) await new Promise((r) => setTimeout(r, 450))
						await tick(
							() => document.querySelector('dialog[open] header button').click(),
							() => !current() && !visible(),
							actions.close,
						)
					}
					cancelAnimationFrame(cycle)
					watch.disconnect()
					const stats = (a) => {
						a.sort((a, b) => a - b)
						const percentile = (q) => a[Math.ceil(a.length * q) - 1] ?? null
						return { n: a.length, p50: percentile(0.5), p95: percentile(0.95), max: a.at(-1) ?? null }
					}
					return Object.fromEntries(Object.entries(actions).map(([k, a]) => [k, stats(a)]))
				},
				{ passes: traverse ? 90 : mode === 'profile' ? 12 : 20, weak, traverse },
			)
			if (mode === 'profile') {
				const { profile } = await cdp.send('Profiler.stop')
				for (const n of profile.nodes) {
					const frame = n.callFrame
					frame.url = frame.url.startsWith(url + '/assets/') ? new URL(frame.url).pathname : ''
				}
				writeFileSync(out + '/board.cpuprofile', JSON.stringify(profile))
				await cdp.send('Profiler.disable')
			}
			await page.waitForTimeout(300)
			await cdp.send('HeapProfiler.collectGarbage')
			const end = await snapshot()
			if (traverse) {
				await cdp.send('DOM.enable')
				const { detachedNodes } = await cdp.send('DOM.getDetachedDomNodes')
				values.detachedRoots = detachedNodes.length
				values.retained = detachedNodes.reduce((sum, node) => sum + node.retainedNodeIds.length, 0)
				values.detachedDialogs = detachedNodes.filter(({ treeNode }) => treeNode.nodeName === 'DIALOG').length
				values.live = await page.evaluate(() => document.querySelectorAll('*').length)
				await cdp.send('DOM.disable')
			}
			const requests = Object.fromEntries(
				Object.entries(totals)
					.map(([k, n]) => [k, n - (network[k] ?? 0)])
					.filter(([, n]) => n),
			)
			const counters = Object.fromEntries(
				Object.entries(end).map(([k, v]) => [k, Number((v - start[k]).toFixed(3))]),
			)
			assert.deepEqual(errors, [])
			assert.equal(await page.evaluate(() => !!globalThis.blockedAction), false)
			const record = { width, height, name, mode, layout, values, counters, requests }
			all.push(record)
			writeFileSync(out + '/results.json', JSON.stringify(all, null, 2))
			console.log(name, width, mode, JSON.stringify(values), JSON.stringify(requests))
			await cdp.send('Network.emulateNetworkConditions', {
				offline: false,
				latency: 0,
				downloadThroughput: -1,
				uploadThroughput: -1,
			})
		}
	}
	const saved = await c.storageState()
	await c.close()
	return saved
}
try {
	const memory = await trial(1440, 900)
	await trial(390, 844, memory)
} finally {
	await browser.close()
}
