/**
 * Isolated Chromium measurements. No links, headers, raw traces, function names,
 * profile URLs, form values, task IDs, cookies or storage-state files are saved.
 * Browser-only throttling. Emit one JSON line per viewport.
 */
import assert from 'node:assert/strict'
import { chromium, expect } from '@playwright/test'

const { LAB_ORIGIN: base, LAB_LOGIN, FOCUS = 'all', WIDTHS = '1366,390', PASSES = '12' } = process.env
assert.ok(
	LAB_LOGIN && process.env.DATABASE_URL?.endsWith('/candidate') && /^http:\/\/127\.0\.0\.1:\d+$/.test(base),
)
const passes = Number(PASSES)
assert.ok(Number.isInteger(passes) && passes > 0 && passes <= 100)
const browser = await chromium.launch()
const device = await browser.newBrowserCDPSession()
const { gpu } = await device.send('SystemInfo.getInfo')
const gpuMode = /SwiftShader|llvmpipe|Software/i.test(JSON.stringify(gpu.devices)) ? 'software' : 'unverified'
const errors = []
let state, target

/** The driver uses the page's actual click handlers and visible task panels.
 * Run again with the CPU sampler off to prevent profiler overhead in reported
 * frame intervals. Each sample includes the next RAF after the required state. */
async function cycle(passes) {
	const ms = (time) => Math.round(time * 100) / 100
	const frames = [],
		steps = [],
		counts = {},
		busy = []
	const observe = new PerformanceObserver((entries) => {
		for (const e of entries.getEntries()) busy.push(Math.round(e.duration))
	})
	observe.observe({ type: 'longtask' })
	let animation
	function frame(t) {
		performance.mark('a3-frame')
		frames.push(t)
		animation = requestAnimationFrame(frame)
	}
	animation = requestAnimationFrame(frame)
	const wait = () => new Promise(requestAnimationFrame)
	const stations = [...document.querySelectorAll('[data-station]')]
	const action = async (kind, start, ready) => {
		await wait()
		const begin = performance.now(),
			at = frames.length - 1
		start()
		for (let i = 0; i < 180; i++) {
			await wait()
			if (!ready()) continue
			await wait()
			steps.push({ kind, first: at, final: frames.length - 1, time: ms(performance.now() - begin) })
			return
		}
		throw Error('Timed out waiting for ' + kind)
	}
	const visible = () => document.querySelector('dialog[open] .navigation')
	const current = () => new URL(location.href).searchParams.get('task')
	for (let i = 0; i < passes; i++) {
		const station = stations[(i + 1) % 3]
		const lane = () => document.querySelector('[data-lane="' + station.dataset.station + '"]')
		await action(
			'station',
			() => station.click(),
			() => lane()?.classList.contains('active') && lane()?.querySelector('[data-open]'),
		)
		const row = lane().querySelector('[data-card]')
		await action(
			'open',
			() => row.querySelector('[data-open]').click(),
			() => current() === row.dataset.card && visible(),
		)
		if (i % 2 === 0) {
			const next = visible().querySelector('button[aria-label="下一项"]:not([aria-disabled=true])')
			if (next)
				await action(
					'next',
					() => next.click(),
					() => current() && current() !== row.dataset.card && visible(),
				)
		}
		await action(
			'close',
			() => document.querySelector('dialog[open] header button').click(),
			() => !current() && !visible(),
		)
	}
	await wait()
	cancelAnimationFrame(animation)
	observe.disconnect()
	for (const name of ['card', 'lane', 'station'])
		counts[name] = document.querySelectorAll('[data-' + name + ']').length
	counts.dom = document.querySelectorAll('*').length
	return { steps, counts, busy, intervals: frames.slice(1).map((v, i) => ms(v - frames[i])) }
}

