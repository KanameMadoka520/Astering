/** Cold and warm UI transfer checks against an isolated, prebuilt Rust candidate. */
import assert from 'node:assert/strict'
import { chromium, expect } from '@playwright/test'

const { LAB_ORIGIN: base, LAB_LOGIN, TRIALS = '3', VIEWPORTS = '1366,390' } = process.env
assert.ok(
	LAB_LOGIN && process.env.DATABASE_URL?.endsWith('/candidate') && /^http:\/\/127\.0\.0\.1:\d+$/.test(base),
)
const browser = await chromium.launch()
const errors = []
let state, href
async function review(width) {
	const mobile = width <= 500
	const context = await browser.newContext({
		storageState: state,
		reducedMotion: 'reduce',
		locale: 'zh-CN',
		viewport: { width, height: mobile ? 844 : 720 },
		hasTouch: mobile,
		isMobile: mobile,
	})
	// Routing via page.route disables the normal HTTP cache. Keep these tests
	// read-only without intercepting the browser's image, script or CSS requests.
	await context.addInitScript(() => {
		const native = globalThis.fetch
		globalThis.fetch = function (input, init) {
			const url = new URL(input instanceof Request ? input.url : input, location.href)
			const method = init?.method ?? (input instanceof Request ? input.method : 'GET')
			const auth = ['/api/v2/login', '/api/v2/user/token/refresh'].includes(url.pathname) && method === 'POST'
			if (url.origin !== location.origin || (!auth && !['GET', 'HEAD'].includes(method))) {
				globalThis.blocked = true
				return Promise.reject(new Error('Unexpected non-read operation'))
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
	const page = await context.newPage()
	page.setDefaultTimeout(28000)
	page.on('pageerror', (err) => errors.push(err.name))
	page.on('request', (req) => {
		const url = new URL(req.url())
		if (url.origin !== base && !['blob:', 'data:'].includes(url.protocol)) errors.push('external')
	})
	const cdp = await context.newCDPSession(page)
	await cdp.send('Network.enable')
	if (!state) {
		await page.goto(base + '/projects')
		await page.locator('input[autocomplete=username]').fill('mapper')
		await page.locator('#password').fill(LAB_LOGIN)
		const response = page.waitForResponse((r) => new URL(r.url()).pathname === '/api/v2/projects' && r.ok())
		await page.locator('button[type=submit]').click()
		const project = (await (await response).json()).items.find((p) => p.identifier === 'LINE')
		const view = project.views.find((v) => v.view_kind === 'kanban')
		href = base + '/projects/' + project.id + '/' + view.id
		await page.locator('.mast').waitFor()
	}
	await cdp.send('Network.emulateNetworkConditions', {
		offline: false,
		latency: 180,
		downloadThroughput: 768000 / 8,
		uploadThroughput: 768000 / 8,
	})
	let failures = 0
	cdp.on('Network.loadingFailed', (event) => {
		if (event.errorText === 'net::ERR_NETWORK_CHANGED') failures++
	})
	let discarded = 0
	for (let round = 1; round <= Number(TRIALS); round++) {
		const trials = []
		failures = 0
		await cdp.send('Network.clearBrowserCache')
		for (const phase of ['cold', 'warm']) {
			try {
				await page.goto(href, { waitUntil: 'domcontentloaded' })
				await page.waitForFunction(
					() => window.firstCard > 0 || window.blocked || document.querySelector('[data-module-issue]'),
				)
			} catch (error) {
				if (failures === 0 && !error.message.includes('ERR_NETWORK_CHANGED')) throw error
				if (!failures) failures++
			}
			if (failures) break
			await expect(page.locator('[data-board] [data-station]')).toHaveCount(5)
			const result = await page.evaluate(async () => {
				await document.fonts.ready
				const entries = performance.getEntriesByType('resource')
				const assets = entries.filter((r) => new URL(r.name).pathname.startsWith('/assets/'))
				const script = assets.filter((r) => r.name.endsWith('.js'))
				const css = assets.filter((r) => r.name.endsWith('.css'))
				const cost = (items) => items.reduce((sum, r) => sum + r.transferSize, 0)
				const preload = (r) => r.transferSize > 0
				const span = (items) => items.map((r) => [Math.round(r.startTime), Math.round(r.responseEnd)])
				const tasks = entries.filter((r) => new URL(r.name).pathname.endsWith('/buckets/tasks'))
				const projects = entries.filter((r) => new URL(r.name).pathname === '/api/v2/projects')
				const entry = script.filter((r) => /\/(?:Board|Project)-.+\.js$/.test(r.name))
				return {
					card: Math.round(globalThis.firstCard),
					paint: Math.round(performance.getEntriesByName('first-contentful-paint')[0]?.startTime ?? -1),
					js: script.filter(preload).length,
					css: css.filter(preload).length,
					assets: assets.filter(preload).length,
					jsBytes: cost(script),
					assetBytes: cost(assets),
					projectList: span(projects),
					boardEntry: span(entry),
					boardData: span(tasks),
					lastScript: Math.max(...script.map((r) => Math.round(r.responseEnd))),
					protocol: [...new Set(script.filter(preload).map((r) => r.nextHopProtocol))].join(','),
					blocked: Boolean(globalThis.blocked),
				}
			})
			assert.ok(result.card > 0 && !result.blocked)
			assert.equal(result.boardData.length, 1)
			if (phase === 'cold') assert.ok(result.js >= 1)
			if (phase === 'warm') assert.equal(result.js, 0)
			trials.push({ width, round, phase, ...result })
		}
		if (trials.length !== 2) {
			console.log(JSON.stringify({ width, round, interruptions: failures }))
			discarded++
			assert.ok(discarded <= 3, 'Network changed in four measurements. Rerun when the lab is stable.')
			await page.waitForTimeout(1250)
			round--
		} else {
			for (const entry of trials) console.log(JSON.stringify(entry))
		}
	}
	state = await context.storageState()
	await context.close()
}
try {
	for (const width of VIEWPORTS.split(',').map(Number)) await review(width)
	assert.deepEqual(errors, [])
} finally {
	await browser.close()
}
