/** Per-gesture CDP costs on the synthetic ATLAS board. Run exclusively on a
 * disposable loopback clone, see BOARD-DETAIL.md. Profiler frames and CDP
 * events stay in memory. Emit only durations and counts, never task text,
 * cookies, request parameters, trace files or individual JS stack frames. */
import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { SourceMap } from 'node:module'
import { join } from 'node:path'
import { chromium, expect } from '@playwright/test'

const { builds, urls, password, trace, slow, worker, rounds, widths } = JSON.parse(readFileSync(0, 'utf8'))
assert.ok(password && Number.isInteger(rounds) && rounds >= 1 && rounds <= 30)
assert.ok(widths.length && widths.every((w) => [390, 1366].includes(w)))
for (const key of builds) assert.ok(/^[a-z0-9]+$/.test(key) && /^http:\/\/127\.0\.0\.1:\d+$/.test(urls[key]))
const browser = await chromium.launch()
const ms = (n) => Math.round(n * 10) / 10
const maps = new Map()
const mapDirectory = process.env.BOARD_CPU_MAPS
if (mapDirectory) {
	assert.ok(trace && Object.keys(urls).length === 1)
	for (const name of readdirSync(mapDirectory)) {
		if (!/^[\w.-]+-[\w-]{8}\.js\.map$/.test(name)) continue
		const payload = JSON.parse(readFileSync(join(mapDirectory, name), 'utf8'))
		maps.set(name.slice(0, -4), new SourceMap({ ...payload, sourcesContent: [] }))
	}
	assert.ok(maps.size > 20)
}

function interactionPhases(actions) {
	const modalEnd = actions.modalAt + actions.dialog
	return [
		['queue', 0, actions.input],
		['beforeModal', actions.input, actions.modalAt],
		['modal', actions.modalAt, modalEnd],
		['beforePaint', modalEnd, actions.text],
		['afterPaint', actions.text, actions.full],
	].filter(([, lower, upper]) => Number.isFinite(lower) && Number.isFinite(upper) && upper > lower)
}

function sourcePhases(profile, origin, navigationStart, start, phases) {
	const sources = new Map()
	const parents = new Map()
	const frames = new Map()
	for (const { id, children, callFrame } of profile.nodes) {
		for (const child of children ?? []) parents.set(child, id)
		const { url, lineNumber, columnNumber, functionName } = callFrame
		if (functionName === '(idle)') frames.set(id, 'Idle')
		if (functionName === '(garbage collector)') frames.set(id, 'GC')
		if (!url.startsWith(origin + '/assets/')) continue
		const map = maps.get(url.slice(origin.length + 8))
		const path = map?.findEntry(lineNumber, columnNumber).originalSource ?? ''
		const file = /(?:^|\/)src\/(board|core|workspace|shell|editor|tasks)\/([\w.-]+\.(?:svelte|ts))$/.exec(path)
		if (file && !path.includes('/node_modules/')) sources.set(id, file[1] + '/' + file[2])
		else if (path.includes('/node_modules/')) frames.set(id, 'Dependencies')
	}
	const counts = phases.map(() => new Map())
	let now = profile.startTime / 1000 - navigationStart * 1000 - start
	for (let index = 0; index < profile.samples.length; index++) {
		const before = now
		now += profile.timeDeltas[index] / 1000
		const sample = profile.samples[index]
		let source = sources.get(sample) ?? frames.get(sample)
		if (source !== 'Idle' && source !== 'GC') {
			let caller = sample
			while (caller !== undefined && !sources.has(caller)) caller = parents.get(caller)
			if (caller !== undefined) source = sources.get(caller)
		}
		for (const [phase, [, lower, upper]] of phases.entries()) {
			const time = Math.min(now, upper) - Math.max(before, lower)
			if (time <= 0) continue
			const group = source ?? 'Browser'
			const total = counts[phase]
			total.set(group, (total.get(group) ?? 0) + time)
		}
	}
	return Object.fromEntries(phases.map(([label], phase) => {
		const longest = [...counts[phase]].sort((a, b) => b[1] - a[1]).slice(0, 9)
		return [label, Object.fromEntries(longest.map(([key, time]) => [key, ms(time)]))]
	}))
}