async function frameProfile(page, cdp) {
	const events = []
	const keep = new Set([
		'a3-frame',
		'RunTask',
		'Layout',
		'UpdateLayoutTree',
		'Paint',
		'PrePaint',
		'EvaluateScript',
		'FunctionCall',
		'EventDispatch',
		'RunMicrotasks',
		'V8.GC_MC',
		'V8.GC_SCAVENGER',
	])
	const collect = ({ value }) => {
		for (const { name, pid, tid, ts, dur } of value)
			if (keep.has(name)) events.push({ name, pid, tid, ts, dur })
	}
	cdp.on('Tracing.dataCollected', collect)
	await cdp.send('Tracing.start', {
		categories: 'blink.user_timing,toplevel,devtools.timeline,disabled-by-default-devtools.timeline',
		transferMode: 'ReportEvents',
	})
	const actions = await page.evaluate(cycle, passes)
	const done = new Promise((resolve) => cdp.once('Tracing.tracingComplete', resolve))
	await cdp.send('Tracing.end')
	const { dataLossOccurred } = await done
	assert.ok(!dataLossOccurred)
	cdp.off('Tracing.dataCollected', collect)
	const ticks = events.filter((e) => e.name === 'a3-frame').sort((a, b) => a.ts - b.ts)
	assert.equal(ticks.length, actions.intervals.length + 1)
	const { pid, tid } = ticks[0]
	const spans = events.filter((e) => e.pid === pid && e.tid === tid && e.dur > 0).sort((a, b) => a.ts - b.ts)
	const groups = {
		RunTask: 'main',
		Layout: 'layout',
		UpdateLayoutTree: 'style',
		Paint: 'paint',
		PrePaint: 'paint',
		'V8.GC_MC': 'gc',
		'V8.GC_SCAVENGER': 'gc',
	}
	const cost = {}
	// Overlapping trace spans are counted only once within a category.
	// Do not add across categories, synchronous layout can be nested in JS.
	for (const type of ['main', 'layout', 'style', 'paint', 'script', 'gc']) {
		const list = spans.filter((e) => (groups[e.name] ?? 'script') === type)
		let k = 0
		cost[type] = ticks.slice(1).map(({ ts: end }, i) => {
			const start = ticks[i].ts
			let pos = start,
				duration = 0
			while (k < list.length && list[k].ts + list[k].dur <= start) k++
			for (let j = k; j < list.length && list[j].ts < end; j++) {
				const left = Math.max(pos, list[j].ts),
					right = Math.min(end, list[j].ts + list[j].dur)
				duration += Math.max(0, right - left)
				pos = Math.max(pos, right)
			}
			return Math.round(duration / 10) / 100
		})
	}
	assert.ok(
		cost.main.some((t) => t > 0),
		'Missing renderer main-thread task spans',
	)
	return { ...actions, cost }
}

const scripts = [
	'Board',
	'board',
	'Project',
	'Detail',
	'BoardPage',
	'Shell',
	'index',
	'vendor',
	'core',
	'editor',
	'cards',
	'workspace',
	'ui',
	'icons',
	'svelte',
	'query',
	'Details',
	'app',
	'Agent',
	'chunk',
	'runtime',
	'esm',
]
function moduleName(url) {
	if (!url.startsWith(base + '/assets/')) return 'runtime'
	const name = url.slice((base + '/assets/').length).split('-')[0]
	return scripts.includes(name) ? name : 'module'
}
function foldedCPU(profile) {
	const stacks = new Map()
	const nodes = new Map(profile.nodes.map((node) => [node.id, node]))
	const parents = new Map()
	for (const n of profile.nodes) for (const id of n.children ?? []) parents.set(id, n.id)
	const keys = new Map()
	function key(n) {
		if (keys.has(n.id)) return keys.get(n.id)
		const { functionName: name, url, lineNumber, columnNumber } = n.callFrame
		const label = name === '(garbage collector)' ? 'GC' : name === '(program)' ? 'native' : moduleName(url)
		const value =
			label === 'runtime' || label === 'GC' || label === 'native'
				? label
				: label + '@' + (lineNumber + 1) + ':' + (columnNumber + 1)
		keys.set(n.id, value)
		return value
	}
	let idle = 0
	for (const sample of profile.samples) {
		const path = []
		let id = sample
		while (id) {
			const node = nodes.get(id),
				name = node.callFrame.functionName
			if (name === '(idle)') break
			if (name !== '(root)') path.push(key(node))
			id = parents.get(id)
		}
		if (!path.length) {
			idle++
			continue
		}
		const folded = path
			.reverse()
			.filter((v, i, a) => v !== 'runtime' || a[i - 1] !== 'runtime')
			.join(' ')
		stacks.set(folded, (stacks.get(folded) ?? 0) + 1)
	}
	return { idle, stacks: [...stacks].sort((a, b) => b[1] - a[1]) }
}

