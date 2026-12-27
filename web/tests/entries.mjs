/** Compare cold entry on the same isolated catalog, from the first navigation
 * through meaningful, data-backed content. Only timings and counts leave memory. */
import assert from 'node:assert/strict'
import { browser, url, LAB_LOGIN, ENGINE } from './lab.mjs'
assert.equal(ENGINE, 'chromium')
const errors = []
const samples = Number(process.env.CATALOG_LOOPS ?? 1)
assert.ok(Number.isInteger(samples) && samples >= 1 && samples <= 30)
let state, boardURL
function measure({ selector, staticScene }) {
	if (staticScene) {
		// Respect the user's saved per-account setting. Reduced motion below
		// also disables live 3D in automatic mode.
		const root = window.matchMedia('(prefers-reduced-motion: reduce)')
		if (!root.matches) throw Error('Missing media emulation')
	}
	const native = globalThis.fetch
	globalThis.fetch = function (input, init) {
		const endpoint = new URL(input instanceof Request ? input.url : input, location.href)
		const verb = init?.method ?? (input instanceof Request ? input.method : 'GET')
		if (
			endpoint.origin !== location.origin ||
			(!(verb === 'POST' && endpoint.pathname === '/api/v2/user/token/refresh') &&
				!['GET', 'HEAD'].includes(verb))
		) {
			globalThis.blocked = true
			return Promise.reject(Error('Unexpected write'))
		}
		return native.call(this, input, init)
	}
	let observing
	const test = () => {
		if (!document.querySelector(selector)) return
		observing.disconnect()
		requestAnimationFrame(() =>
			setTimeout(() => {
				globalThis.readyMs = Math.round(performance.now())
			}, 0),
		)
	}
	observing = new MutationObserver(test)
	observing.observe(document, { subtree: true, childList: true })
}
async function run(width, kind) {
	const mobile = width <= 500
	const context = await browser.newContext({
		storageState: state,
		isMobile: mobile,
		hasTouch: mobile,
		reducedMotion: 'reduce',
		locale: 'zh-CN',
		viewport: { width, height: mobile ? 844 : 720 },
	})
	const p = await context.newPage()
	const selector =
		kind === 'home'
			? '.desk .indexes .next'
			: kind === 'projects'
				? 'main article a.record'
				: '[data-board] [data-card] [data-open]'
	await p.addInitScript(measure, { selector, staticScene: true })
	p.setDefaultTimeout(20000)
	const requests = { board: 0, home: 0, projects: 0, views: 0 }
	p.on('pageerror', (e) => errors.push(e.name))
	p.on('request', (req) => {
		const u = new URL(req.url())
		if (u.origin !== url && !['data:', 'blob:'].includes(u.protocol)) errors.push('external')
		const [name] = u.pathname.split('/').pop().split('-')
		if (u.pathname.startsWith('/assets/') && u.pathname.endsWith('.js')) {
			const key = { Dashboard: 'home', Board: 'board', Library: 'projects', Views: 'views' }[name]
			if (key) requests[key]++
		}
	})
	const cd = await context.newCDPSession(p)
	const cpu = mobile ? 4 : 1
	await cd.send('Emulation.setCPUThrottlingRate', { rate: cpu })
	await cd.send('Network.enable')
	cd.on('Network.loadingFailed', (e) => {
		if (e.errorText === 'net::ERR_NETWORK_CHANGED') errors.push('network changed')
	})
	await cd.send('Network.emulateNetworkConditions', {
		offline: false,
		latency: 180,
		downloadThroughput: 768000 / 8,
		uploadThroughput: 768000 / 8,
	})
	const path = kind === 'home' ? url + '/' : kind === 'projects' ? url + '/projects' : boardURL
	await p.goto(path, { waitUntil: 'domcontentloaded' })
	await p.waitForFunction(() => globalThis.readyMs > 0)
	const cold = await p.evaluate(() => globalThis.readyMs)
	const assets = { ...requests }
	if (kind === 'board') assert.ok(!assets.home && !assets.projects && !assets.views)
	if (kind === 'projects') assert.ok(!assets.home && !assets.board)
	if (kind === 'home') assert.ok(!assets.board && !assets.views)
	assert.ok(!(await p.evaluate(() => globalThis.blocked)))
	await p.reload({ waitUntil: 'domcontentloaded' })
	await p.waitForFunction(() => globalThis.readyMs > 0)
	const warm = await p.evaluate(() => globalThis.readyMs)
	const switches = []
	let switchMs
	if (kind === 'home') {
		const go = p.locator('.desk a[href="/projects"]').last()
		await p.evaluate(() => {
			const observed = new PerformanceObserver((batch) => {
				for (const event of batch.getEntries()) {
					if (event.identifier === globalThis.clickMark && !globalThis.painted)
						globalThis.painted = event.presentationTime || event.renderTime
				}
			})
			observed.observe({ type: 'element' })
		})
		for (let test = 1; test <= samples; test++) {
			await go.evaluate((link, index) => {
				globalThis.arrived = 0
				globalThis.painted = 0
				globalThis.clickMark = 'catalog-entry-' + index
				link.addEventListener(
					'pointerup',
					(e) => {
						if (!e.isTrusted) return
						globalThis.clicked = e.timeStamp
						const obs = new MutationObserver(() => {
							const first = document.querySelector('main article a.record strong')
							if (!first || document.querySelector('.desk') || !first.textContent?.trim()) return
							obs.disconnect()
							first.setAttribute('elementtiming', globalThis.clickMark)
							requestAnimationFrame(() =>
								setTimeout(() => {
									globalThis.arrived = performance.now()
								}, 0),
							)
						})
						obs.observe(document, { subtree: true, childList: true })
					},
					{ once: true },
				)
			}, test)
			await (mobile ? go.tap() : go.click())
			await p.waitForFunction(() => globalThis.painted > 0 && globalThis.arrived > 0)
			const mark = await p.evaluate(() => ({
				frame: Math.round(globalThis.arrived - globalThis.clicked),
				paint: Math.round(globalThis.painted - globalThis.clicked),
				records: document.querySelectorAll('main article a.record').length,
			}))
			assert.ok(mark.paint > 0 && mark.records > 36)
			switches.push(mark)
			switchMs ??= mark.frame
			await p.goBack()
			await p.locator('.desk .indexes .next').first().waitFor()
		}
	}
	state = await context.storageState()
	assert.ok(!(await p.evaluate(() => globalThis.blocked)))
	await context.close()
	console.log(
		JSON.stringify({ kind, width, cpu, version: browser.version(), cold, warm, switchMs, switches, assets }),
	)
}
try {
	const seed = await browser.newContext()
	const res = await seed.request.post(url + '/api/v2/login', {
		data: { username: 'mapper', password: LAB_LOGIN },
	})
	assert.equal(res.status(), 200)
	const { token } = await res.json()
	const projects = await seed.request.get(url + '/api/v2/projects?per_page=50', {
		headers: { authorization: 'Bearer ' + token },
	})
	const project = (await projects.json()).items.find((p) => p.identifier === 'ATLAS')
	const view = project.views.find((v) => v.view_kind === 'kanban')
	boardURL = url + '/projects/' + project.id + '/' + view.id
	state = await seed.storageState()
	await seed.close()
	for (const width of (process.env.WIDTHS ?? '390,1366').split(',').map(Number))
		for (const kind of samples > 1 ? ['home'] : ['home', 'projects', 'board']) await run(width, kind)
	assert.deepEqual(errors, [])
} finally {
	await browser.close()
}
