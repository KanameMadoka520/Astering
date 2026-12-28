import assert from 'node:assert/strict'
import { readFileSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
const { chromium, expect } = createRequire(process.cwd() + '/package.json')('@playwright/test')

const { base, password, task, uid, folder, mode, probe } = JSON.parse(readFileSync(0, 'utf8'))
assert.ok(
	/^http:\/\/127\.0\.0\.1:\d+$/.test(base) &&
		Number.isSafeInteger(uid) &&
		Number.isSafeInteger(task) &&
		password,
)
const browser = await chromium.launch({ args: ['--disable-background-networking'] })
const verdict = (check, label) => {
	if (!check && probe) console.log('OBSERVED', label)
	else assert.ok(check, label)
}

async function setup(width, layout, english = false) {
	const height = width === 320 ? 640 : 844
	const context = await browser.newContext({
		locale: english ? 'en-US' : 'zh-CN',
		timezoneId: 'Asia/Shanghai',
		viewport: { width, height },
		hasTouch: true,
		isMobile: true,
		deviceScaleFactor: 2,
		serviceWorkers: 'block',
	})
	const errors = []
	const fault = { intercept: null }
	await context.route('**/*', async (r) => {
		const url = new URL(r.request().url())
		if (url.origin !== base) {
			errors.push('external')
			return r.abort()
		}
		if (fault.intercept && (await fault.intercept(url, r))) return
		return r.continue()
	})
	await context.routeWebSocket('**/*', (ws) => {
		if (new URL(ws.url()).host === new URL(base).host) ws.connectToServer()
		else ws.close()
	})
	const res = await context.request.post(base + '/api/v2/login', { data: { username: 'mapper', password } })
	assert.equal(res.status(), 200)
	const p = await context.newPage()
	const cdp = await context.newCDPSession(p)
	await cdp.send('Network.enable')
	const rows = [],
		tracked = new Map()
	cdp.on('Network.requestWillBeSent', ({ requestId, request }) => {
		const u = new URL(request.url)
		if (u.pathname === '/api/v2/drive/files' || /^\/api\/v2\/drive\/files\/\d+\/preview$/.test(u.pathname)) {
			const row = {
				type: u.pathname.endsWith('/preview') ? u.searchParams.get('size') || 'sm' : 'list',
				status: 0,
				encoded: 0,
			}
			rows.push(row)
			tracked.set(requestId, row)
		}
	})
	cdp.on('Network.responseReceived', ({ requestId, response }) => {
		const row = tracked.get(requestId)
		if (row) row.status = response.status
	})
	cdp.on('Network.loadingFinished', ({ requestId, encodedDataLength }) => {
		const row = tracked.get(requestId)
		if (row) row.encoded = encodedDataLength
	})
	cdp.on('Network.loadingFailed', ({ requestId, errorText }) => {
		if (errorText === 'net::ERR_NETWORK_CHANGED') errors.push('network changed')
		if (tracked.has(requestId)) tracked.get(requestId).failure = errorText
	})
	p.on('pageerror', (e) => errors.push('page ' + e.name))
	p.setDefaultTimeout(15500)
	await p.addInitScript(
		({ layout, english, uid }) => {
			localStorage.setItem('astering.ui.drive-layout', layout)
			for (const suffix of ['zh-CN', 'auto', 'en'])
				localStorage.setItem('astering.ui.person.' + uid + '.lang.' + suffix, english ? 'en' : 'zh-CN')
			if (english)
				for (const suffix of ['light', 'auto', 'dark', 'stars'])
					localStorage.setItem('astering.ui.person.' + uid + '.theme.' + suffix, 'stars')
			const live = new Map()
			const create = URL.createObjectURL.bind(URL),
				revoke = URL.revokeObjectURL.bind(URL)
			URL.createObjectURL = (value) => {
				const url = create(value)
				if (value instanceof Blob && value.type.startsWith('image/')) live.set(url, value.size)
				return url
			}
			URL.revokeObjectURL = (url) => {
				live.delete(url)
				return revoke(url)
			}
			window.liveImages = () => ({ count: live.size, bytes: [...live.values()].reduce((a, b) => a + b, 0) })
			performance.setResourceTimingBufferSize(8000)
		},
		{ layout, english, uid },
	)
	const root = p.locator('.browser.drive-ui')
	const cards = root.locator('button.record')
	const shot = async (label) => {
		await p.evaluate(() => document.fonts.ready)
		const overflow = await root.evaluate(
			(node) =>
				[
					document.documentElement,
					node,
					...node.querySelectorAll(
						'header,.views,.tools,footer,dialog,.inner,.bulk,.results,.summary,.record',
					),
				].filter((n) => n.scrollWidth > n.clientWidth + 1).length,
		)
		await p.screenshot({ path: folder + '/' + width + '-' + label + '.png', animations: 'disabled' })
		assert.equal(overflow, 0, 'horizontal overflow ' + label)
	}
	return { context, p, cdp, errors, fault, rows, root, cards, shot, width }
}

const median = (items, q = 0.5) => [...items].sort((a, b) => a - b)[Math.ceil(items.length * q) - 1]
async function snapshot({ p, cdp }, label) {
	await cdp.send('HeapProfiler.collectGarbage')
	const heap = await cdp.send('Runtime.getHeapUsage')
	const dom = await cdp.send('Memory.getDOMCounters')
	const ui = await p.evaluate(() => ({
		...window.liveImages(),
		elements: document.querySelectorAll('.browser.drive-ui *').length,
		requests: performance.getEntriesByType('resource').filter((r) => r.name.includes('/drive/files')).length,
	}))
	const sample = { label, heap: heap.usedSize, nodes: dom.nodes, listeners: dom.jsEventListeners, ...ui }
	console.log('MEMORY', JSON.stringify(sample))
	return sample
}

async function measure(width, layout, n, weak) {
	const c = await setup(width, layout)
	const { p, cdp, root, cards, rows, errors } = c
	const notes = [],
		memory = []
	const files = new Set()
	const label = width + '-' + layout + (weak ? '-slow' : '')
	console.log('RUN', label, n)
	try {
		await p.addInitScript(() => {
			window.steps = []
			const start = (page, origin = performance.now()) => {
				const result = { page }
				window.steps.push(result)
				function tick() {
					const elapsed = performance.now() - origin
					const current = Number(new URL(location.href).searchParams.get('page') || 1)
					const view = document.querySelector('.drive-ui .results')
					if (current === page && view) {
						if (view.getAttribute('aria-busy') === 'true' && result.busy === undefined) result.busy = elapsed
						const first = view.querySelector('button.record:not(:disabled)')
						if (first && view.getAttribute('aria-busy') === 'false') {
							if (result.ready === undefined) {
								result.ready = elapsed
								result.focus = document.activeElement.closest('.pagination') !== null
								const bottom = view.getBoundingClientRect().bottom
								result.visible = [...view.querySelectorAll('.record')]
									.filter((e) => e.querySelector('[data-kind="IMG"]')?.getBoundingClientRect().top < bottom)
									.map((e) => Number(e.dataset.file))
							}
							const available = result.visible.filter((id) => {
								const img = view.querySelector('[data-file="' + id + '"] img')
								return img && img.complete && img.naturalWidth > 0
							}).length
							if (available && result.image === undefined) result.image = elapsed
							if (available === result.visible.length) {
								result.widths = result.visible.map(
									(id) => view.querySelector('[data-file="' + id + '"] img').naturalWidth,
								)
								result.done = elapsed
								return
							}
						}
					}
					if (elapsed < 12000) requestAnimationFrame(tick)
					else result.timeout = true
				}
				requestAnimationFrame(tick)
			}
			addEventListener(
				'click',
				(event) => {
					if (event.target.closest('footer .pagination button:last-of-type')) {
						start(Number(new URL(location.href).searchParams.get('page') || 1) + 1)
					}
				},
				true,
			)
			start(1, 0)
		})
		await p.goto(base + '/drive', { waitUntil: 'domcontentloaded' })
		const ready = async (page) => {
			await p.waitForFunction(
				(page) => window.steps.some((s) => s.page === page && (s.done || s.timeout)),
				page,
			)
			const sample = await p.evaluate(() => window.steps.at(-1))
			if (sample.timeout) {
				console.log('TIMEOUT', JSON.stringify({ errors, rows: rows.slice(-10) }))
				await c.shot('timeout')
			}
			assert.ok(sample.done && !sample.timeout, JSON.stringify(sample))
			const ids = await cards.evaluateAll((items) => items.map((button) => Number(button.dataset.file)))
			assert.equal(ids.length, page === 101 ? 1 : 60)
			for (const id of ids) {
				assert.ok(Number.isInteger(id) && id > 0 && id <= 6001 && !files.has(id))
				files.add(id)
			}
			assert.ok(sample.visible.length)
			assert.ok(sample.visible.every((id) => ids.includes(id)))
			notes.push(sample)
		}
		await ready(1)
		await expect(cards.first()).toHaveAttribute('data-file', '6000')
		await expect(cards).toHaveCount(60)
		if (weak)
			await cdp.send('Network.emulateNetworkConditions', {
				offline: false,
				latency: 180,
				downloadThroughput: 96000,
				uploadThroughput: 48000,
			})
		const link = root.getByLabel('下一页', { exact: true })
		for (let page = 1; page <= n; page++) {
			if (page > 1) {
				await link.tap()
				await ready(page)
			}
			if ([1, 10, 50, 100, n].includes(page)) {
				memory.push(await snapshot(c, page))
			}
		}
		if (n === 101) {
			assert.equal(files.size, 6001)
			await expect(cards).toHaveCount(1)
			await expect(cards.first()).toHaveAttribute('data-file', '1')
		}
		assert.deepEqual(errors, [])
		const summary = {
			label,
			pages: n,
			distinct: files.size,
			network: await p.evaluate(() => ({
				effectiveType: navigator.connection?.effectiveType,
				downlink: navigator.connection?.downlink,
			})),
			widths: [...new Set(notes.slice(1).flatMap((sample) => sample.widths))],
		}
		const resources = await p.evaluate(() =>
			performance
				.getEntriesByType('resource')
				.filter((r) => new URL(r.name).pathname.startsWith('/api/v2/drive/files'))
				.map((r) => ({
					type: new URL(r.name).pathname.endsWith('/preview') ? 'preview' : 'list',
					body: r.encodedBodySize,
					decoded: r.decodedBodySize,
				})),
		)
		for (const kind of ['list', 'preview']) {
			const data = resources.filter((r) => r.type === kind)
			summary[kind + 'Transfer'] = {
				samples: data.length,
				body: data.reduce((a, r) => a + r.body, 0),
				empty: data.filter((r) => r.body === 0).length,
			}
		}
		for (const kind of ['list', 'lg', 'md', 'sm']) {
			const part = rows.filter((r) => r.type === kind)
			if (part.length)
				summary[kind] = {
					count: part.length,
					encoded: part.reduce((a, r) => a + r.encoded, 0),
					incompleteCDP: part.filter((r) => r.failure === 'net::ERR_ABORTED').length,
					failed: part.filter((r) => (r.failure && r.failure !== 'net::ERR_ABORTED') || r.status !== 200)
						.length,
				}
		}
		const report = (key) => {
			const values = notes
				.slice(1)
				.map((s) => s[key])
				.filter(Number.isFinite)
			return { n: values.length, p50: Math.round(median(values)), p95: Math.round(median(values, 0.95)) }
		}
		for (const key of ['ready', 'image', 'done', 'busy']) summary[key] = report(key)
		console.log('SUMMARY', JSON.stringify(summary))
		if (summary.list.failed)
			console.log(
				'FAILED REQUESTS',
				JSON.stringify(rows.filter((r) => r.failure || r.status !== 200).slice(0, 12)),
			)
		assert.equal(summary.list.count, n)
		// Chromium can emit ERR_ABORTED after the app rendered a decoded page.
		// Count body sizes from Resource Timing independently and require every
		// request to return 200 and a non-empty body, plus the visible rows.
		for (const kind of ['list', 'lg', 'md', 'sm']) if (summary[kind]) assert.equal(summary[kind].failed, 0)
		if (layout === 'list')
			verdict(
				summary.sm?.count === rows.length - n && summary.widths.every((px) => px === 100),
				'list preview not sized for the cell',
			)
		if (weak && layout === 'grid' && summary.network.downlink > 0 && summary.network.downlink <= 1)
			verdict(
				summary.widths.every((px) => px <= 200),
				'large thumbnail despite limited bandwidth',
			)
		assert.equal(summary.listTransfer.samples, n)
		assert.equal(summary.previewTransfer.samples, rows.length - n)
		assert.ok(resources.every((r) => r.body > 0 && r.decoded > 0))
		await root.locator('.disk-control').tap()
		await root.waitFor({ state: 'detached' })
		await p.waitForTimeout(500)
		memory.push(await snapshot(c, 'left'))
		assert.equal(memory.at(-1).count, 0)
		writeFileSync(
			folder + '/' + label + '.json',
			JSON.stringify({ summary, notes, memory, rows, resources }, null, 2),
		)
	} finally {
		await c.context.close()
	}
}

try {
	if (mode === 'profile' || mode === 'all') {
		await measure(390, 'list', 101, false)
		await measure(320, 'list', 9, true)
		await measure(390, 'grid', 9, true)
	}
	if (mode === 'journey' || mode === 'all') {
		const { journey } = await import('./dense-journey.mjs')
		for (const width of [320, 390])
			await journey(await setup(width, 'grid', width === 390), { expect, verdict, task, base, password })
	}
} finally {
	await browser.close()
}