async function network(page, cdp) {
	const result = []
	await cdp.send('Network.emulateNetworkConditions', {
		offline: false,
		latency: 180,
		downloadThroughput: 768000 / 8,
		uploadThroughput: 768000 / 8,
	})
	for (const phase of ['cold', 'warm']) {
		await page.goto(target, { waitUntil: 'domcontentloaded' })
		await page.waitForFunction(() => globalThis.firstCard > 0)
		const sample = await page.evaluate(async () => {
			await document.fonts.ready
			function kind(s) {
				const path = new URL(s).pathname
				if (path.startsWith('/assets/')) {
					const name = path.substring(8).split('-')[0]
					const group = [
						'index',
						'Board',
						'BoardPage',
						'Project',
						'Shell',
						'Detail',
						'core',
						'query',
						'vendor',
						'runtime',
						'esm',
					].includes(name)
						? name
						: 'asset'
					const ext = s.split('.').at(-1)
					return group + '.' + (['js', 'css', 'webp', 'woff2', 'png', 'svg'].includes(ext) ? ext : 'other')
				}
				if (path.startsWith('/api/v2/')) {
					if (path === '/api/v2/projects') return 'projects'
					if (path.endsWith('/buckets/tasks')) return 'board.tasks'
					if (path.endsWith('/user/token/refresh')) return 'session'
					if (path.endsWith('/user')) return 'account'
					return 'api'
				}
				return 'document'
			}
			const items = [
				...performance.getEntriesByType('navigation'),
				...performance.getEntriesByType('resource'),
			]
				.filter((e) => e.name.startsWith(location.origin + '/'))
				.map((e) => [
					kind(e.name),
					Math.round(e.startTime),
					Math.round(e.responseStart),
					Math.round(e.responseEnd),
					e.transferSize,
					e.encodedBodySize,
				])
			return {
				card: Math.round(globalThis.firstCard),
				fcp: Math.round(performance.getEntriesByName('first-contentful-paint')[0]?.startTime ?? -1),
				items,
			}
		})
		assert.ok(sample.items.some(([name]) => name === 'board.tasks'))
		if (phase === 'warm')
			assert.ok(!sample.items.some(([name, , , , bytes]) => name.endsWith('.js') && bytes > 0))
		result.push({ phase, ...sample })
	}
	await cdp.send('Network.emulateNetworkConditions', {
		offline: false,
		latency: 0,
		downloadThroughput: -1,
		uploadThroughput: -1,
	})
	return result
}

async function trial(width) {
	const mobile = width <= 500
	const context = await browser.newContext({
		locale: 'zh-CN',
		hasTouch: mobile,
		isMobile: mobile,
		storageState: state,
		viewport: { width, height: mobile ? 844 : 720 },
	})
	await context.addInitScript(() => {
		const native = globalThis.fetch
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
			return native.call(this, input, init)
		}
		performance.setResourceTimingBufferSize(1000)
		const observer = new MutationObserver(() => {
			const card = document.querySelector('[data-board] [data-card] [data-open]')
			if (!card) return
			observer.disconnect()
			requestAnimationFrame(() =>
				requestAnimationFrame(() => {
					if (card.isConnected && card.getBoundingClientRect().width) globalThis.firstCard = performance.now()
				}),
			)
		})
		observer.observe(document, { subtree: true, childList: true })
	})
	const p = await context.newPage()
	p.setDefaultTimeout(75000)
	p.on('pageerror', (err) => errors.push(err.name))
	p.on('request', (req) => {
		const u = new URL(req.url())
		if (u.origin !== base && !['blob:', 'data:'].includes(u.protocol)) errors.push('external')
	})
	const cdp = await context.newCDPSession(p)
	await cdp.send('Network.enable')
	const result = { width, rate: mobile ? 4 : 1, gpuMode, version: browser.version() }
	if (FOCUS === 'all' || FOCUS === 'net') result.network = await network(p, cdp)
	if (FOCUS !== 'net') {
		await cdp.send('Emulation.setCPUThrottlingRate', { rate: result.rate })
		await p.goto(target)
		await p.waitForFunction(() => globalThis.firstCard > 0)
		await expect(p.locator('[data-board] [data-station]')).toHaveCount(30)
		await p.evaluate(cycle, 3)
		await p.waitForTimeout(280)
		result.frames = await frameProfile(p, cdp)
		if (FOCUS !== 'frames') {
			await p.waitForTimeout(280)
			await cdp.send('Profiler.enable')
			await cdp.send('Profiler.setSamplingInterval', { interval: 1000 })
			await cdp.send('Profiler.start')
			await p.evaluate(cycle, passes)
			const { profile } = await cdp.send('Profiler.stop')
			result.cpu = foldedCPU(profile)
		}
	}
	assert.ok(!(await p.evaluate(() => globalThis.blocked)))
	state = await context.storageState()
	await context.close()
	console.log(JSON.stringify(result))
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
	state = await ctx.storageState()
	await ctx.close()
	for (const width of WIDTHS.split(',').map(Number)) await trial(width)
	assert.deepEqual(errors, [])
} finally {
	await browser.close()
}
