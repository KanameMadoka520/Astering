import { writeFile } from 'node:fs/promises'
/** Two real applications, fresh user sessions and the normal sidebar. No provider traffic. */
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { chromium, firefox, webkit, expect as baseExpect } from '@playwright/test'
import { viewOrigin } from './view-origin.mjs'
import { workerVersion } from './worker-version.mjs'

const {
	LAB_ORIGIN: origin,
	LAB_DATABASE: db,
	APP_EVIDENCE: folder,
	APP_VERSION: variant,
	SYNTHETIC_LAB_LOGIN: password,
	ENGINE: engine,
} = process.env
assert.ok(!process.env.DATABASE_URL && password && folder)
assert.match(db, /^rehearsal_[0-9a-f]{12}_b$/)
assert.match(origin, /^http:\/\/127\.0\.0\.1:\d+$/)
assert.ok(['legacy', 'candidate'].includes(variant))
const legacy = variant === 'legacy'
const expect = baseExpect.configure({ timeout: 24000 })
delete process.env.SYNTHETIC_LAB_LOGIN
const proxy = process.env.APP_FLOW === 'active-navigation' ? await viewOrigin(origin) : undefined
const base = proxy?.origin ?? origin
const browser = await { chromium, firefox, webkit }[engine].launch({
	executablePath: process.env.BROWSER_PATH,
})
const routes = [
	[
		'/calendar',
		'/api/v2/tasks/calendar',
		legacy
			? '.calendar-time-column:visible, .calendar-empty:visible'
			: 'main .calendar-content .tracks, main .calendar-content .overview, main .calendar-content .agenda-list',
	],
	[
		'/drive',
		'/api/v2/drive/files',
		legacy ? '.drive-browser .empty-state' : 'main .drive-ui.browser :is(.stage,.first) h2,main [data-file]',
	],
	[
		'/projects/history',
		'/api/v2/projects/timeline',
		legacy ? '.project-timeline .timeline-stats' : 'main .panel .stats',
	],
]
let configured = false
async function start(width, locale = 'en') {
	const mobile = width < 760
	const context = await browser.newContext({
		locale,
		viewport: { width, height: 900 },
		hasTouch: mobile,
		isMobile: mobile && engine !== 'firefox',
		serviceWorkers: proxy ? 'allow' : 'block',
	})
	const page = await context.newPage()
	page.setDefaultTimeout(15500)
	const errors = [],
		external = [],
		writes = []
	let documents = 0
	const login = await context.request.post(base + '/api/v2/login', {
		data: { username: 'navigator', password },
	})
	assert.equal(login.status(), 200)
	const { token } = await login.json()
	assert.ok(token)
	if (process.env.APP_FLOW === 'start-reload') {
		const result = await context.request.patch(base + '/api/v2/user/settings/general', {
			data: { language: locale },
			headers: { 'Content-Type': 'application/merge-patch+json', Authorization: 'Bearer ' + token },
		})
		assert.ok([200, 204, 304].includes(result.status()), String(result.status()))
	}
	if (!configured) {
		const model = await context.request.post(base + '/api/v2/ai/settings', {
			headers: { Authorization: 'Bearer ' + token },
			data: {
				assistant: 'fixture',
				connections: [
					{
						id: 'fixture',
						name: 'Local fixture',
						kind: 'chat',
						protocol: 'openai-chat',
						base_url: 'https://127.0.0.1:1/v1',
						model: 'fixture',
						input_types: ['text', 'image'],
					},
				],
			},
		})
		assert.equal(model.status(), 200)
		configured = true
	}
	if (legacy)
		await context.addInitScript(
			({ token, base }) => {
				if (location.origin === base) {
					localStorage.setItem('API_URL', base)
					localStorage.setItem('token', token)
				}
			},
			{ token, base },
		)
	page.on('pageerror', (err) => {
		errors.push(err.name)
		console.log(
			'page error',
			err.name,
			err.stack
				?.split('\n')
				.slice(1, 3)
				.map((line) => line.match(/assets\/[\w.-]+/)?.[0]),
		)
	})
	page.on('response', (res) => {
		const path = new URL(res.url()).pathname
		if (res.status() >= 400 && path.startsWith('/assets/'))
			console.log('asset', res.status(), path.slice(0, 87))
	})
	page.on('requestfailed', (req) => {
		if (req.resourceType() === 'script' || req.resourceType() === 'stylesheet')
			console.log('unavailable module', new URL(req.url()).pathname.slice(0, 87), req.failure()?.errorText)
	})
	page.on('request', (req) => {
		const u = new URL(req.url())
		if (req.resourceType() === 'document') documents++
		if (['http:', 'https:'].includes(u.protocol) && u.origin !== base) external.push(req.resourceType())
		if (
			!['GET', 'HEAD', 'OPTIONS'].includes(req.method()) &&
			/^\/api\/v2\/(tasks|projects|drive|notes|ai\/conversations)(\/|$)/.test(u.pathname)
		)
			writes.push(req.method())
	})
	const click = async (target) => (mobile ? target.tap() : target.click())
	async function visit(path) {
		if (mobile) {
			if (legacy && new URL(page.url()).pathname === '/ai') {
				await click(page.locator('[data-mobile-history-toggle]'))
				await click(page.locator('[data-mobile-site-menu]'))
			} else
				await click(
					page.locator(legacy ? '.menu-show-button:visible' : '[data-open-navigation]:visible').first(),
				)
		}
		const link = page
			.locator((legacy ? '#app-sidebar .top-menu ' : '') + 'a[href="' + path + '"]:visible')
			.first()
		await click(link)
	}
	const composer = page
		.locator(
			legacy
				? '#main-content .tcy-assistant:not(.is-embedded) .composer textarea'
				: 'main .ar-composer textarea',
		)
		.first()
	const draft = 'Unsent · 轨道测绘 ' + width
	async function ready(saved = false) {
		let path = '/ai'
		if (saved) {
			const response = await context.request.post(base + '/api/v2/ai/conversations', {
				headers: { Authorization: 'Bearer ' + token },
				data: { title: 'Private text recovery' },
			})
			assert.ok(response.ok(), String(response.status()))
			const { id } = await response.json()
			assert.ok(id)
			path += '?chat=' + id
		}
		await page.goto(base + path, { waitUntil: 'domcontentloaded' })
		await expect(composer).toBeVisible()
		await composer.fill(draft)
		await expect(composer).toHaveValue(draft)
	}
	const verify = async (count = 1) => {
		await expect(composer).toHaveValue(draft)
		assert.equal(documents, count)
		assert.deepEqual(errors, [])
		assert.deepEqual(external, [])
		assert.deepEqual(writes, [])
	}
	return {
		context,
		page,
		click,
		visit,
		composer,
		ready,
		verify,
		stats: () => ({ documents, errors, external, writes }),
	}
}
async function loading(width, asset, slow = false) {
	const zh = width < 768
	const { context, page, click, stats } = await start(width, zh ? 'zh-CN' : 'en')
	const entry = asset !== 'Drive.js'
	let release
	const gate = new Promise((resolve) => (release = resolve))
	let attempts = 0,
		apiReads = 0,
		checks = 0
	const url = base + '/drive?mode=files#library'
	const [part, ext] = asset.split('.')
	const pattern = '**/assets/' + part + '-*.' + ext + '*'
	await page.route(pattern, async (route) => {
		attempts++
		await gate
		if (slow) return route.continue()
		return route.fulfill({
			status: 503,
			headers: { 'Cache-Control': 'no-store' },
			contentType: 'text/plain',
			body: 'synthetic outage',
		})
	})
	page.on('request', (req) => {
		if (new URL(req.url()).pathname.startsWith('/api/')) apiReads++
	})
	try {
		await page.goto(url, { waitUntil: 'commit' })
		await expect.poll(() => attempts, { timeout: 10000 }).toBeGreaterThan(0)
		const guide = page
			.locator(
				legacy
					? entry
						? '#astering-start'
						: '.vikunja-loading'
					: entry
						? '#opening-guide'
						: 'main [role=status]',
			)
			.first()
		if (asset !== 'index.css') await expect(guide).toBeVisible({ timeout: 5000 })
		if (slow) {
			// Give the entry script time to arrive ahead of the stylesheet.
			await page.waitForTimeout(700)
			assert.equal(apiReads, 0)
			await expect(page.locator('#app > *')).toHaveCount(0)
		}
		release()
		if (!slow) {
			const container = legacy || entry ? guide : page.locator('[data-module-issue]')
			const retry = legacy
				? container.getByRole('button', { name: zh ? '重新加载页面' : 'Reload page', exact: true })
				: container.getByRole('button')
			await expect(retry).toBeInViewport({ timeout: 14000 })
			if (!legacy && entry) {
				await expect(guide.locator('[data-error]')).toBeVisible()
				assert.equal(apiReads, 0)
				assert.ok(await guide.evaluate((el) => el.clientWidth >= 300 && el.scrollWidth === el.clientWidth))
			}
			assert.equal(stats().documents, 1)
			await page.screenshot({ path: join(folder, 'interrupted-' + asset + '-' + width + '.png') })
			await page.unroute(pattern)
			if (!legacy && !entry) {
				// Reproduce a device that lacks an internet default route but
				// can still reach its site. Keep the first probe unavailable.
				await page.evaluate(() => {
					Object.defineProperty(navigator, 'onLine', { value: false, configurable: true })
					window.dispatchEvent(new Event('offline'))
				})
				await page.route(base + '/', async (route) => {
					const request = route.request()
					assert.equal(request.method(), 'HEAD')
					const headers = await request.allHeaders()
					assert.ok(!headers.referer && !headers.authorization && !headers.cookie)
					return ++checks === 1 ? route.fulfill({ status: 503 }) : route.continue()
				})
				await click(retry)
				await expect(container).toContainText(/暂时连不上服务器|Server unreachable/)
				assert.equal(checks, 1)
				assert.equal(stats().documents, 1)
			}
			await click(retry)
		}
		await expect(
			page.locator(legacy ? '.drive-browser .empty-state' : 'main .drive-ui.browser :is(.stage,.first) h2').first(),
		).toBeVisible({ timeout: 16000 })
		await expect(
			page.locator('#astering-start,.vikunja-loading,#opening-guide,[data-module-issue]'),
		).toHaveCount(0)
		if (!legacy) await expect(page).toHaveURL(url)
		assert.equal(checks, !legacy && !entry ? 2 : 0)
		assert.deepEqual(stats(), { documents: slow ? 1 : 2, errors: [], external: [], writes: [] })
		console.log(
			'PASS',
			variant,
			engine,
			width,
			asset,
			slow ? 'delayed success' : 'controlled reload',
			attempts,
		)
	} catch (error) {
		release()
		console.error('start interrupted', asset, width, attempts, stats())
		await page
			.screenshot({ path: join(folder, 'failed-' + asset + '-' + width + '.png'), timeout: 4000 })
			.catch(() => {})
		throw error
	} finally {
		release()
		await context.close()
	}
}
async function replay(width) {
	const { context, page, visit, ready, verify } = await start(width)
	let stage = 'initial'
	const samples = []
	try {
		await ready()
		const observed = new Map()
		const counts = (path) => observed.get(path) ?? 0
		page.on('request', (req) => {
			const path = new URL(req.url()).pathname
			if (req.method() === 'GET') observed.set(path, counts(path) + 1)
		})
		const session = await context.newCDPSession(page)
		await session.send('Network.enable')
		await session.send('Network.emulateNetworkConditions', {
			offline: false,
			latency: 180,
			downloadThroughput: 96 * 1024,
			uploadThroughput: 48 * 1024,
			connectionType: 'cellular3g',
		})
		if (width < 760) await session.send('Emulation.setCPUThrottlingRate', { rate: 4 })
		for (const pass of ['cold', 'warm']) {
			for (const [path, key, selector] of routes) {
				const before = counts(key)
				stage = pass + ' ' + path
				// Timestamp the actual link click and the first frame after real
				// content appears. This excludes opening the phone navigation,
				// Playwright polling delays, and the time to capture a screenshot.
				await page.evaluate(
					({ path, selector }) => {
						window.routeMetric = new Promise((resolve) => {
							const click = (event) => {
								if (event.target.closest('a')?.pathname !== path) return
								document.removeEventListener('click', click, true)
								const start = performance.now()
								const observer = new MutationObserver(() => {
									if (location.pathname !== path || !document.querySelector(selector)) return
									observer.disconnect()
									clearTimeout(timeout)
									requestAnimationFrame(() => {
										const element = document.querySelector(selector)
										const active = element?.getClientRects().length
										requestAnimationFrame(() => resolve(active ? performance.now() - start : -1))
									})
								})
								observer.observe(document.body, { childList: true, subtree: true })
								const timeout = setTimeout(() => {
									observer.disconnect()
									resolve(-2)
								}, 24000)
							}
							document.addEventListener('click', click, true)
						})
					},
					{ path, selector: selector.replaceAll(':visible', '') },
				)
				const at = performance.now()
				await visit(path)
				await expect(page).toHaveURL((url) => url.pathname === path)
				await expect(page.locator(selector).first()).toBeVisible()
				const elapsed = Math.round(performance.now() - at)
				const reads = counts(key) - before
				const afterClick = Math.round(await page.evaluate(() => window.routeMetric))
				samples.push([pass, path, elapsed, reads, afterClick])
				assert.ok(afterClick >= 0)
				if (pass === 'cold') assert.ok(reads > 0)
			}
		}
		await page.screenshot({ path: join(folder, 'history-' + width + '.png') })
		stage = 'chat return'
		await visit('/ai')
		await verify()
		console.log(variant, width, 'navigation', JSON.stringify(samples), 'user', counts('/api/v2/user'))
		assert.equal(counts('/api/v2/user'), 0)
		for (const [pass, , , reads] of samples) if (pass === 'warm') assert.equal(reads, 0)
		console.log('PASS', variant, width, 'one document, retained draft, cached re-entry')
	} catch (e) {
		console.log(
			'FAIL',
			variant,
			width,
			stage,
			new URL(page.url()).pathname,
			JSON.stringify(samples),
			e.name,
			e.stack
				?.split('\n')
				.filter((l) => l.includes('weak-navigation.mjs'))
				.slice(-3),
		)
		await page.screenshot({ path: join(folder, 'failed-' + width + '.png') })
		process.exitCode = 1
	} finally {
		await context.close()
	}
}
async function reloadDraft(width) {
	const { context, page, click, visit, composer, ready, verify } = await start(width)
	const notice = page.locator(legacy ? '.chunk-load-recovery' : '[data-navigation-state="failed"]')
	const key = 'astering.arona.reload.v1'
	const storage = () => page.evaluate((name) => sessionStorage.getItem(name), key)
	const pattern = '**/assets/Drive-*.js*'
	let failures = 0
	try {
		await ready(width === 1440)
		await page.route(pattern, (route) => {
			failures++
			return route.fulfill({ status: 503, contentType: 'text/plain', body: 'synthetic outage' })
		})
		await visit('/drive')
		await expect(notice).toBeVisible()
		await verify()
		const retry = notice.getByRole('button', { name: 'Retry navigation', exact: true })
		await click(retry)
		const reload = legacy
			? notice.getByRole('button', { name: 'Refresh page…', exact: true })
			: notice.locator('[data-carry-chat]')
		await expect(reload).toBeVisible({ timeout: 10000 })
		assert.ok(failures > 0)
		await page.unroute(pattern)
		await click(reload)
		await verify()
		assert.equal(await storage(), null)
		const confirm = notice.getByRole('button', {
			name: legacy ? 'Confirm refresh' : 'Keep text and reload',
			exact: true,
		})
		await expect(confirm).toBeInViewport()
		if (!legacy) {
			assert.ok(await notice.evaluate((el) => el.scrollWidth <= el.clientWidth))
			await click(notice.getByRole('button', { name: 'Cancel', exact: true }))
			await verify()
			assert.equal(await storage(), null)
			await click(reload)
			await expect(confirm).toBeInViewport()
			await page.screenshot({ path: join(folder, 'reload-' + width + '.png'), animations: 'disabled' })
		}
		await Promise.all([page.waitForEvent('domcontentloaded'), click(confirm)])
		await verify(2)
		if (!legacy) {
			await expect(page.locator('[data-restored-text]')).toBeVisible()
			assert.equal(await storage(), null)
			await page.screenshot({ path: join(folder, 'restored-' + width + '.png'), animations: 'disabled' })
			await composer.fill('')
			await expect(page.locator('[data-restored-text]')).toHaveCount(0)
			await page.reload()
			await expect(composer).toHaveValue('')
		}
		console.log(
			'PASS',
			variant,
			engine,
			width,
			'explicit refresh recovers only unsent text without automatic writes',
		)
	} catch (error) {
		console.log('interrupted with', failures, 'failed module attempts')
		await page.screenshot({ path: join(folder, 'carry-failure-' + width + '.png') }).catch(() => {})
		throw error
	} finally {
		await context.close()
	}
}
async function outage(width, hold) {
	const { context, page, click, visit, composer, ready, verify } = await start(width)
	let stage = 'start'
	let fault = 0,
		reads = 0,
		release,
		completed = false
	const gate = new Promise((resolve) => (release = resolve))
	const failure = page.locator(legacy ? '.chunk-load-recovery' : '[data-navigation-state="failed"]')
	const slow = page.locator('[data-navigation-state="slow"]')
	const pattern = '**/assets/Drive-*.js*'
	// Dispatch a cancelable event instead of deliberately discarding a
	// private draft. Browser-owned UI is verified separately in Chromium.
	const blocked = () =>
		page.evaluate(() => !window.dispatchEvent(new Event('beforeunload', { cancelable: true })))
	try {
		await ready()
		page.on('request', (req) => {
			if (new URL(req.url()).pathname === routes[1][1]) reads++
		})
		await page.route(pattern, async (route) => {
			fault++
			if (hold) {
				await gate
				await route.continue()
				completed = true
			} else
				await route.fulfill({
					status: 503,
					headers: { 'Cache-Control': 'no-store' },
					contentType: 'text/plain',
					body: 'synthetic outage',
				})
		})
		stage = 'visit'
		await visit('/drive')
		if (hold) {
			stage = 'delayed import'
			await expect(slow).toBeVisible({ timeout: 6000 })
			await verify()
			await expect.poll(blocked).toBe(true)
			const previous = await composer.inputValue()
			await composer.fill(previous + ' more')
			await expect(slow).toHaveCount(0)
			await composer.fill(previous)
			await visit('/drive')
			await expect(slow).toBeVisible()
			await click(slow.getByRole('button', { name: 'Stay here' }))
			await expect(slow).toHaveCount(0)
			await visit('/drive')
			await expect(slow).toBeVisible()
			await page.keyboard.press('Escape')
			await expect(slow).toHaveCount(0)
			await visit('/drive')
			await expect(slow).toBeVisible()
			stage = 'replacement click'
			await visit('/calendar')
			await expect(page.locator(routes[0][2]).first()).toBeVisible()
			release()
			await expect.poll(() => completed).toBe(true)
			await page.waitForTimeout(450)
			await expect(page).toHaveURL((url) => url.pathname === '/calendar')
			assert.equal(reads, 0)
			await expect.poll(blocked).toBe(true)
			await visit('/ai')
			await verify()
			await composer.fill('')
			await expect.poll(blocked).toBe(false)
			console.log(
				'PASS',
				variant,
				engine,
				width,
				'cancel, escape and supersede a slow route; no late redirect or private reads',
			)
			return
		}
		stage = 'old view remains'
		await expect(failure).toBeVisible({ timeout: 6500 })
		assert.ok(fault > 0 && fault <= 4)
		assert.equal(reads, 0)
		await expect(page).toHaveURL(base + '/ai')
		await verify()
		if (!legacy) {
			await expect(failure).toHaveCSS('opacity', '1')
			const notice = await failure.boundingBox()
			assert.ok(notice && notice.width >= Math.min(290, width - 20) && notice.height <= 200)
			assert.equal(await failure.evaluate((node) => node.scrollWidth > node.clientWidth), false)
		}
		await page.screenshot({ path: join(folder, 'interrupted-' + width + '.png'), animations: 'disabled' })
		const retry = failure.getByRole('button', { name: 'Retry navigation', exact: true })
		const box = await retry.boundingBox()
		assert.ok(box && box.x >= 0 && box.x + box.width <= width && box.y + box.height <= 900)
		stage = 'explicit retry'
		await page.unroute(pattern)
		await click(retry)
		if (legacy) {
			await expect(retry).toHaveCount(0)
			await click(failure.getByRole('button', { name: 'Refresh page…', exact: true }))
			await verify()
			const old = await composer.inputValue()
			await click(failure.getByRole('button', { name: 'Confirm refresh', exact: true }))
			await expect(composer).toHaveValue(old)
			await visit('/drive')
			await expect(page.locator(routes[1][2]).first()).toBeVisible()
			console.log('PASS', variant, engine, width, 'explicit document refresh on retained failure')
		} else {
			await expect(page).toHaveURL(base + '/drive', { timeout: 6000 })
			await expect(page.locator('.drive-ui.browser :is(.stage,.first) h2').first()).toBeVisible()
			assert.equal(reads, 1)
			await visit('/ai')
			await verify()
			if (engine === 'chromium') {
				stage = 'dismiss browser reload'
				await composer.click()
				const prompting = page.waitForEvent('dialog', { timeout: 3500 })
				await page.evaluate(() => setTimeout(() => location.reload(), 0))
				const confirm = await prompting
				assert.equal(confirm.type(), 'beforeunload')
				await confirm.dismiss()
				await verify()
			}
			assert.equal(
				await page.evaluate(
					(text) => JSON.stringify([localStorage, sessionStorage]).includes(text),
					await composer.inputValue(),
				),
				false,
			)
			console.log(
				'PASS',
				variant,
				engine,
				width,
				'explicit retry, one document, one private read, draft not in browser storage',
			)
		}
	} catch (e) {
		console.log(
			'FAIL',
			variant,
			engine,
			width,
			hold,
			stage,
			new URL(page.url()).pathname,
			fault,
			reads,
			e.name,
			e.stack
				?.split('\n')
				.filter((l) => l.includes('weak-navigation.mjs'))
				.slice(-3),
		)
		await page.screenshot({ path: join(folder, 'failure-' + width + '-' + Number(hold) + '.png') })
		process.exitCode = 1
	} finally {
		release()
		await context.close()
	}
}
// Programmatic clicks isolate the app's cost from touch aiming, the mobile
// drawer entrance and the driver's polling interval. The real touch/desktop
// links and network responses are exercised separately in replay().
async function timing(width) {
	assert.ok(!legacy && engine === 'chromium')
	const { context, page, visit, ready, verify } = await start(width)
	try {
		await ready()
		const cdp = await context.newCDPSession(page)
		if (width < 760) await cdp.send('Emulation.setCPUThrottlingRate', { rate: 4 })
		const targets = [
			[
				'/calendar',
				'main .calendar-content .tracks, main .calendar-content .overview, main .calendar-content .agenda-list',
			],
			['/drive', 'main .drive-ui.browser :is(.stage,.first) h2'],
			['/projects/history', 'main .panel .stats + .chart [data-day],main .panel .chart [data-day]'],
		]
		for (const [path, selector] of targets) {
			await visit(path)
			await expect(page.locator(selector).first()).toBeVisible()
		}
		await page.evaluate(() => document.fonts.ready)
		const finishProfile = process.env.APP_TIMING_MAPS
			? await (await import('./route-profile.mjs')).startProfile(cdp, base, process.env.APP_TIMING_MAPS)
			: null
		const counts = new Map()
		page.on('request', (req) => {
			const path = new URL(req.url()).pathname
			if (routes.some(([, p]) => p === path)) counts.set(path, (counts.get(path) ?? 0) + 1)
		})
		const results = await page.evaluate(
			async ({ targets, mobile }) => {
				const frame = () => new Promise(requestAnimationFrame)
				const results = []
				const long = []
				const profiler = new PerformanceObserver((entries) => {
					for (const t of entries.getEntries()) long.push(t.duration)
				})
				profiler.observe({ type: 'longtask' })
				const start = performance.now()
				for (let turn = 0; turn < 20; turn++) {
					for (const [path, selector] of targets) {
						const menuStarted = performance.now()
						if (mobile) {
							const menu = document.querySelector('[data-open-navigation]')
							if (!menu?.getClientRects().length) throw new Error('No mobile navigation')
							menu.click()
							await frame()
							await frame()
						}
						const nav = mobile ? 'dialog.side[open]' : '#rail'
						const link = document.querySelector(nav + ' a[href="' + path + '"]')
						if (!link || !link.getClientRects().length) throw new Error('Link missing')
						const mounted = new Set()
						const history = path === '/projects/history'
						const watch = history
							? new MutationObserver((entries) => {
									for (const change of entries)
										for (const child of change.addedNodes)
											if (child instanceof Element) {
												if (child.matches('button[data-day]')) mounted.add(child)
												else if (child.childElementCount)
													for (const cell of child.querySelectorAll('button[data-day]')) mounted.add(cell)
											}
								})
							: undefined
						watch?.observe(document.querySelector('main'), { childList: true, subtree: true })
						const t = performance.now()
						link.click()
						let node
						do {
							await frame()
							node = document.querySelector(selector)
							if (performance.now() - t > 5000) throw new Error('No data frame ' + path)
						} while (location.pathname !== path || !node?.getClientRects().length)
						await frame()
						const time = performance.now() - t
						watch?.disconnect()
						if (
							mobile &&
							document.querySelector(
								'dialog.side[open], dialog.side [data-rail-row], dialog.side .full, dialog.side .filter-link',
							)
						)
							throw new Error('Closed drawer retained a private rail or stayed open')
						results.push({
							turn,
							path,
							at: t,
							menuMs: mobile ? Math.round(t - menuStarted) : 0,
							ms: Math.round(time),
							live: history ? document.querySelectorAll('.chart button[data-day]').length : 0,
							mounted: mounted.size,
						})
					}
				}
				await frame()
				profiler.disconnect()
				return { results, long, total: Math.round(performance.now() - start) }
			},
			{ targets, mobile: width < 760 },
		)
		if (finishProfile) {
			const counts = await finishProfile(results.results)
			await writeFile(join(folder, `route-cost-${width}.json`), JSON.stringify(counts, null, 2))
		}
		for (const [path] of targets) {
			const samples = results.results.filter((item) => item.path === path)
			const sorted = samples.map((item) => item.ms).sort((a, b) => a - b)
			const p = (q) => sorted[Math.ceil(q * sorted.length) - 1]
			assert.equal(sorted.length, 20)
			console.log(
				'SAMPLE',
				JSON.stringify({
					width,
					path,
					n: sorted.length,
					p50: p(0.5),
					p95: p(0.95),
					max: p(1),
					live: Math.max(...samples.map((i) => i.live)),
					mounted: Math.max(...samples.map((i) => i.mounted)),
				}),
			)
		}
		await writeFile(join(folder, 'timing-' + width + '.json'), JSON.stringify(results))
		console.log(
			'LONG',
			JSON.stringify({
				width,
				count: results.long.length,
				worst: Math.max(...results.long, 0),
				total: results.total,
				reads: [...counts],
			}),
		)
		await visit('/ai')
		await verify()
		console.log('PASS', variant, width, '60 warm entries, intact chat')
	} finally {
		await context.close()
	}
}