function layoutPhases(events, navigationStart, start, phases) {
	const result = {}
	const origin = navigationStart * 1000 + start
	for (const [label, lower, upper] of phases) {
		const costs = { style: 0, layout: 0, stylePasses: 0, layouts: 0 }
		for (const { name, at, dur } of events) {
			if (name !== 'Layout' && name !== 'UpdateLayoutTree') continue
			const begin = at - origin
			const time = Math.min(begin + dur, upper) - Math.max(begin, lower)
			if (time <= 0) continue
			if (name === 'Layout') {
				costs.layout += time
				costs.layouts += 1
			} else {
				costs.style += time
				costs.stylePasses += 1
			}
		}
		result[label] = { ...costs, style: ms(costs.style), layout: ms(costs.layout) }
	}
	return result
}

function prepare(trace) {
	const fetch = globalThis.fetch
	let current
	let reads = 0,
		blocked = false
	globalThis.fetch = function (resource, opts) {
		const u = new URL(resource instanceof Request ? resource.url : resource, location.href)
		const method = opts?.method ?? (resource instanceof Request ? resource.method : 'GET')
		if (
			u.origin !== location.origin ||
			!(
				method === 'GET' ||
				method === 'HEAD' ||
				(method === 'POST' && u.pathname === '/api/v2/user/token/refresh')
			)
		) {
			blocked = true
			return Promise.reject(Error('Unexpected write'))
		}
		if (/^\/api\/v2\/tasks\/\d+$/.test(u.pathname)) {
			reads++
			if (current?.open) current.start = performance.now()
		}
		return fetch.call(this, resource, opts)
	}
	if (trace) {
		window.addEventListener('popstate', () => {
			if (current && !current.open) current.history = performance.now()
		})
		for (const name of ['showModal', 'close']) {
			const proto = HTMLDialogElement.prototype,
				original = proto[name]
			proto[name] = function (...args) {
				const t = performance.now()
				if (current) current.modalAt = t
				const result = original.call(this, ...args)
				if (current) current.dialog += performance.now() - t
				return result
			}
		}
	}
	const events = [],
		marks = []
	const interactions = new PerformanceObserver((entries) => {
		for (const e of entries.getEntries())
			if (e.name === 'pointerup' || e.name === 'click') events.push([e.startTime, e.duration])
	})
	interactions.observe({ type: 'event', durationThreshold: 16 })
	performance.setResourceTimingBufferSize(1000)
	const text = new PerformanceObserver((entries) => {
		for (const e of entries.getEntries())
			if (e.identifier.startsWith('board-title-'))
				marks.push([e.identifier, e.presentationTime || e.renderTime])
	})
	text.observe({ type: 'element' })
	const frame = (fn) => requestAnimationFrame(() => setTimeout(fn, 0))
	const selector = '[data-board] [data-card] [data-open]'
	let card
	globalThis.target = (open, i) => {
		const button = open
			? document.querySelector(selector)
			: document.querySelector('dialog.detail[open] > .inside > header > button[aria-label="关闭"]')
		const box = button.getBoundingClientRect()
		const x = Math.round(box.left + box.width / 2),
			y = Math.round(box.top + box.height / 2)
		if (!button.contains(document.elementFromPoint(x, y))) throw Error('Target obscured')
		if (open) card = button
		current = { open, marker: 'board-title-' + i, dialog: 0 }
		return { x, y }
	}
	window.addEventListener(
		'pointerup',
		(e) => {
			if (current && e.isTrusted) current.up = e.timeStamp
		},
		true,
	)
	window.addEventListener(
		'click',
		(e) => {
			if (!current || !e.isTrusted) return
			const t = current
			t.click = performance.now()
			t.ready = new Promise((resolve, reject) => {
				const deadline = setTimeout(() => reject(Error('Readiness timeout')), 20000)
				const watch = new MutationObserver(() => {
					const modal = document.querySelector('dialog.detail[open]')
					const task = new URL(location.href).searchParams.get('task')
					const title = modal?.querySelector('h3')
					if (
						t.open
							? !modal?.querySelector('.tools button') ||
								title?.textContent.trim() !== card.textContent.trim() ||
								task !== card.dataset.open
							: modal || task
					)
						return
					if (!t.dom) {
						t.dom = performance.now()
						if (t.open) title.setAttribute('elementtiming', t.marker)
						frame(() => (t.frame = performance.now()))
					}
					if (t.open && (!modal.querySelector('.discussion') || !modal.querySelector('.description'))) return
					watch.disconnect()
					frame(() => {
						t.full = performance.now()
						clearTimeout(deadline)
						setTimeout(resolve, 240)
					})
				})
				watch.observe(document, { subtree: true, childList: true, attributes: true, characterData: true })
			})
		},
		true,
	)
	globalThis.report = async () => {
		const t = current
		await t.ready
		if (!t.up || !t.click || !t.frame || !t.full || blocked)
			throw Error('Untrusted input or unexpected write')
		if (!t.open) {
			const b = document.activeElement,
				r = b.getBoundingClientRect()
			if (
				!card.dataset.open ||
				b.dataset.open !== card.dataset.open ||
				!b.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2))
			)
				throw Error('Lost return focus')
		}
		const resource = performance
			.getEntriesByType('resource')
			.find((e) => e.startTime >= t.up && /^\/api\/v2\/tasks\/\d+$/.test(new URL(e.name).pathname))
		const event = Math.max(
			0,
			...events.filter(([start]) => start >= t.up - 0.1 && start <= t.click).map(([, d]) => d),
		)
		const elapsed = (n) => (n ? Math.round((n - t.up) * 10) / 10 : undefined)
		return {
			start: t.up,
			input: elapsed(t.click),
			history: elapsed(t.history),
			modalAt: elapsed(t.modalAt),
			request: elapsed(t.start),
			wire: elapsed(resource?.startTime),
			response: elapsed(resource?.responseEnd),
			event: event || undefined,
			dom: elapsed(t.dom),
			frame: elapsed(t.frame),
			full: elapsed(t.full),
			text: t.open ? elapsed(marks.find(([key]) => key === t.marker)?.[1]) : undefined,
			dialog: trace ? Math.round(t.dialog * 10) / 10 : undefined,
			reads,
		}
	}
}
async function metrics(cdp) {
	const data = await cdp.send('Performance.getMetrics')
	return Object.fromEntries(data.metrics.map((m) => [m.name, m.value]))
}
function costs(before, after) {
	const delta = (k) => ms((after[k] - before[k]) * 1000)
	return {
		task: delta('TaskDuration'),
		script: delta('ScriptDuration'),
		style: delta('RecalcStyleDuration'),
		layout: delta('LayoutDuration'),
		stylePasses: after.RecalcStyleCount - before.RecalcStyleCount,
		layouts: after.LayoutCount - before.LayoutCount,
	}
}
async function beginTrace(cdp) {
	const events = []
	let main
	const collect = ({ value }) => {
		for (const { name, ph, ts, dur, args, pid, tid } of value) {
			if (name === 'EventDispatch' && args?.data?.type === 'click') main = pid + '/' + tid
			if (
				ph === 'X' &&
				[
					'UpdateLayoutTree',
					'Paint',
					'Layout',
					'RunTask',
					'EvaluateScript',
					'EventDispatch',
					'RunMicrotasks',
					'PrePaint',
				].includes(name)
			)
				events.push({
					main: pid + '/' + tid,
					name,
					at: ts / 1000,
					dur: dur / 1000,
					n: args?.elementCount ?? args?.beginData?.elementCount ?? 0,
				})
		}
	}
	cdp.on('Tracing.dataCollected', collect)
	await cdp.send('Tracing.start', {
		categories: 'devtools.timeline,disabled-by-default-devtools.timeline',
		transferMode: 'ReportEvents',
	})
	await cdp.send('Profiler.start')
	return async (origin, navigationStart, start, actions) => {
		const { profile } = await cdp.send('Profiler.stop')
		const stopped = new Promise((resolve) => cdp.once('Tracing.tracingComplete', resolve))
		await cdp.send('Tracing.end')
		await stopped
		cdp.off('Tracing.dataCollected', collect)
		const samples = {},
			timeline = {}
		for (const {
			callFrame: { url, functionName },
			hitCount,
		} of profile.nodes) {
			if (!hitCount || functionName === '(idle)') continue
			const asset = /\/assets\/([\w.]+)-[\w-]{8}\.js$/.exec(url)?.[1]
			const category = asset ?? (functionName === '(garbage collector)' ? 'GC' : 'native')
			samples[category] = (samples[category] ?? 0) + hitCount
		}
		assert.ok(main, 'No main-frame click in trace')
		const mainEvents = events.filter((e) => e.main === main)
		for (const { name, dur, n } of mainEvents) {
			const v = (timeline[name] ??= { total: 0, longest: 0, elements: 0 })
			v.total += dur
			v.longest = Math.max(v.longest, dur)
			v.elements += n
		}
		for (const v of Object.values(timeline)) {
			v.total = ms(v.total)
			v.longest = ms(v.longest)
		}
		const phases = actions.text ? interactionPhases(actions) : []
		const source =
			maps.size && phases.length ? sourcePhases(profile, origin, navigationStart, start, phases) : undefined
		return {
			timeline,
			samples,
			layoutPhases: phases.length ? layoutPhases(mainEvents, navigationStart, start, phases) : undefined,
			phases: source,
		}
	}
}
async function trial(build, width) {
	const base = urls[build]
	const mobile = width === 390
	const context = await browser.newContext({
		locale: 'zh-CN',
		hasTouch: mobile,
		isMobile: mobile,
		serviceWorkers: worker ? 'allow' : 'block',
		viewport: { width, height: mobile ? 844 : 720 },
	})
	const login = await context.request.post(base + '/api/v2/login', { data: { username: 'mapper', password } })
	assert.equal(login.status(), 200)
	const { token } = await login.json()
	const query = await context.request.get(base + '/api/v2/projects?per_page=50', {
		headers: { authorization: 'Bearer ' + token },
	})
	assert.ok(query.ok())
	const project = (await query.json()).items.find((p) => p.identifier === 'ATLAS')
	const view = project.views.find((v) => v.view_kind === 'kanban')
	await context.addInitScript(prepare, trace)
	const page = await context.newPage()
	page.setDefaultTimeout(20000)
	const errors = []
	page.on('pageerror', (err) => errors.push(err.name))
	page.on('request', (req) => {
		const u = new URL(req.url())
		if (u.origin !== base && !['data:', 'blob:'].includes(u.protocol)) errors.push('external')
	})
	const cdp = await context.newCDPSession(page)
	const rate = mobile ? 4 : 1
	await cdp.send('Emulation.setCPUThrottlingRate', { rate })
	await cdp.send('Performance.enable')
	if (trace) {
		await cdp.send('Profiler.enable')
		await cdp.send('Profiler.setSamplingInterval', { interval: 250 })
	}
	if (slow) {
		await cdp.send('Network.enable')
		await cdp.send('Network.emulateNetworkConditions', {
			offline: false,
			latency: 180,
			downloadThroughput: 768000 / 8,
			uploadThroughput: 768000 / 8,
		})
	}
	await page.goto(base + '/projects/' + project.id + '/' + view.id)
	await page.locator('[data-board] [data-card] [data-open]').first().waitFor()
	await expect(page.locator('[data-board] [data-station]')).toHaveCount(30)
	await page.waitForTimeout(360)
	const nodes = await page.evaluate(() => ({
		total: document.querySelectorAll('*').length,
		board: document.querySelectorAll('[data-board] *').length,
		cards: document.querySelectorAll('[data-card]').length,
		controlled: !!navigator.serviceWorker?.controller,
	}))
	for (let i = 0; i < rounds; i++) {
		for (const open of [true, false]) {
			const { x, y } = await page.evaluate(([open, i]) => globalThis.target(open, i), [open, i])
			const finish = trace ? await beginTrace(cdp) : null
			const before = await metrics(cdp)
			if (mobile) await page.touchscreen.tap(x, y)
			else await page.mouse.click(x, y)
			const { start, ...result } = await page.evaluate(() => globalThis.report())
			const after = await metrics(cdp)
			const profile = finish ? await finish(base, before.NavigationStart, start, result) : undefined
			assert.equal(result.reads, 1)
			console.log(
				JSON.stringify({
					version: browser.version(),
					build,
					width,
					rate,
					slow,
					worker,
					nodes,
					i,
					open,
					...result,
					...costs(before, after),
					profile,
				}),
			)
		}
	}
	assert.deepEqual(errors, [])
	await context.close()
}
try {
	for (const name of builds) for (const width of widths) await trial(name, width)
} finally {
	await browser.close()
}
