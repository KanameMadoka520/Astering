/** Local profiling only. Source maps are generated separately from production,
 * then removed from the web root before launch. The CPU profile, URLs, credentials
 * and source positions never leave this process. Report coarse source totals. */
import assert from 'node:assert/strict'
import { SourceMap } from 'node:module'
import { readFileSync, readdirSync, realpathSync, lstatSync } from 'node:fs'
import { join } from 'node:path'
import { browser, ENGINE, url, LAB_LOGIN } from './lab.mjs'
assert.equal(ENGINE, 'chromium')
const root = realpathSync(process.env.ASTERING_LAB_DIR)
const tag = process.env.MAP_PROFILE
assert.match(tag, /^account[0-9]{2,5}$/)
const dir = join(root, 'board', 'maps', tag)
assert.equal(realpathSync(dir), dir)
const maps = new Map()
for (const file of readdirSync(dir)) {
	if (!/^[a-zA-Z0-9._-]+-[a-zA-Z0-9_-]{8}\.js\.map$/.test(file)) continue
	const path = join(dir, file)
	assert.ok(lstatSync(path).isFile())
	const data = JSON.parse(readFileSync(path, 'utf8'))
	maps.set(url + '/assets/' + file.slice(0, -4), new SourceMap({ ...data, sourcesContent: [] }))
}
assert.ok(maps.size > 20)
const group = (frame) => {
	const map = maps.get(frame.url)
	if (!map)
		return frame.functionName === '(idle)'
			? 'Idle'
			: frame.functionName === '(garbage collector)'
				? 'GC'
				: 'Browser'
	const entry = map.findEntry(frame.lineNumber, frame.columnNumber)
	const origin = entry.originalSource || ''
	if (origin.includes('/node_modules/')) {
		if (origin.includes('@lucide')) return 'Icons'
		if (origin.includes('virtual-core'))
			return 'Virtualizer:' + Math.floor((entry.originalLine || 0) / 10) * 10
		if (origin.includes('@tanstack')) return 'Queries'
		if (origin.includes('/svelte/')) return 'Svelte'
		return 'Dependencies'
	}
	const file = origin.match(/(?:^|\/)src\/(\w+)\/([\w.-]+\.(?:svelte|ts))$/)
	if (!file) return 'Other'
	const [, zone, name] = file
	return zone === 'board' || zone === 'workspace'
		? name
		: ['shell', 'core', 'editor', 'tasks'].includes(zone)
			? 'app ' + zone
			: 'Other'
}
function folded(profile, t0, start, end) {
	const edges = new Map(),
		frames = new Map()
	for (const node of profile.nodes) {
		for (const id of node.children ?? []) edges.set(id, node.id)
		frames.set(node.id, group(node.callFrame))
	}
	const direct = new Map(),
		first = new Map()
	const add = (counts, tag, ms) => counts.set(tag, (counts.get(tag) || 0) + ms)
	const excluded = new Set([
		'Svelte',
		'Dependencies',
		'Browser',
		'GC',
		'Idle',
		'Other',
		'Icons',
		'Queries',
		'Virtualizer',
	])
	let now = profile.startTime / 1000 - t0,
		total = 0
	for (let i = 0; i < profile.samples.length; i++) {
		const before = now
		now += profile.timeDeltas[i] / 1000
		const ms = Math.min(end, now) - Math.max(before, start)
		if (ms <= 0) continue
		const frame = profile.samples[i]
		total += ms
		add(direct, frames.get(frame), ms)
		let nearest = frame
		while (nearest && (excluded.has(frames.get(nearest)) || frames.get(nearest)?.startsWith('Virtualizer:')))
			nearest = edges.get(nearest)
		add(first, frames.get(nearest) || frames.get(frame), ms)
	}
	const chart = (counts) =>
		Object.fromEntries(
			[...counts.entries()]
				.sort(([, a], [, b]) => b - a)
				.slice(0, 14)
				.map(([k, v]) => [k, Math.round(v)]),
		)
	return {
		span: Math.round(end - start),
		total: Math.round(total),
		self: chart(direct),
		nearest: chart(first),
	}
}
const errors = []
try {
	const ctx = await browser.newContext({
		locale: 'zh-CN',
		hasTouch: true,
		isMobile: true,
		viewport: { width: 390, height: 844 },
	})
	const login = await ctx.request.post(url + '/api/v2/login', {
		data: { username: 'mapper', password: LAB_LOGIN },
	})
	assert.equal(login.status(), 200)
	const { token } = await login.json()
	const projects = await ctx.request.get(url + '/api/v2/projects?per_page=50', {
		headers: { authorization: 'Bearer ' + token },
	})
	const atlas = (await projects.json()).items.find((p) => p.identifier === 'ATLAS')
	const view = atlas.views.find((v) => v.view_kind === 'kanban')
	const p = await ctx.newPage()
	await p.addInitScript(() => {
		const native = globalThis.fetch
		globalThis.fetch = function (input, init) {
			const u = new URL(input instanceof Request ? input.url : input, location.href)
			const method = init?.method ?? (input instanceof Request ? input.method : 'GET')
			if (
				u.origin !== location.origin ||
				(!(method === 'POST' && u.pathname === '/api/v2/user/token/refresh') &&
					!['GET', 'HEAD'].includes(method))
			) {
				globalThis.blocked = true
				return Promise.reject(Error('Unexpected write'))
			}
			return native.call(this, input, init)
		}
		const first = new MutationObserver(() => {
			if (!document.querySelector('[data-board] [data-card] [data-open]')) return
			first.disconnect()
			requestAnimationFrame(() =>
				setTimeout(() => {
					globalThis.readyMs = performance.now()
				}, 0),
			)
		})
		first.observe(document, { subtree: true, childList: true })
		globalThis.frames = []
		new PerformanceObserver((list) => {
			for (const entry of list.getEntries())
				globalThis.frames.push(
					[
						entry.startTime,
						entry.duration,
						entry.renderStart,
						entry.styleAndLayoutStart,
						entry.scripts.reduce((sum, c) => sum + c.forcedStyleAndLayoutDuration, 0),
					].map(Math.round),
				)
		}).observe({ type: 'long-animation-frame' })
	})
	p.on('pageerror', (e) => errors.push(e.name))
	p.on('request', (req) => {
		const u = new URL(req.url())
		if (u.origin !== url && !['data:', 'blob:'].includes(u.protocol)) errors.push('external')
	})
	const cd = await ctx.newCDPSession(p)
	await cd.send('Network.enable')
	await cd.send('Performance.enable')
	await cd.send('Emulation.setCPUThrottlingRate', { rate: 4 })
	await cd.send('Network.emulateNetworkConditions', {
		offline: false,
		latency: 180,
		downloadThroughput: 768000 / 8,
		uploadThroughput: 768000 / 8,
	})
	await cd.send('Profiler.enable')
	await cd.send('Profiler.setSamplingInterval', { interval: 1000 })
	await cd.send('Profiler.start')
	await p.goto(url + '/projects/' + atlas.id + '/' + view.id, { waitUntil: 'domcontentloaded' })
	await p.waitForFunction(() => globalThis.readyMs > 0)
	await p.waitForTimeout(100)
	const { profile } = await cd.send('Profiler.stop')
	const { metrics } = await cd.send('Performance.getMetrics')
	const nav = metrics.find((m) => m.name === 'NavigationStart').value * 1000
	const values = await p.evaluate(() => {
		const entry = performance
			.getEntriesByType('resource')
			.find((v) => new URL(v.name).pathname.endsWith('/buckets/tasks'))
		return {
			blocked: !!globalThis.blocked,
			start: entry.startTime,
			received: entry.responseEnd,
			ready: globalThis.readyMs,
			frames: globalThis.frames,
			cards: document.querySelectorAll('[data-card]').length,
		}
	})
	assert.ok(!values.blocked)
	assert.deepEqual(errors, [])
	console.log(
		JSON.stringify({
			version: browser.version(),
			maps: maps.size,
			...values,
			load: folded(profile, nav, values.start, values.received),
			paint: folded(profile, nav, values.received, values.ready),
		}),
	)
} finally {
	await browser.close()
}
