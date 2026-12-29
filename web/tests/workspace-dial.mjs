import assert from 'node:assert/strict'
import { join } from 'node:path'
import { writeFile } from 'node:fs/promises'
import { account, base, expect, folder, launch, session, visit } from './notebook-fixture.mjs'

const browser = await launch()
const group = process.env.DIAL_GROUP
const measures = []
const profiles = [
	[1440, 900, 'zh-CN', 'light'],
	[390, 844, 'zh-CN', 'stars'],
	[320, 568, 'en', 'light'],
	[667, 320, 'zh-CN', 'dark', 32],
	[768, 980, 'en', 'light', 24],
	[1024, 640, 'zh-CN', 'light', 20],
	[360, 740, 'en', 'stars'],
	[430, 900, 'zh-CN', 'light', 32],
	[1280, 720, 'en', 'dark'],
	[1920, 1080, 'zh-CN', 'light'],
	[2560, 1000, 'en', 'stars'],
]
const stations = ['home', 'projects', 'calendar', 'notes', 'compass', 'ai', 'drive', 'automations']
const sections = ['/', '/projects', '/calendar', '/notes', '/compass', '/ai', '/drive', '/automations']

async function releaseJourney(page, panel, selected, mobile) {
	const cdp = await page.context().newCDPSession(page)
	const mode = await page.evaluate(() => matchMedia('(prefers-reduced-motion: reduce)').matches)
	const location = page.url()
	try {
		const box = await panel.locator('[data-dial-face]').boundingBox()
		const x = box.x + box.width / 2
		const y = box.y + box.height / 2
		const radius = box.width * 0.136
		// Browser input with controlled timestamps keeps both arcs identical
		// even on a busy test host. The last point is 42° in both cases.
		for (const [step, reduce, landing] of [
			[80, false, 'home'],
			[12, false, 'projects'],
			[12, true, 'home'],
		]) {
			await page.emulateMedia({ reducedMotion: reduce ? 'reduce' : 'no-preference' })
			const start = Date.now() / 1000 - 0.6
			for (let i = 0; i <= 6; i++) {
				const angle = ((2 + Math.min(5, i) * 8) * Math.PI) / 180
				const point = { x: x + radius * Math.sin(angle), y: y - radius * Math.cos(angle) }
				const timestamp = start + (Math.min(i, 5) * step + (i === 6 ? 1 : 0)) / 1000
				if (mobile) {
					await cdp.send('Input.dispatchTouchEvent', {
						type: i === 0 ? 'touchStart' : i === 6 ? 'touchEnd' : 'touchMove',
						touchPoints: i === 6 ? [] : [point],
						timestamp,
					})
				} else {
					await cdp.send('Input.dispatchMouseEvent', {
						type: i === 0 ? 'mousePressed' : i === 6 ? 'mouseReleased' : 'mouseMoved',
						button: 'left',
						buttons: i === 6 ? 0 : 1,
						clickCount: 1,
						...point,
						timestamp,
					})
				}
			}
			await expect(selected).toHaveAttribute('data-station', landing)
			await expect(selected).toBeFocused()
			assert.equal(page.url(), location, 'release triggered navigation')
			const rotor = panel.locator('.wd-rotor')
			const duration = await rotor.evaluate((el) => getComputedStyle(el).transitionDuration)
			assert.equal(duration, reduce ? '0s' : landing === 'projects' ? '0.265s' : '0.245s')
			await rotor.evaluate((el) => Promise.all(el.getAnimations().map((a) => a.finished)))
			await expect(rotor).toHaveJSProperty('isConnected', true)
			console.log('PASS dial release', mobile ? 'touch' : 'mouse', step, reduce, landing, duration)
		}
	} finally {
		await cdp.detach()
		await page.emulateMedia({ reducedMotion: mode ? 'reduce' : 'no-preference' })
	}
}

