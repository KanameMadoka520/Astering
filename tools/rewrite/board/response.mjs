/** Measure trusted pointer release to visible task content on the isolated
 * 10,000-card board. Save only durations/counts, never response bodies,
 * task/session IDs, coordinates, storage state, URLs or browser profiles. */
import assert from 'node:assert/strict'
import { chromium, expect } from '@playwright/test'
const { LAB_ORIGIN: base, LAB_LOGIN, FOCUS = 'all', WIDTHS = '1366,390', PASSES = '20' } = process.env
assert.ok(
	LAB_LOGIN &&
		(process.env.DATABASE_URL?.endsWith('/candidate') ||
			/^rehearsal_[a-f0-9]{12}_[abc]$/.test(process.env.BOARD_ISOLATED_CLONE ?? '')) &&
		/^http:\/\/127\.0\.0\.1:\d+$/.test(base),
)
const reenter = process.env.BOARD_REENTER === '1'
if (reenter) assert.ok(process.env.BOARD_PHASES === '1')
const passes = Number(PASSES)
const roundTrip = process.env.ROUND_TRIP === '1'
const stationTaps = Number(process.env.STATION_TAPS ?? 0)
assert.ok(Number.isInteger(stationTaps) && stationTaps >= 0 && stationTaps <= 100)
const steps = Number(process.env.NEXT_TASKS ?? 0)
assert.ok(!roundTrip || steps > 0)
assert.ok(Number.isInteger(steps) && steps >= 0 && steps <= 24)
assert.ok(Number.isInteger(passes) && passes > 0 && passes <= 100)
const browser = await chromium.launch()
const errors = []
let state, target, series
function measure() {
	const native = globalThis.fetch
	let timing
	const seen = new Set()
	globalThis.fetch = function (input, init) {
		const url = new URL(input instanceof Request ? input.url : input, location.href)
		const method = init?.method ?? (input instanceof Request ? input.method : 'GET')
		if (
			url.origin !== location.origin ||
			(!(method === 'POST' && url.pathname === '/api/v2/user/token/refresh') &&
				!['GET', 'HEAD'].includes(method))
		) {
			globalThis.blocked = true
			return Promise.reject(Error('Unexpected write'))
		}
		if (timing?.open && method === 'GET' && url.pathname === '/api/v2/tasks/' + timing.id) {
			timing.requests = (timing.requests ?? 0) + 1
			timing.requestAt ??= performance.now()
		}
		return native.call(this, input, init)
	}
	performance.setResourceTimingBufferSize(1000)
	const events = []
	const milestones = new Map()
	let visit = 0
	if (PerformanceObserver.supportedEntryTypes.includes('element')) {
		const text = new PerformanceObserver((entries) => {
			for (const entry of entries.getEntries()) {
				if (entry.identifier.startsWith('board-perf-') && !milestones.has(entry.identifier))
					milestones.set(entry.identifier, entry.presentationTime || entry.renderTime)
			}
		})
		text.observe({ type: 'element' })
	}
	const observer = new PerformanceObserver((entries) => {
		for (const e of entries.getEntries())
			if (e.name === 'pointerup' || e.name === 'click')
				events.push({ start: e.startTime, duration: e.duration })
	})
	observer.observe({ type: 'event', durationThreshold: 16 })
	const afterFrame = (fn) => requestAnimationFrame(() => setTimeout(fn, 0))
	const card = '[data-board] [data-card] [data-open]'
	const first = new MutationObserver(() => {
		if (!document.querySelector(card)) return
		first.disconnect()
		afterFrame(() => (globalThis.loadMs = Math.round(performance.now())))
	})
	first.observe(document, { subtree: true, childList: true })
	const exit = 'dialog.detail[open] > .inside > header > button[aria-label="关闭"]'
	const hit = (button) => {
		const r = button.getBoundingClientRect()
		const x = Math.round(r.left + r.width / 2),
			y = Math.round(r.top + r.height / 2)
		return button.contains(document.elementFromPoint(x, y)) ? { x, y } : null
	}
	globalThis.begin = ({ open, i, next, back }) => {
		if (next) {
			const label = back ? '上一项' : '下一项'
			const button = document.querySelector(
				'dialog.detail[open] .navigation button[aria-label="' + label + '"]',
			)
			if (!button || button.getAttribute('aria-disabled') === 'true' || !hit(button))
				throw Error('Task navigation is not hit-testable')
			timing = { marker: 'board-perf-' + visit++, open: true, id: String(next.id), title: next.title.trim() }
			return hit(button)
		}
		// Desktop and phone place Locate in different parts of the drawer.
		// Only the visible control at the actual pointer position counts.
		const selector = open ? card : back ? 'dialog.detail[open] button[aria-label="定位任务"]' : exit
		const options = [...document.querySelectorAll(selector)].filter(hit)
		if (!options.length || (!open && options.length !== 1))
			throw Error(`Unexpected number of hit-testable targets (${options.length}) for ${selector}`)
		const button = options[open ? i % Math.min(options.length, 3) : 0]
		timing = {
			marker: 'board-perf-' + visit++,
			open,
			id: button.dataset.open,
			title: button.textContent.trim(),
		}
		return hit(button)
	}
	const ms = (x) => Math.round(x * 10) / 10
	globalThis.finish = async () => {
		await timing.ready
		if (!timing.trusted || !timing.up) throw Error('Browser did not deliver the expected trusted pointer')
		const input = events.filter((e) => e.start >= timing.up - 0.1 && e.start <= timing.received)
		const text = milestones.get(timing.marker)
		// Code can already be in memory while this specific card has never
		// been opened. Keep both dimensions without exporting any task IDs.
		const revisit = timing.open ? seen.has(timing.id) : undefined
		if (timing.open) seen.add(timing.id)
		return {
			revisit,
			requests: timing.open ? timing.requests ?? 0 : undefined,
			requestAt: timing.requestAt !== undefined ? ms(timing.requestAt - timing.up) : undefined,
			text: text ? ms(text - timing.up) : null,
			queue: ms(timing.received - timing.up),
			primary: ms(timing.primary - timing.up),
			full: ms(timing.full - timing.up),
			event: input.length ? Math.max(...input.map((e) => e.duration)) : null,
		}
	}
	window.addEventListener(
		'pointerup',
		(e) => {
			if (timing && e.isTrusted) timing.up = e.timeStamp
		},
		true,
	)
	window.addEventListener(
		'click',
		(e) => {
			if (!timing) return
			const t = timing
			t.received = performance.now()
			t.trusted = e.isTrusted
			t.ready = new Promise((resolve, reject) => {
				const timeout = setTimeout(() => reject(Error('No matching action')), 20000)
				let primary = false
				const watch = new MutationObserver(() => {
					const modal = document.querySelector('dialog.detail[open]')
					if (
						!t.open
							? !!modal
							: !modal?.querySelector('.tools button') ||
								modal.querySelector('h3')?.textContent.trim() !== t.title ||
								new URL(location.href).searchParams.get('task') !== t.id
					)
						return
					if (!primary) {
						primary = true
						if (t.open) modal.querySelector('h3').setAttribute('elementtiming', t.marker)
						afterFrame(() => {
							t.primary = performance.now()
						})
					}
					if (t.open && (!modal.querySelector('.discussion') || !modal.querySelector('.description'))) return
					watch.disconnect()
					afterFrame(() => {
						t.full = performance.now()
						if (t.open && !globalThis.firstDetail) globalThis.firstDetail = { up: t.up, full: t.full }
						clearTimeout(timeout)
						// Allow paint and Event Timing records to arrive before the next gesture.
						setTimeout(resolve, 240)
					})
				})
				watch.observe(document, { subtree: true, childList: true, attributes: true, characterData: true })
			})
		},
		true,
	)
}
// A closed vocabulary lets a report separate API, processing and asset
// stalls without ever exporting request paths, parameters or response text.
function journey(phase) {
	const detail = phase === 'detail' ? globalThis.firstDetail : undefined
	const fail = phase === 'timeout'
	const t = (value) => Math.round(value)
	const rows = performance
		.getEntriesByType('resource')
		.filter(
			(entry) =>
				(detail
					? entry.startTime > globalThis.loadMs && entry.startTime <= detail.full
					: entry.startTime <= (fail ? performance.now() : globalThis.loadMs)) &&
				entry.name.startsWith(location.origin + '/'),
		)
		.map((entry) => {
			const path = new URL(entry.name).pathname
			const base = path.slice('/api/v2/'.length)
			let kind = 'other'
			if (path.startsWith('/api/v2/')) {
				if (
					[
						'info',
						'user/token/refresh',
						'user',
						'user/account-sessions',
						'projects',
						'notifications',
						'system/status',
						'user/settings/general',
					].includes(base)
				)
					kind = base.replaceAll('/', '-')
				else if (/^projects\/\d+\/views\/\d+\/buckets\/tasks$/.test(base)) kind = 'board'
				else if (/^projects\/\d+\/background$/.test(base)) kind = 'background'
				else if (/^tasks\/\d+$/.test(base)) kind = 'task'
				else if (/^tasks\/\d+\/comments$/.test(base)) kind = 'comments'
				else kind = 'api'
			} else if (path.startsWith('/assets/')) {
				const key = path.split('/').pop().split('-')[0]
				const ext = path.split('.').pop()
				kind = ['js', 'css', 'woff2', 'png', 'webp'].includes(ext) ? ext : 'asset'
				if (
					[
						'index',
						'primary',
						'martian',
						'anybody',
						'Board',
						'Project',
						'DetailFields',
						'purify.es',
						'arona',
						'Dashboard',
					].includes(key)
				)
					kind = key + '-' + kind
			}
			return [kind, t(entry.startTime), t(entry.responseStart), t(entry.responseEnd), entry.encodedBodySize]
		})
	if (detail) return { up: t(detail.up), full: t(detail.full), rows }
	if (fail) {
		const surfaces = ['.mast', '#password', '[data-board]', '[data-open]', 'main .stage', '[role=alert]'].map(
			(selector) => document.querySelectorAll(selector).length,
		)
		return { rows, surfaces }
	}
	const nav = performance.getEntriesByType('navigation')[0]
	return { document: [t(nav.responseStart), t(nav.responseEnd), t(nav.domContentLoadedEventEnd)], rows }
}
// A selected station can be active while the user's screen is still
// scrolling. Observe both its acknowledgement and the real, hit-testable
// task button after the track has come to rest.
async function switchStations(p) {
	const results = []
	for (let i = 0; i < stationTaps; i++) {
		const point = await p.evaluate(
			async (index) => {
				const raf = () => new Promise(requestAnimationFrame)
				const selector = '[data-station]'
				const next = document.querySelectorAll(selector)[index]
				if (!next) throw Error('Missing station')
				next.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'instant' })
				await raf()
				const bounds = next.getBoundingClientRect()
				const x = Math.round(bounds.left + bounds.width / 2),
					y = Math.round(bounds.top + bounds.height / 2)
				if (!next.contains(document.elementFromPoint(x, y))) throw Error('Covered station')
				if (next.getAttribute('aria-current') === 'true') throw Error('Already selected')
				globalThis.stationFeedback = new Promise((resolve, reject) => {
					next.addEventListener(
						'pointerup',
						async (e) => {
							if (!e.isTrusted || e.pointerType !== 'touch') {
								reject(Error('Untrusted input'))
								return
							}
							const start = e.timeStamp
							const elapsed = () => Math.round((performance.now() - start) * 10) / 10
							let active, prev
							while (elapsed() < 5000) {
								await raf()
								const track = document.querySelector('[data-track]')
								const lane = document.querySelector('[data-lane="' + next.dataset.station + '"]')
								if (!track || !lane?.classList.contains('active')) continue
								active ??= elapsed()
								const button = lane.querySelector('[data-open]')
								if (!button) continue
								const rect = button.getBoundingClientRect()
								const left = track.getBoundingClientRect().left
								const ready =
									Math.abs(lane.getBoundingClientRect().left - left) < 1.5 &&
									button.contains(
										document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2),
									)
								if (ready && prev === track.scrollLeft) {
									await new Promise((r) => setTimeout(r, 0))
									resolve({ active, settled: elapsed() })
									return
								}
								prev = ready ? track.scrollLeft : null
							}
							reject(Error('Station did not settle'))
						},
						{ once: true },
					)
					setTimeout(() => reject(Error('Missing station release')), 6000)
				})
				return { x, y }
			},
			(i + 1) % 3,
		)
		await p.touchscreen.tap(point.x, point.y)
		results.push(await p.evaluate(() => globalThis.stationFeedback))
	}
	assert.ok(!(await p.evaluate(() => globalThis.blocked)))
	return results
}

