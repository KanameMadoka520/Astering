import assert from 'node:assert/strict'
import { readFileSync, writeFileSync } from 'node:fs'
import { chromium, expect } from '@playwright/test'

const { base, accounts, evidence } = JSON.parse(readFileSync(0, 'utf8'))
assert.match(base, /^http:\/\/127\.0\.0\.1:[1-9]\d+$/)

async function swipeRight(context, page, track) {
	const mouse = await context.newCDPSession(page)
	const box = await track.boundingBox()
	assert.ok(box)
	const x = box.x + 30
	const y = box.y + 110
	await mouse.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] })
	for (let step = 1; step <= 8; step++) {
		const point = { x: x + (step * (box.width - 80)) / 8, y }
		await mouse.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [point] })
	}
	await mouse.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
	await mouse.detach()
}

async function visit(browser, account, width, record) {
	const { locale, login, route, lanes } = account
	const rtl = locale === 'ar-SA'
	const mobile = width === 390
	const context = await browser.newContext({
		baseURL: base,
		locale,
		viewport: { width, height: mobile ? 844 : 850 },
		hasTouch: mobile,
		isMobile: mobile,
		reducedMotion: 'reduce',
		serviceWorkers: 'block',
	})
	try {
		const response = await context.request.post('/api/v2/login', { data: login })
		assert.equal(response.status(), 200)
		const page = await context.newPage()
		const track = page.locator('[data-track]')
		const station = (id) => page.locator(`[data-station="${id}"]`)
		const first = lanes[0]
		const second = lanes[1]
		const last = lanes.at(-1)
		async function active(id, focused = false) {
			await expect(station(id)).toHaveAttribute('aria-current', 'true')
			if (focused) await expect(station(id)).toBeFocused()
		}

		await page.goto(route)
		await expect(page.locator('html')).toHaveAttribute('lang', locale)
		await expect(page.locator('html')).toHaveAttribute('dir', rtl ? 'rtl' : 'ltr')
		await expect(track).toBeVisible()
		await active(first)
		await station(first).focus()
		await page.keyboard.press(rtl ? 'ArrowLeft' : 'ArrowRight')
		await active(second, true)
		await page.keyboard.press(rtl ? 'ArrowRight' : 'ArrowLeft')
		await active(first, true)
		await page.keyboard.press('End')
		await active(last, true)
		await page.keyboard.press('Home')
		await active(first, true)
		record.keyboard = true

		const geometry = () =>
			track.evaluate((node) => {
				const edge = node.getBoundingClientRect()
				const visible = Array.from(node.children).flatMap((column) => {
					const box = column.getBoundingClientRect()
					const overlap = Math.min(edge.right, box.right) - Math.max(edge.left, box.left)
					return overlap > box.width / 2 ? [Number(column.dataset.lane)] : []
				})
				return {
					offset: node.scrollLeft,
					max: node.scrollWidth - node.clientWidth,
					visible,
					active: Number(document.querySelector('[data-station][aria-current=true]')?.dataset.station),
					documentWidth: document.documentElement.scrollWidth,
				}
			})
		if (mobile) await swipeRight(context, page, track)
		else {
			const box = await track.boundingBox()
			assert.ok(box)
			await page.mouse.move(box.x + box.width / 2, box.y + 110)
			await page.mouse.wheel(rtl ? -8000 : 8000, 0)
		}
		const sign = rtl ? -1 : 1
		await expect.poll(async () => sign * (await geometry()).offset).toBeGreaterThan(150)
		let previous
		let stable = 0
		await expect
			.poll(
				async () => {
					const next = (await geometry()).offset
					stable = next === previous ? stable + 1 : 0
					previous = next
					return stable
				},
				{ intervals: [100], timeout: 3500 },
			)
			.toBeGreaterThanOrEqual(2)
		const result = await geometry()
		record.scroll = result
		assert.ok(result.documentWidth <= width)
		assert.notEqual(result.active, first)
		assert.ok(result.visible.includes(result.active), 'The active station must be substantially visible')
		if (!mobile) {
			assert.ok(Math.abs(result.max - sign * result.offset) <= 1, 'The track must reach its end')
			assert.equal(result.active, last)
		}
	} finally {
		await context.close()
	}
}

const results = {}
const browser = await chromium.launch({ executablePath: process.env.BROWSER_PATH })
try {
	for (const account of accounts) {
		for (const width of account.locale === 'ar-SA' ? [1366, 390] : [1366]) {
			const key = account.locale + '-' + width
			const record = (results[key] = {})
			try {
				await visit(browser, account, width, record)
				console.log('PASS', key, JSON.stringify(record))
			} catch (error) {
				record.failure = error.message
				console.error('FAIL', key, error.message)
			}
		}
	}
} finally {
	await browser.close()
	writeFileSync(evidence + '/measurements.json', JSON.stringify(results, null, 2) + '\n')
}
assert.ok(Object.values(results).every((record) => !record.failure))
