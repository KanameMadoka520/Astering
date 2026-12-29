import assert from 'node:assert/strict'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { chromium, expect } from '@playwright/test'

const reference = process.env.VISUAL_REFERENCE
const output = process.env.HISTORY_EVIDENCE
const observe = process.env.VISUAL_OBSERVE === '1'
const widths = [
	[1366, 900],
	[390, 844],
]
const afterPaint = (page) =>
	page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))))
const report = (label, data) => console.log(label, JSON.stringify(data))

async function capture(page, label) {
	await page.evaluate(() => document.fonts.ready)
	await page.screenshot({ path: join(output, label + '.png') })
}

async function actuate(target, touch) {
	if (touch) await target.tap()
	else await target.click()
}

/** Use the same relative coordinates in each product's visible interaction surface. */
async function gesture(page, grip, touch, points, sample, cancel = false) {
	const bounds = await grip.boundingBox()
	assert(bounds?.width > 0 && bounds.height > 0, 'Gesture surface was unavailable')
	const path = points.map(([x, y]) => ({ x: bounds.x + x * bounds.width, y: bounds.y + y * bounds.height }))
	const cdp = touch ? await page.context().newCDPSession(page) : undefined
	const send = async (type, point) =>
		cdp.send('Input.dispatchTouchEvent', { type, touchPoints: point ? [point] : [] })
	const [down, ...moves] = path
	const phases = [await sample()]
	try {
		if (touch) await send('touchStart', down)
		else {
			await page.mouse.move(down.x, down.y)
			await page.mouse.down()
		}
		for (const next of moves) {
			if (touch) await send('touchMove', next)
			else await page.mouse.move(next.x, next.y, { steps: 4 })
			await afterPaint(page)
			phases.push(await sample())
		}
		if (touch) await send(cancel ? 'touchCancel' : 'touchEnd')
		else await page.mouse.up()
		await afterPaint(page)
		phases.push(await sample())
	} finally {
		await cdp?.detach()
	}
	await page.waitForTimeout(720)
	phases.push(await sample())
	return phases
}

async function mapJourney(page, width, touch, original) {
	const box = page.locator(original ? '.landform[data-surface="mesh"]' : '[data-terrain="3d"] .surface')
	const trigger = original
		? page.locator('.terrain-toggle')
		: page.getByRole('button', { name: '打开三维地图', exact: true })
	await actuate(trigger, touch)
	await expect(box).toBeVisible({ timeout: 20_000 })
	const grip = original ? page.locator('.map-touch') : box
	await expect(grip).toBeVisible()
	await grip.scrollIntoViewIfNeeded()
	const snapshot = () =>
		original
			? grip.getAttribute('aria-valuenow').then(Number)
			: page.locator('[data-terrain="3d"] .lead line').first().getAttribute('x1').then(Number)
	await page.waitForTimeout(800)
	await capture(page, width + '-map-rest')
	const beforeIdle = await box.screenshot({ path: join(output, width + '-map-surface.png') })
	await page.waitForTimeout(480)
	const afterIdle = await box.screenshot()
	const motion = await gesture(
		page,
		grip,
		touch,
		[
			[0.44, 0.54],
			[0.6, 0.54],
			[0.34, 0.54],
			[0.52, 0.54],
		],
		snapshot,
	)
	await capture(page, width + '-map-drag')
	const overhead = original
		? page.locator('.sat-view')
		: page.getByRole('button', { name: '俯视', exact: true })
	await actuate(overhead, touch)
	await page.waitForTimeout(840)
	await capture(page, width + '-map-overhead')
	const surface = await box.boundingBox()
	const simpleGeometry = await page.evaluate((original) => {
		const labels = [
			...document.querySelectorAll(original ? '.map-signs button,.map-signs a' : '[data-terrain="3d"] .flag'),
		]
		const usable = labels.filter((node) => node.getClientRects().length && node.getBoundingClientRect().width)
		return {
			labels: usable.length,
			widths: usable.map((node) => Math.round(node.getBoundingClientRect().width)),
		}
	}, original)
	const keyboard = original
		? await (async () => {
				const initial = await snapshot()
				await grip.press('ArrowRight')
				await page.waitForTimeout(650)
				const turned = await snapshot()
				await grip.press('Home')
				await page.waitForTimeout(790)
				return { initial, turned, reset: await snapshot() }
			})()
		: { cameraControl: await page.getByRole('slider', { name: /旋转/ }).count() }
	report(width + ' map', {
		surface,
		...simpleGeometry,
		idleRasterChanged: !beforeIdle.equals(afterIdle),
		motion,
		keyboard,
	})
	assert(
		motion.slice(1).some((value) => value !== motion[0]),
		'The input did not move the rendered scene',
	)
	if (original) {
		await page.keyboard.press('Escape')
		await expect(grip).toBeHidden()
	}
}

