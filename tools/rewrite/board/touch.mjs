/** Candidate-only touch and zoom checks. No external traffic or fixture mutation. */
import assert from 'node:assert/strict'
import { chromium, webkit, firefox, expect as baseExpect } from '@playwright/test'
import { mkdirSync } from 'node:fs'
const { LAB_ORIGIN: base, LAB_LOGIN, ENGINE = 'chromium', PROFILE_BOARD: evidence } = process.env
assert.ok(
	evidence &&
		LAB_LOGIN &&
		process.env.DATABASE_URL?.endsWith('/candidate') &&
		/^http:\/\/127\.0\.0\.1:\d+$/.test(base),
)
mkdirSync(evidence, { recursive: true })
const expect = baseExpect.configure({ timeout: 15000 })
const browser = await { chromium, webkit, firefox }[ENGINE].launch({
	executablePath: process.env.BROWSER_PATH,
})
let state, target
const errors = []
// CDP delivers native Chromium touch packets, exercising compositor
// scrolling and scroll-snap instead of assigning scrollLeft directly.
async function swipe(page, entries) {
	const client = await page.context().newCDPSession(page)
	await page.evaluate(() => {
		globalThis.swipes = 0
		document.addEventListener(
			'pointercancel',
			(e) => {
				if (e.isTrusted && e.pointerType === 'touch') globalThis.swipes++
			},
			true,
		)
	})
	const track = page.locator('[data-track]')
	const bounds = await track.boundingBox()
	const y = Math.round(bounds.y + bounds.height * 0.4)
	for (const to of [1, 0]) {
		const send = (type, fraction) =>
			client.send('Input.dispatchTouchEvent', {
				type,
				touchPoints: type === 'touchEnd' ? [] : [{ x: Math.round(bounds.x + bounds.width * fraction), y }],
			})
		const start = to ? 0.74 : 0.12
		const delta = to ? -0.62 : 0.62
		await send('touchStart', start)
		for (let i = 1; i <= 12; i++) {
			await send('touchMove', start + (delta * i) / 12)
			await page.waitForTimeout(20)
		}
		// Lift after pausing so inertia cannot skip the adjacent station.
		await page.waitForTimeout(125)
		await send('touchEnd', 0)
		await expect(entries.nth(to)).toHaveAttribute('aria-current', 'true')
		await page.waitForFunction(() => {
			const rail = document.querySelector('[data-track]')
			const lane = rail.querySelector('.active[data-lane]')
			const target = lane?.querySelector('[data-open]')
			if (!target || Math.abs(rail.getBoundingClientRect().left - lane.getBoundingClientRect().left) > 1.5)
				return false
			const box = target.getBoundingClientRect()
			return target.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2))
		})
		await expect(page.locator('dialog[open]')).toHaveCount(0)
	}
	assert.equal(await page.evaluate(() => globalThis.swipes), 2)
	// Distinguish press from selection. Holding a station should mark only
	// its number. A cancelled gesture must not commit a switch.
	const button = entries.nth(1)
	await expect(button).toBeInViewport()
	const pos = await button.boundingBox()
	const point = { x: Math.round(pos.x + pos.width / 2), y: Math.round(pos.y + pos.height / 2) }
	const color = () => button.locator('b').evaluate((node) => getComputedStyle(node).backgroundColor)
	const normal = await color()
	await client.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [point] })
	await expect.poll(color, { timeout: 2000 }).not.toBe(normal)
	await expect(entries.first()).toHaveAttribute('aria-current', 'true')
	await page.screenshot({ path: evidence + '/touch-press.png' })
	await client.send('Input.dispatchTouchEvent', { type: 'touchCancel', touchPoints: [] })
	await expect.poll(color).toBe(normal)
	await expect(entries.first()).toHaveAttribute('aria-current', 'true')
	await client.detach()
	console.log('native touch scroll, snap, hit-test, press and cancellation')
}