async function activeOutage(width, ext, once) {
	assert.ok(!legacy)
	const { context, page, click, visit, ready, verify } = await start(width)
	let reads = 0
	try {
		await ready()
		await page.waitForFunction(() => !!navigator.serviceWorker.controller)
		assert.ok(await page.evaluate(workerVersion))
		page.on('request', (req) => {
			if (new URL(req.url()).pathname === routes[0][1]) reads++
		})
		const blocker = proxy.fail(
			new RegExp('^/assets/Calendar-[a-zA-Z0-9_-]{8}\\.' + ext + '$'),
			once ? 1 : Infinity,
		)
		await visit('/calendar')
		const failure = page.locator('[data-navigation-state="failed"]')
		if (!once) {
			await expect(failure).toBeVisible({ timeout: 8400 })
			console.log('outage', engine, ext, 'requests before manual recovery', blocker.hits)
			assert.ok(blocker.hits >= 1 && blocker.hits <= 2)
			assert.equal(reads, 0)
			await verify()
			await expect(page).toHaveURL(base + '/ai')
			blocker.unavailable = 0
			await click(failure.getByRole('button', { name: 'Retry navigation' }))
		}
		await expect(page).toHaveURL(base + '/calendar', { timeout: 6100 })
		await expect(page.locator(routes[0][2]).first()).toBeVisible()
		if (ext === 'css')
			assert.ok(
				await page.evaluate(() =>
					[...document.styleSheets].some((x) => x.href?.includes('/assets/Calendar-')),
				),
			)
		assert.ok(blocker.hits >= 2 && blocker.hits <= 3)
		assert.equal(reads, 1)
		await visit('/ai')
		await verify()
		const cache = await page.evaluate(async () => {
			const urls = []
			for (const name of await caches.keys()) {
				const entries = await (await caches.open(name)).keys()
				for (const r of entries) urls.push(new URL(r.url).pathname)
			}
			return urls
		})
		assert.ok(cache.length > 0 && cache.every((path) => path.startsWith('/assets/')))
		console.log(
			'PASS',
			engine,
			width,
			ext,
			once ? 'single' : 'manual',
			blocker.hits,
			'one document, retained draft, one authorized read, public assets cached',
			cache.length,
		)
	} finally {
		await context.close()
	}
}
try {
	if (proxy) {
		for (const ext of ['js', 'css'])
			for (const once of [true, false])
				await activeOutage({ chromium: 1440, webkit: 390, firefox: 320 }[engine], ext, once)
	} else if (process.env.APP_FLOW === 'start-reload') {
		for (const width of engine === 'chromium' ? [1440, 390] : [engine === 'webkit' ? 390 : 320]) {
			for (const file of ['index.js', 'Drive.js']) await loading(width, file)
			if (!legacy) {
				await loading(width, 'index.css')
				await loading(width, 'index.css', true)
			}
		}
	} else if (process.env.APP_FLOW === 'draft-reload') {
		for (const width of engine === 'chromium' ? [1440, 390] : [engine === 'webkit' ? 390 : 320])
			await reloadDraft(width)
	} else if (process.env.APP_FLOW === 'page-timing') {
		for (const width of [1440, 390]) await timing(width)
	} else {
		if (engine === 'chromium') for (const width of [1440, 390]) await replay(width)
		for (const width of engine === 'chromium' ? [1440, 390] : [engine === 'webkit' ? 390 : 320]) {
			await outage(width, false)
			if (!legacy) await outage(width, true)
		}
	}
} finally {
	await browser.close()
	proxy?.close()
}