async function dialJourney(page, width, touch, original) {
	const open = original ? page.locator('.nav-trigger') : page.locator('[data-global-dial]:visible')
	const mobileMenu = page.locator('[data-open-navigation]:visible').first()
	const panel = page.locator(original ? '#terminal[open]' : '[data-workspace-dial]')
	const center = page.locator(original ? '#terminal .dial' : '[data-dial-enter]')
	const show = async () => {
		if (touch && !original) await actuate(mobileMenu, true)
		await actuate(open, touch)
		await expect(center).toBeVisible({ timeout: 15_000 })
	}
	await show()
	if (original) await expect(panel.locator('.dial-chart[data-surface]')).toBeVisible()
	await page.waitForTimeout(850)
	const active = panel.locator(original ? '.orbit .is-focus' : '[role="radio"][aria-checked="true"]')
	const read = async () => ({
		active: await active
			.getAttribute(original ? 'data-place' : 'data-station', { timeout: 650 })
			.catch(() => null),
		open: await panel.count(),
		location: new URL(page.url()).pathname + new URL(page.url()).hash,
	})
	if (!original) await active.press('ArrowRight')
	await page.waitForTimeout(320)
	await capture(page, width + '-dial-rest')
	const centerBounds = await center.boundingBox()
	const idleBefore = await center.screenshot({ path: join(output, width + '-dial-center.png') })
	await page.waitForTimeout(480)
	const idleAfter = await center.screenshot()
	const travel = [
		[0.5, 0.24],
		[0.75, 0.48],
		[0.27, 0.61],
		[0.53, 0.74],
	]
	const phases = await gesture(page, center, touch, travel, read)
	await capture(page, width + '-dial-centre-drag')
	const remainedOpen = phases.at(-1).open !== 0
	if (!original && !observe) {
		assert(remainedOpen, 'A centre drag left the dial')
		assert(phases.every((phase) => phase.location === '/'))
		assert(new Set(phases.slice(1, 4).map(({ active }) => active)).size >= 2)
		await expect(active).toBeFocused()
		await verifyDragBoundary(page, panel, center, active, read, width, touch)
	}
	if (remainedOpen) {
		await page.keyboard.press('Escape')
		await expect(panel).toHaveCount(0)
	}
	const returnFocus = await (touch && !original ? mobileMenu : open)
		.evaluate((node) => node === document.activeElement)
		.catch(() => false)
	report(width + ' dial', {
		centerBounds,
		idleRasterChanged: !idleBefore.equals(idleAfter),
		phases,
		remainedOpen,
		returnFocus,
	})
	if (!original && !observe) {
		assert(returnFocus, 'Escape did not restore focus to the entry point')
		await verifyActivation(page, show, active, center, touch)
	}
}

