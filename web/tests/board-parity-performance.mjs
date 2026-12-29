/** Trusted gestures on a 30-column ATLAS clone. Only reads and session refreshes. */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { chromium, expect as playwrightExpect } from '@playwright/test'

const { builds, urls, password, widths, folder, sharedObserver } = JSON.parse(readFileSync(0, 'utf8'))
const expect = playwrightExpect.configure({ timeout: 15000 })
const browser = await chromium.launch()
const toolAsset = /\/assets\/Tool-[\w-]{8}\.js(?:[?].*)?$/

async function check(name, width) {
	const base = urls[name]
	assert.ok(password && /^http:\/\/127\.0\.0\.1:\d+$/.test(base))
	const mobile = width === 390
	const context = await browser.newContext({
		locale: 'zh-CN',
		viewport: { width, height: mobile ? 844 : 720 },
		hasTouch: mobile,
		isMobile: mobile,
		reducedMotion: mobile ? 'reduce' : 'no-preference',
		serviceWorkers: 'block',
	})
	try {
		const api = base + '/api/v2'
		const login = await context.request.post(api + '/login', { data: { username: 'mapper', password } })
		assert.ok(login.ok())
		const { token } = await login.json()
		const directory = await context.request.get(api + '/projects?per_page=50', {
			headers: { authorization: 'Bearer ' + token },
		})
		assert.ok(directory.ok())
		const project = (await directory.json()).items.find((item) => item.identifier === 'ATLAS')
		const view = project.views.find((item) => item.view_kind === 'kanban')
		const page = await context.newPage()
		const forbidden = []
		const missing = []
		let unavailable = mobile && name === 'b'
		let assets = 0
		await page.route(toolAsset, (route) => {
			assets += 1
			return unavailable ? route.abort('failed') : route.continue()
		})
		await page.route('**/api/**', (route) => {
			const request = route.request()
			const { origin, pathname } = new URL(request.url())
			if (
				origin === base &&
				(['GET', 'HEAD'].includes(request.method()) ||
					(request.method() === 'POST' && pathname === '/api/v2/user/token/refresh'))
			)
				return route.continue()
			forbidden.push(request.method())
			return route.abort()
		})
		page.on('pageerror', (error) => missing.push(error.name))
		await page.addInitScript(() => {
			const counts = (globalThis.boardPerf = { observers: 0, observing: false, rectangles: 0, scrollCalls: [] })
			const Observer = globalThis.IntersectionObserver
			globalThis.IntersectionObserver = class extends Observer {
				constructor(...args) {
					super(...args)
					if (this.root?.matches('[data-track]')) counts.observers++
				}
			}
			const rectangle = Element.prototype.getBoundingClientRect
			Element.prototype.getBoundingClientRect = function () {
				if (counts.observing && this.hasAttribute('data-lane')) counts.rectangles++
				return rectangle.call(this)
			}
			for (const name of ['scrollTo', 'scrollBy']) {
				const native = Element.prototype[name]
				Element.prototype[name] = function (...args) {
					const track = this.hasAttribute('data-track')
					const old = track ? this.scrollLeft : 0
					const result = native.apply(this, args)
					if (track) counts.scrollCalls.push([name, Math.round(args[0].left), old, this.scrollLeft])
					return result
				}
			}
		})
		const board = page.locator('[data-board]')
		const track = board.locator('[data-track]')
		const stations = board.locator('[data-station]')
		const station = (index) => stations.nth(index)
		const active = track.locator('[data-lane].active')
		const card = active.locator('[data-open]').first()
		const detail = page.locator('dialog.detail[open]')
		const tools = page.getByRole('dialog', { name: /^(Display settings|显示设置)$/ })
		const display = board.getByRole('button', { name: /^(Display settings|显示设置)$/ })
		const close = (dialog) => dialog.getByRole('button', { name: /^(Close|关闭)$/ })
		const press = (element) => (mobile ? element.tap() : element.click())
		const shot = (phase) => page.screenshot({ path: join(folder, `${name}-${width}-${phase}.png`) })
		await page.goto(base + '/projects/' + project.id + '/' + view.id)
		await expect(stations).toHaveCount(30)
		await expect(card).toBeInViewport()
		const { observers } = await page.evaluate(() => globalThis.boardPerf)
		assert.equal(observers, name === 'b' || sharedObserver ? 1 : 30)
		assert.equal(assets, 0)
		await shot('first')

		await display.focus()
		await page.keyboard.press('Enter')
		await expect(tools).toBeVisible()
		if (unavailable) {
			const error = tools.getByRole('alert')
			await expect(error).toBeVisible()
			assert.ok(assets > 0)
			await shot('tools-unavailable')
			unavailable = false
			const retry = tools.getByRole('button', { name: /^(Retry|重试)$/ })
			await retry.focus()
			await page.keyboard.press('Enter')
			await expect(close(tools)).toBeFocused()
		}
		const ledger = tools.getByRole('button', { name: /^(Directory|栏目目录)$/ })
		await expect(ledger).toBeVisible()
		await press(ledger)
		await expect(track.locator('[data-lane]')).toHaveCount(1)
		await expect(card).toBeInViewport()
		await press(tools.getByRole('button', { name: /^(Columns|多列看板)$/ }))
		await expect(track.locator('[data-lane]')).toHaveCount(30)
		await page.keyboard.press('Escape')
		await expect(tools).toHaveCount(0)
		if (name === 'b' || sharedObserver) await expect(display).toBeFocused()
		const toolsRefocused = await display.evaluate((node) => document.activeElement === node)
		if (name === 'b') assert.ok(assets >= (mobile ? 2 : 1))

		// Jump deep into the rail, then use an ordinary horizontal finger swipe.
		// Touch motion starts over the cards, without holding the move handle.
		await press(station(23))
		await expect(station(23)).toHaveAttribute('aria-current', 'true')
		await expect(card).toBeInViewport()
		let rectangles = 0
		if (mobile) {
			const cdp = await context.newCDPSession(page)
			const box = await track.boundingBox()
			const x = Math.round(box.x + box.width - 47),
				y = Math.round(box.y + Math.min(box.height / 2, 200))
			await page.evaluate(() => (globalThis.boardPerf.observing = true))
			await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] })
			for (let offset = 27; offset <= 297; offset += 27)
				await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: x - offset, y }] })
			await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
			await expect(station(23)).not.toHaveAttribute('aria-current', 'true')
			await expect(card).toBeInViewport({ ratio: 0.9 })
			rectangles = await page.evaluate(() => {
				globalThis.boardPerf.observing = false
				return globalThis.boardPerf.rectangles
			})
			assert.ok(rectangles > 0)
			await expect(detail).toHaveCount(0)
		}
		await press(station(29))
		await expect(station(29)).toHaveAttribute('aria-current', 'true')
		let lastStationHit = true
		try {
			await expect(card).toBeInViewport({ timeout: 5000 })
		} catch (error) {
			console.error(
				`${name} ${width} last station`,
				await track.evaluate((node) => {
					const fields = ['x', 'y', 'width', 'height']
					const rect = (element) => {
						const box = element?.getBoundingClientRect()
						return box ? fields.map((field) => Math.round(box[field])) : null
					}
					return {
						scrollLeft: node.scrollLeft,
						scrollWidth: node.scrollWidth,
						track: rect(node),
						lane: rect(node.querySelector('.active')),
						card: rect(node.querySelector('.active [data-open]')),
					scrollCalls: globalThis.boardPerf.scrollCalls,
					}
				}),
			)
			await shot('last-station-offscreen')
			if (name === 'b' || sharedObserver) throw error
			lastStationHit = false
			await press(station(29))
			await expect(card).toBeInViewport()
		}
		const last = await card.getAttribute('data-open')
		await press(card)
		await expect(detail.locator('.description')).toBeVisible()
		assert.equal(await detail.evaluate((node) => getComputedStyle(node).animationName === 'none'), mobile)
		await shot('last-detail')
		await press(close(detail))
		await expect(detail).toHaveCount(0)
		await expect(track.locator(`[data-open="${last}"]`)).toBeFocused()
		await expect(card).toBeInViewport()
		await shot('last-return')
		await station(29).focus()
		await page.keyboard.press('Home')
		await expect(station(0)).toHaveAttribute('aria-current', 'true')
		await expect(station(0)).toBeFocused()
		await expect(card).toBeInViewport()
		assert.deepEqual(forbidden, [])
		assert.deepEqual(missing, [])
		console.log(
			`${name} ${width} PASS`,
			JSON.stringify({ observers, rectangles, toolRequests: assets, toolsRefocused, lastStationHit }),
		)
	} finally {
		await context.close()
	}
}

try {
	for (const name of builds) for (const width of widths) await check(name, width)
} finally {
	await browser.close()
}