async function trial(width) {
	const mobile = width <= 500
	// A controlling service worker can return a cached or streamed response
	// with transferSize=0. Run the exact same gestures separately without it
	// when isolating compressed transfer cost. Never change server headers.
	const noWorker = process.env.MEASURE_WITHOUT_SERVICE_WORKER === '1'
	const context = await browser.newContext({
		serviceWorkers: noWorker ? 'block' : 'allow',
		locale: 'zh-CN',
		hasTouch: mobile,
		isMobile: mobile,
		storageState: state,
		viewport: { width, height: mobile ? 844 : 720 },
	})
	await context.addInitScript(measure)
	const p = await context.newPage()
	p.setDefaultTimeout(20000)
	p.on('pageerror', (err) => errors.push(err.name))
	p.on('request', (req) => {
		const u = new URL(req.url())
		if (u.origin !== base && !['blob:', 'data:'].includes(u.protocol)) errors.push('external')
	})
	const cdp = await context.newCDPSession(p)
	const rate = mobile ? 4 : 1
	await cdp.send('Emulation.setCPUThrottlingRate', { rate })
	const tap = async (open, i, next, back = false) => {
		const { x, y } = await p.evaluate((args) => globalThis.begin(args), { open, i, next, back })
		if (mobile) await p.touchscreen.tap(x, y)
		else await p.mouse.click(x, y)
		return p.evaluate(() => globalThis.finish())
	}
	const open = [],
		close = [],
		next = [],
		previous = []
	const slow = FOCUS === 'slow'
	await cdp.send('Network.enable')
	const failures = {}
	cdp.on('Network.loadingFailed', (e) => {
		const category = [
			'net::ERR_ABORTED',
			'net::ERR_NETWORK_CHANGED',
			'net::ERR_INTERNET_DISCONNECTED',
			'net::ERR_TIMED_OUT',
			'net::ERR_CONNECTION_RESET',
			'net::ERR_FAILED',
		].includes(e.errorText)
			? e.errorText
			: 'other'
		failures[category] = (failures[category] ?? 0) + 1
		if (e.errorText === 'net::ERR_NETWORK_CHANGED') errors.push('network changed: ' + e.type)
	})
	if (slow) {
		await cdp.send('Network.emulateNetworkConditions', {
			offline: false,
			latency: 180,
			downloadThroughput: 768000 / 8,
			uploadThroughput: 768000 / 8,
		})
	}
	const waitForCard = async (phase) => {
		try {
			await p.waitForFunction(() => globalThis.loadMs > 0)
		} catch (error) {
			const sample = await p.evaluate(journey, 'timeout')
			console.error('First-card timeout', phase, JSON.stringify({ ...sample, failures }))
			throw error
		}
	}
	await p.goto(target)
	await waitForCard('cold')
	await expect(p.locator('[data-board] [data-station]')).toHaveCount(30)
	// Model reading the first row before opening a task, with no synthetic warmup.
	await p.waitForTimeout(360)
	for (let i = 0; i < passes; i++) {
		open.push(await tap(true, i))
		if (i === 0 && steps) {
			const active = Number(new URL(p.url()).searchParams.get('task'))
			const start = series.findIndex((item) => item.id === active)
			if (start < 0 || start + steps >= series.length) throw Error('Check the initial column and loaded page')
			for (let step = 1; step <= steps; step++) next.push(await tap(true, 0, series[start + step]))
			if (roundTrip) {
				for (let step = steps - 1; step >= 0; step--)
					previous.push(await tap(true, 0, series[start + step], true))
			}
		}
		const targetId = new URL(p.url()).searchParams.get('task')
		close.push(await tap(false, i, undefined, roundTrip && i === 0))
		if (roundTrip) {
			await p.waitForFunction((id) => {
				const button = document.activeElement
				if (!id || button?.getAttribute('data-open') !== id) return false
				const rect = button.getBoundingClientRect()
				return button.contains(document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2))
			}, targetId)
		}
	}
	assert.ok(!(await p.evaluate(() => globalThis.blocked)))
	const { load, initial, fields } = await p.evaluate(() => {
		const initial = { js: 0, css: 0, images: 0, fonts: 0, api: 0 },
			fields = { ...initial }
		for (const r of performance.getEntriesByType('resource')) {
			if (!r.transferSize || !r.name.startsWith(location.origin + '/')) continue
			const ext = new URL(r.name).pathname
			const key = ext.endsWith('.js')
				? 'js'
				: ext.endsWith('.css')
					? 'css'
					: ext.endsWith('.woff2')
						? 'fonts'
						: /\.(webp|svg|png|jpg|gif)$/.test(ext)
							? 'images'
							: ext.startsWith('/api/')
								? 'api'
								: null
			if (key) (r.startTime <= globalThis.loadMs ? initial : fields)[key] += r.encodedBodySize
		}
		return { load: globalThis.loadMs, initial, fields }
	})
	const phases = process.env.BOARD_PHASES === '1' ? { cold: await p.evaluate(journey) } : undefined
	if (reenter) phases.firstDetail = await p.evaluate(journey, 'detail')
	let warm
	if (slow || reenter) {
		await p.reload({ waitUntil: 'domcontentloaded' })
		await waitForCard('warm')
		if (phases) phases.warm = await p.evaluate(journey)
		warm = await p.evaluate(() => ({
			ms: globalThis.loadMs,
			js: performance.getEntriesByType('resource').filter((r) => r.transferSize && r.name.endsWith('.js'))
				.length,
		}))
		if (reenter) {
			await expect(p.locator('[data-board] [data-station]')).toHaveCount(30)
			await p.waitForTimeout(360)
			warm.open = await tap(true, 0)
			warm.close = await tap(false, 0)
			phases.nextDetail = await p.evaluate(journey, 'detail')
			for (const at of [phases.cold, phases.warm])
				assert.equal(at.rows.filter(([kind]) => kind === 'board').length, 1)
			for (const at of [phases.firstDetail, phases.nextDetail])
				assert.equal(at.rows.filter(([kind]) => kind === 'task').length, 1)
		}
		assert.ok(!(await p.evaluate(() => globalThis.blocked)))
	}
	const stations = stationTaps && mobile ? await switchStations(p) : undefined
	state = await context.storageState()
	await context.close()
	console.log(
		JSON.stringify({
			version: browser.version(),
			width,
			rate,
			mobile,
			slow,
			noWorker: noWorker || undefined,
			load,
			warm,
			initial,
			fields,
			open,
			close,
			next: steps ? next : undefined,
			previous: roundTrip ? previous : undefined,
			phases,
			stations,
		}),
	)
}
try {
	const ctx = await browser.newContext()
	const res = await ctx.request.post(base + '/api/v2/login', {
		data: { username: 'mapper', password: LAB_LOGIN },
	})
	assert.ok(res.ok())
	const { token } = await res.json()
	const query = await ctx.request.get(base + '/api/v2/projects?per_page=50', {
		headers: { authorization: 'Bearer ' + token },
	})
	const project = (await query.json()).items.find((p) => p.identifier === 'ATLAS')
	const view = project.views.find((v) => v.view_kind === 'kanban')
	target = base + '/projects/' + project.id + '/' + view.id
	if (steps) {
		const records = await ctx.request.get(
			base +
				'/api/v2/projects/' +
				project.id +
				'/views/' +
				view.id +
				'/buckets/tasks?per_page=25&sort_by=position&order_by=asc&expand=comment_count&expand=is_unread',
			{ headers: { authorization: 'Bearer ' + token } },
		)
		assert.ok(records.ok())
		series = (await records.json()).items[0].tasks.map(({ id, title }) => ({ id, title }))
	}
	state = await ctx.storageState()
	await ctx.close()
	for (const width of WIDTHS.split(',').map(Number)) await trial(width)
	assert.deepEqual(errors, [])
} finally {
	await browser.close()
}