async function cycles(page, width, show, close, selected, panel) {
	const stats = []
	const cdp = await page.context().newCDPSession(page)
	async function sample(n) {
		await page.evaluate(
			() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
		)
		await cdp.send('HeapProfiler.collectGarbage')
		await cdp.send('HeapProfiler.collectGarbage')
		const { usedSize } = await cdp.send('Runtime.getHeapUsage')
		const dom = await cdp.send('Memory.getDOMCounters')
		const hidden = await page.locator('[data-dial-face],.wd-label,dialog[open]').count()
		assert.equal(hidden, 0)
		stats.push({ n, ...dom, usedSize, hidden })
	}
	try {
		for (let n = 1; n <= 100; n++) {
			await show()
			await page.keyboard.press(n % 2 ? 'ArrowRight' : 'ArrowLeft')
			await expect(selected).toHaveAttribute('data-station', n % 2 ? 'calendar' : 'home')
			await close()
			if ([5, 25, 50, 75, 100].includes(n)) await sample(n)
		}
		await writeFile(join(folder, width + '-resources.json'), JSON.stringify(stats, null, 2))
		assert.ok(stats[4].jsEventListeners <= stats[0].jsEventListeners + 15, JSON.stringify(stats))
		assert.ok(stats[4].documents <= stats[0].documents + 1, JSON.stringify(stats))
		console.log(
			'PASS 100 dial visits',
			width,
			'listeners',
			stats.map((row) => row.jsEventListeners),
			'heap',
			stats.map((row) => row.usedSize),
		)
	} finally {
		await cdp.detach()
	}
	for (const [i, id] of stations.entries()) {
		await show()
		await page.keyboard.press('Home')
		for (let j = 0; j < i; j++) await page.keyboard.press('ArrowRight')
		await expect(selected).toHaveAttribute('data-station', id)
		await page.keyboard.press('Enter')
		await expect(panel).toHaveCount(0)
		await expect(page).toHaveURL((url) => url.pathname === sections[i])
	}
	console.log('PASS all eight routes', width)
}