async function inspect(width, height, zoom) {
	const c = await browser.newContext({
		locale: 'zh-CN',
		hasTouch: true,
		// A service worker cache hit may bypass page.route in some engines.
		// Control delivery only in the deliberate 404 test.
		serviceWorkers: width === 390 ? 'block' : 'allow',
		isMobile: width < 600 && ENGINE !== 'firefox',
		storageState: state,
		viewport: { width, height },
		reducedMotion: 'reduce',
	})
	const p = await c.newPage()
	p.setDefaultTimeout(15000)
	const name = ENGINE + '-' + width + '-' + zoom + '-'
	await p.route(
		(url) => url.origin !== base || url.pathname.startsWith('/api/'),
		(r) => {
			const method = r.request().method()
			const url = new URL(r.request().url())
			if (
				url.origin === base &&
				(method === 'GET' || (method === 'POST' && url.pathname === '/api/v2/user/token/refresh'))
			)
				return r.continue()
			errors.push('unexpected request')
			return r.abort()
		},
	)
	p.on('pageerror', (e) => errors.push(e.name))
	p.on('requestfailed', (r) => {
		if (!['script', 'stylesheet'].includes(r.resourceType())) return
		const failure = r.failure()?.errorText
		console.warn(
			'Static asset failed',
			r.resourceType(),
			/^net::ERR_[A-Z_]+$/.test(failure ?? '') ? failure : 'network',
		)
	})

	await p.addInitScript((z) => {
		globalThis.touchCount = 0
		addEventListener(
			'pointerup',
			(e) => {
				if (e.isTrusted && e.pointerType === 'touch') globalThis.touchCount++
			},
			true,
		)
		addEventListener('DOMContentLoaded', () => (document.documentElement.style.fontSize = z + '%'))
	}, zoom)
	const photo = async (action) => {
		await p.evaluate(() => document.fonts.ready)
		await p.waitForTimeout(100)
		await p.screenshot({ path: evidence + '/' + name + action + '.png' })
		const missing = await p.evaluate(() => {
			const failures = []
			if (document.documentElement.scrollWidth > innerWidth + 1) failures.push('page')
			for (const node of document.querySelectorAll(
				'.desk,.desk .date,.desk .indexes,.desk .welcome,.desk .today,.desk .cap,.desk .next,.terrain,.terrain .directory,dialog[open],dialog[open] .content,dialog[open] .tools,.ba-header,.ba-tools,.mast',
			)) {
				if (node.clientWidth && node.scrollWidth > node.clientWidth + 2)
					failures.push(node.tagName + '.' + node.classList[0] + ':' + (node.scrollWidth - node.clientWidth))
			}
			return failures
		})
		if (missing.length) errors.push(name + action + ' ' + missing.join(','))
	}
	const tap = async (sel) => {
		await p.locator(sel).first().tap()
	}
	try {
		await p.goto(base + '/')
		await p.waitForSelector('[data-terrain=static]')
		await tap('.date .cap button[aria-label="地图设置"]')
		const options = p.locator('dialog[open] select')
		await options.nth(1).selectOption('static')
		await options.nth(0).selectOption({ 320: 'coast', 390: 'snow', 844: 'red', 1366: 'coast' }[width])
		await photo('preferences')
		await tap('dialog[open] button.solid')
		await expect(p.locator('.terrain canvas')).toHaveCount(0)
		await photo('workspace')
		await tap('[data-station-index="1"]')
		await expect(p.locator('[data-station-index="1"]')).toHaveAttribute('aria-pressed', 'true')
		await expect(p.locator('.indexes > section:first-child > header .action')).toHaveCount(1)
		await photo('project')
		await tap('.terrain .tools button[aria-label="项目列表"]')
		await photo('directory')
		await tap('.terrain .row .select')
		await tap('.terrain .directory header .key')
		await expect(p.locator('[data-terrain=static]')).toHaveCount(1)
		await tap('.indexes > section:first-child > header .action')
		await expect(p.locator('.indexes > section:first-child > header .action')).toHaveCount(0)
		const homeTouches = await p.evaluate(() => globalThis.touchCount)
		await p.goto(target)
		const entries = p.locator('[data-station]')
		await expect(entries).toHaveCount(30)
		await p.locator('[data-open]').first().waitFor()
		await photo('board')
		if (width === 390 && ENGINE === 'chromium') await swipe(p, entries)
		if (width === 390) {
			// A hashed chunk disappears between the initial document and first
			// detail. Keep the public heading and primary actions useful, with
			// an explicit reload that cannot silently discard work in progress.
			const js = '**/assets/DetailFields-*.js'
			let retries = 0
			await p.route(js, (r) =>
				r.fulfill({
					status: 404,
					headers: { 'Cache-Control': 'no-store' },
					contentType: 'text/plain',
					body: 'missing',
				}),
			)
			await tap('[data-add]')
			const draft = p.locator('.composer textarea').first()
			await draft.fill('人工确认前保留的草稿')
			p.once('dialog', (d) => d.accept())
			await tap('[data-open]')
			const panel = p.locator('dialog.detail[open]')
			await expect(panel.locator('h3')).toBeVisible()
			await expect(panel.locator('[role="alert"]')).toContainText('无法加载任务正文')
			await expect(panel.locator('.tools button').first()).toBeVisible()
			const reload = panel.getByRole('button', { name: '刷新页面', exact: true })
			await reload.tap()
			await expect(panel.getByText('请先保存修改或结束录音。', { exact: true })).toBeVisible()
			await photo('offline')
			p.once('dialog', (d) => d.accept())
			await tap('dialog.detail[open] header button')
			await expect(panel).toHaveCount(0)
			await expect(draft).toHaveValue('人工确认前保留的草稿')
			await draft.fill('')
			await tap('[data-open]')
			await expect(panel.locator('[role="alert"]')).toContainText('无法加载任务正文')
			await p.unroute(js)
			await p.route(js, async (r) => {
				if (r.request().resourceType() === 'fetch') {
					const headers = await r.request().allHeaders()
					assert.equal(headers.authorization, undefined)
					assert.equal(headers.cookie, undefined)
					assert.equal(headers.referer, undefined)
					retries++
					if (retries === 1) return r.fulfill({ status: 404, contentType: 'text/html', body: 'missing' })
					if (retries === 2) return r.fulfill({ status: 401, contentType: 'text/html', body: 'expired' })
					if (retries === 3)
						return r.fulfill({ status: 200, contentType: 'text/html', body: '<p>unavailable</p>' })
					if (retries === 4) return r.abort()
				}
				return r.continue()
			})
			for (const text of ['此版本的资源已移除', '登录已失效', '服务器返回了网页', '连接中断']) {
				await reload.tap()
				await expect(panel).toContainText(text)
			}
			await Promise.all([p.waitForEvent('load'), reload.tap()])
			assert.equal(retries, 5)
			await expect(panel.locator('.discussion')).toHaveCount(1)
			await tap('dialog.detail[open] header button')
			await expect(panel).toHaveCount(0)
			await expect(entries).toHaveCount(30)
		}
		await entries.last().tap()
		await expect(entries.last()).toHaveAttribute('aria-current', 'true')
		const open = p.locator('[data-lane]').last().locator('[data-open]').first()
		await open.tap()
		await expect(p.locator('dialog.detail[open] .discussion')).toHaveCount(1)
		await photo('task')
		await tap('dialog.detail[open] button[aria-label="下一项"]')
		await expect(p.locator('dialog.detail[open] .discussion')).toHaveCount(1)
		await tap('dialog.detail[open] header button')
		await expect(p.locator('dialog.detail[open]')).toHaveCount(0)
		await photo('return')
		const touches = homeTouches + (await p.evaluate(() => globalThis.touchCount))
		assert.ok(touches >= 10)
		assert.equal(
			await p.evaluate(
				() =>
					document
						.getAnimations()
						.filter((a) => a.playState === 'running' && a.effect?.getTiming().iterations === Infinity).length,
			),
			0,
		)
		console.log(name, touches, 'touch gestures')
		state = await c.storageState()
	} catch (e) {
		await p.screenshot({ path: evidence + '/' + name + 'issue.png' })
		throw e
	} finally {
		await c.close()
	}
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
	for (const size of [
		[390, 844, 100],
		[320, 640, 150],
		[844, 390, 125],
		[1366, 720, 150],
	])
		await inspect(...size)
	assert.deepEqual(errors, [])
} finally {
	await browser.close()
}