async function verifyDragBoundary(page, panel, center, active, read, width, touch) {
	const across = [
		[0.5, 0.24],
		[0.83, 0.55],
		[1.12, 0.58],
		[1.13, 0.57],
	]
	const outside = await gesture(page, center, touch, across, read)
	assert(outside.every(({ open, location }) => open === 1 && location === '/'))
	assert.notEqual(outside[0].active, outside.at(-1).active)
	await expect(active).toBeFocused()
	if (touch) {
		await page.emulateMedia({ reducedMotion: 'reduce' })
		const rotor = panel.locator('.wd-rotor')
		assert.equal(await rotor.evaluate((node) => getComputedStyle(node).transitionDuration), '0s')
		const cancel = await gesture(
			page,
			center,
			true,
			[
				[0.5, 0.24],
				[0.24, 0.61],
				[0.53, 0.74],
			],
			read,
			true,
		)
		assert.notEqual(cancel[0].active, cancel[1].active)
		assert.deepEqual(cancel.at(-1), cancel[0])
		const bounds = await center.boundingBox()
		const gutter = (12 - bounds.x) / bounds.width
		const slip = await gesture(
			page,
			center,
			true,
			[
				[gutter, 0.52],
				[0.38, 0.52],
				[0.67, 0.52],
			],
			read,
		)
		assert.deepEqual(
			slip.at(-1),
			slip[0],
			'A touch starting outside the dial triggered selection or navigation',
		)
		const scroller = panel.locator('[data-dial-ready]')
		const viewport = page.viewportSize()
		await page.setViewportSize({ width, height: 360 })
		await expect.poll(() => scroller.evaluate((el) => el.scrollHeight - el.clientHeight)).toBeGreaterThan(20)
		await scroller.evaluate((el) => (el.scrollTop = 0))
		const scrollTop = () => scroller.evaluate((el) => el.scrollTop)
		const scroll = await gesture(
			page,
			scroller,
			true,
			[
				[0.035, 0.76],
				[0.035, 0.49],
				[0.035, 0.24],
			],
			scrollTop,
		)
		assert(scroll.at(-1) > 20, 'The outside gutter did not scroll after centre drag support')
		report(width + ' drag boundaries', { outside, cancel, slip, scroll })
		await page.setViewportSize(viewport)
		await page.emulateMedia({ reducedMotion: 'no-preference' })
	}
}

async function verifyActivation(page, show, active, center, touch) {
	await show()
	await active.press('Home')
	await active.press('ArrowRight')
	await expect(center).toHaveAccessibleName('进入项目')
	await actuate(center, touch)
	await expect(page).toHaveURL((url) => url.pathname === '/projects')
	await page.goBack()
	await show()
	await active.press('Home')
	await active.press('ArrowRight')
	await center.press('Enter')
	await expect(page).toHaveURL((url) => url.pathname === '/projects')
	await page.goBack()
	await show()
	await active.press('Home')
	await active.press('ArrowRight')
	await center.evaluate((node) => node.click())
	await expect(page).toHaveURL((url) => url.pathname === '/projects')
}

async function runReference() {
	const { start } = await import(pathToFileURL(join(reference, 'tools/serve.mjs')).href)
	const { server, url } = await start()
	const browser = await chromium.launch({
		executablePath: process.env.BROWSER_PATH,
		args: ['--enable-unsafe-swiftshader'],
	})
	try {
		for (const [width, height] of widths) {
			const touch = width === 390
			const page = await browser.newPage({
				viewport: { width, height },
				hasTouch: touch,
				isMobile: touch,
				locale: 'zh-CN',
			})
			await page.route('**/*', (route) =>
				new URL(route.request().url()).origin === new URL(url).origin ? route.continue() : route.abort(),
			)
			await page.goto(url + '#home')
			await mapJourney(page, width, touch, true)
			await dialJourney(page, width, touch, true)
			await page.context().close()
		}
	} finally {
		await browser.close()
		server.close()
	}
}

async function runCandidate() {
	const { actor, visit, witness } = await import('./history-journey-fixture.mjs')
	await witness(async () => {
		for (const [width, height] of widths) {
			const touch = width === 390
			const { page, context } = await actor('reader', { width, language: 'zh-CN' })
			try {
				await page.emulateMedia({ reducedMotion: 'no-preference' })
				await page.setViewportSize({ width, height })
				await visit(page, '/?view=current&scope=all', page.locator('[data-terrain="static"]'))
				await mapJourney(page, width, touch, false)
				await dialJourney(page, width, touch, false)
			} catch (error) {
				console.error(error.message)
				await capture(page, width + '-failure').catch(() => {})
				throw error
			} finally {
				await context.close()
			}
		}
	})
}

if (reference) await runReference()
else await runCandidate()