async function profile([width, height, language, tone, font = 16]) {
	const zh = language === 'zh-CN',
		mobile = width <= 840
	const owner = await account(language)
	const name = zh
		? '海岸联络线与跨站观测设备标定工作记录 · 东岬和北方航道调查'
		: 'Coastal survey and cross-station calibration field notes · East headland'
	const project = await owner.call('/projects', { title: name }, { status: 201 })
	const { page, context, errors } = await session(
		browser,
		{ width, height, language, reduced: font === 32 },
		owner.credentials,
	)
	const trigger = page.locator('[data-global-dial]:visible')
	const menu = page.locator('[data-open-navigation]:visible').first()
	const panel = page.locator('[data-workspace-dial]')
	const ready = panel.locator('[data-dial-ready]')
	const selected = panel.getByRole('radio', { checked: true })
	const station = (id) => panel.locator('[data-station="' + id + '"]')
	const press = async (el) => {
		if (await el.evaluate((node) => node.classList.contains('wd-label'))) {
			const rect = await el.boundingBox()
			const x = rect.x + rect.width / 2,
				y = rect.y + rect.height / 2
			return width < 600 ? page.touchscreen.tap(x, y) : page.mouse.click(x, y)
		}
		return width < 600 ? el.tap() : el.click()
	}
	const capture = async (label) => {
		await page.evaluate(() => document.fonts.ready)
		await page.screenshot({ path: join(folder, width + '-' + label + '.png'), animations: 'disabled' })
	}
	let docs = 0,
		loads = 0
	page.on('request', (req) => {
		if (req.isNavigationRequest() && req.frame() === page.mainFrame()) docs++
		if (/\/assets\/Dial-[\w-]+\.js/.test(req.url())) loads++
	})
	async function show() {
		if (mobile) await press(menu)
		await press(trigger)
		await expect(ready).toBeVisible()
		await expect(selected).toBeFocused()
	}
	async function close() {
		await page.keyboard.press('Escape')
		await expect(panel).toHaveCount(0)
		await expect(mobile ? menu : trigger).toBeFocused()
	}
	const button = (root, txt) => root.getByRole('button', { name: txt, exact: true })
	try {
		await visit({ page, errors }, '/projects/' + project.id, console.log)
		await expect(page.locator('.ba-project-heading')).toBeVisible()
		await page.evaluate(
			({ font, tone }) => {
				document.documentElement.style.fontSize = font + 'px'
				document.documentElement.dataset.tone = tone
			},
			{ font, tone },
		)
		const origin = await page.evaluate(() => performance.timeOrigin)
		assert.equal(loads, 0, 'dial loaded on ordinary project entry')
		await show()
		await expect(selected).toHaveAttribute('data-station', 'projects')
		await expect(panel.locator('[data-dial-recent]')).toContainText(name)
		await capture('projects')
		const layout = await ready.evaluate((node) => {
			const face = node.querySelector('[data-dial-face]').getBoundingClientRect()
			const spots = [...node.querySelectorAll('.wd-label')].map((text) => {
				const rect = text.querySelector('b').getBoundingClientRect()
				const key = text.closest('button')
				const points = [
					[0.5, 0.5],
					[0.02, 0.22],
					[0.02, 0.78],
					[0.98, 0.22],
					[0.98, 0.78],
				]
				const inside = points.every(([x, y]) =>
					key.contains(document.elementFromPoint(rect.x + x * rect.width, rect.y + y * rect.height)),
				)
				return { id: key.dataset.station, inside, font: getComputedStyle(text).fontSize }
			})
			return { diameter: face.width, overflow: node.scrollWidth - node.clientWidth, spots }
		})
		assert.ok(layout.diameter >= Math.min(225, width - 48), JSON.stringify(layout))
		assert.ok(layout.overflow <= 1, JSON.stringify(layout))
		assert.ok(
			layout.spots.every((p) => p.inside),
			JSON.stringify(layout.spots),
		)
		const previous = page.url()
		await page.keyboard.press('ArrowRight')
		await expect(station('calendar')).toBeFocused()
		await page.keyboard.press('ArrowLeft')
		await expect(selected).toHaveAttribute('data-station', 'projects')
		await page.keyboard.press('End')
		await expect(selected).toHaveAttribute('data-station', 'automations')
		await page.keyboard.press('ArrowRight')
		await expect(selected).toHaveAttribute('data-station', 'home')
		await page.keyboard.press('ArrowLeft')
		await expect(selected).toHaveAttribute('data-station', 'automations')
		await page.keyboard.press('Home')
		await expect(selected).toHaveAttribute('data-station', 'home')
		assert.equal(page.url(), previous)
		for (const id of stations) {
			await press(station(id).locator('.wd-label'))
			await expect(selected).toHaveAttribute('data-station', id)
			await expect(panel.locator('.cutaway')).toHaveCount(1)
			if (id === 'compass' || (width === 1440 && id === 'ai')) await capture(id)
			assert.equal(page.url(), previous)
		}
		await page.keyboard.press('Tab')
		await expect(panel.locator('[data-dial-enter]')).toBeFocused()
		for (let k = 0; k < 12; k++) {
			await page.keyboard.press(k < 6 ? 'Tab' : 'Shift+Tab')
			assert.ok(await panel.evaluate((el) => el.contains(document.activeElement)), 'escaped dialog')
		}
		await close()
		await show()
		if (process.env.ENGINE === 'chromium' && [1440, 390].includes(width))
			await releaseJourney(page, panel, selected, mobile)
		if (!mobile) {
			const from = await station('projects').locator('.wd-label').boundingBox()
			const to = await station('drive').locator('.wd-label').boundingBox()
			await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2)
			await page.mouse.down()
			await page.mouse.move(to.x + to.width / 2, to.y + to.height / 2, { steps: 10 })
			await page.mouse.up()
			await expect(selected).toHaveAttribute('data-station', 'drive')
			assert.equal(page.url(), previous)
		}
		await press(station('calendar').locator('.wd-label'))
		if (mobile) await press(panel.locator('[data-dial-enter]'))
		else await page.keyboard.press('Enter')
		await expect(page).toHaveURL((url) => url.pathname === '/calendar')
		await expect(panel).toHaveCount(0)
		await show()
		await expect(selected).toHaveAttribute('data-station', 'calendar')
		const recent = button(panel, '#' + project.id + ' ' + name)
		await expect(recent).toHaveAccessibleName('#' + project.id + ' ' + name)
		const titleFits = await recent.locator('.wd-place').evaluate((node) => {
			const range = document.createRange()
			range.selectNodeContents(node)
			const bounds = node.getBoundingClientRect()
			return [...range.getClientRects()].every(
				(line) => line.left >= bounds.left - 1 && line.right <= bounds.right + 1,
			)
		})
		assert.ok(titleFits, 'The recent project title must show its full suffix')
		if (width < 600) {
			await ready.evaluate((node) => (node.scrollTop = node.scrollHeight))
			for (const label of zh ? ['搜索', '关闭'] : ['Search', 'Close']) {
				const visible = await button(panel, label).evaluate((node) => {
					const bounds = node.getBoundingClientRect()
					return node.contains(
						document.elementFromPoint(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2),
					)
				})
				assert.ok(visible, label + ' must remain reachable when the recent list scrolls')
			}
		}
		await press(recent)
		await expect(page).toHaveURL((url) => url.pathname.startsWith('/projects/' + project.id + '/'))
		await expect(page.locator('.ba-project-heading')).toBeVisible()
		await show()
		await press(panel.locator('[data-dial-search]'))
		await expect(panel).toHaveCount(0)
		await expect(
			page.locator('dialog[open] input[type=search], dialog[open] .search input').first(),
		).toBeFocused()
		await page.keyboard.press('Escape')
		await expect(page.locator('dialog[open]')).toHaveCount(0)
		await expect(mobile ? menu : trigger).toBeFocused()
		if (group === 'cycles') await cycles(page, width, show, close, selected, panel)
		assert.equal(await page.evaluate(() => performance.timeOrigin), origin)
		assert.equal(docs, 1)
		assert.equal(loads, 1)
		if (width === 1440 && group !== 'cycles') {
			const mask = button(page, zh ? '截图脱敏' : 'Mask for screenshot')
			if (!(await mask.isVisible())) await button(page, zh ? '显示设置' : 'Display settings').click()
			await expect(mask).toBeEnabled()
			await mask.focus()
			await expect(mask).toBeFocused()
			await page.keyboard.press('Enter')
			await expect(trigger).toHaveCount(0)
			const preview = page.getByRole('dialog', {
				name: zh ? '隐私截图预览' : 'Private screenshot preview',
				exact: true,
			})
			await expect(preview).toBeVisible()
			await page.keyboard.press('Escape')
			await expect(preview).toHaveCount(0)
			await expect(trigger).toBeVisible()
			const second = await account(language)
			await button(page, zh ? '账户与显示' : 'Account and display').click()
			await button(page.locator('dialog[open]'), zh ? '退出登录' : 'Sign out').click()
			await page.locator('input[autocomplete=username]').fill(second.credentials.username)
			await page.locator('#password').fill(second.credentials.password)
			await page.locator('button[type=submit]').click()
			await show()
			await expect(panel.locator('[data-dial-recent]')).toHaveCount(0)
			await expect(panel).not.toContainText(name)
			await close()
			assert.equal(await page.evaluate(() => performance.timeOrigin), origin)
		}
		assert.deepEqual(errors, [])
		measures.push({ width, height, language, tone, font, ...layout, docs, loads })
		console.log('PASS dial', width, height, language, tone, font, layout.diameter)
	} catch (e) {
		await capture('failed').catch(() => {})
		throw e
	} finally {
		await context.close()
	}
}

try {
	const use =
		group === 'cycles'
			? profiles.slice(0, 2)
			: group === 'desktop'
				? profiles.slice(0, 1)
				: group === 'phone'
					? profiles.slice(1, 3)
					: group === 'extended'
						? profiles.slice(3)
						: profiles.slice(0, 3)
	for (const item of use) await profile(item)
	await writeFile(join(folder, 'metrics.json'), JSON.stringify(measures, null, 2))
} finally {
	await browser.close()
}
