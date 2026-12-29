import assert from 'node:assert/strict'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { actor, button, expect, report, step, visit, witness } from './history-journey-fixture.mjs'

const output = process.env.HISTORY_EVIDENCE
const reports = []
const failures = []
const issues = []
const date = '2025-10-13'
const marker = 'Motion reading station'
const taskTitle = 'Check the pressure gauge'

async function seed({ json }) {
	const project = await json('/projects', { title: marker })
	await json(`/projects/${project.id}/tasks`, {
		title: taskTitle,
		description: '<p>Read the current gauge before calibration.</p>',
		start_date: date + 'T02:00:00Z',
		end_date: '2025-10-17T06:00:00Z',
	})
	await json(`/projects/${project.id}/tasks`, { title: 'Delivery check', due_date: '2025-10-18T04:00:00Z' })
	const views = (await json(`/projects/${project.id}`)).views
	const space = await json('/compass/spaces', { title: 'Motion atlas', theme: 'aurora' })
	for (const kind of ['memory', 'action']) {
		await json(`/compass/spaces/${space.id}/entries`, {
			kind,
			title: kind === 'memory' ? 'Observation' : 'Calibration action',
			content: '<p>Synthetic entry.</p>',
			theme: 'inherit',
			state: 'active',
		})
	}
	return { board: `/projects/${project.id}/${views.find((view) => view.view_kind === 'kanban').id}`, space }
}

const paint = (locator) =>
	locator.evaluate((node) => {
		const style = getComputedStyle(node)
		let background = style.backgroundColor
		for (
			let parent = node.parentElement;
			/^rgba\([^)]*,\s*0\)$/.test(background) && parent;
			parent = parent.parentElement
		)
			background = getComputedStyle(parent).backgroundColor
		const stroke = (width, kind, color) =>
			parseFloat(width) > 0 && kind !== 'none' && kind !== 'hidden' ? `${width} ${kind} ${color}` : ''
		return {
			color: style.color,
			background,
			border: ['Top', 'Right', 'Bottom', 'Left'].map((side) =>
				stroke(style[`border${side}Width`], style[`border${side}Style`], style[`border${side}Color`]),
			),
			outline: stroke(style.outlineWidth, style.outlineStyle, style.outlineColor),
			decoration:
				style.textDecorationLine === 'none'
					? ''
					: [style.textDecorationLine, style.textDecorationStyle, style.textDecorationThickness].join(' '),
			shadow: style.boxShadow,
		}
	})

const motion = (locator, pseudo) =>
	locator.evaluate((node, qualifier) => {
		const css = getComputedStyle(node, qualifier)
		return { animation: css.animationDuration, transition: css.transitionDuration }
	}, pseudo)
const animates = (value) =>
	Object.values(value).some((list) => list.split(',').some((time) => parseFloat(time) > 0))

function observe(name, pass, detail) {
	reports.push({ name, ...detail })
	if (!pass) issues.push({ name, ...detail })
}

async function journey(person, data, width) {
	const { page } = person
	const name = (label) => width + '-' + label
	const capture = async (label) => {
		await page.evaluate(() => document.fonts.ready)
		await page.screenshot({ path: join(output, name(label) + '.png'), animations: 'disabled' })
	}
	const media = async (forcedColors, reducedMotion = 'reduce', colorScheme = 'light') => {
		await page.emulateMedia({ forcedColors, reducedMotion, colorScheme })
		assert.equal(
			await page.evaluate(() => matchMedia('(forced-colors: active)').matches),
			forcedColors === 'active',
		)
		assert.equal(
			await page.evaluate(() => matchMedia('(prefers-reduced-motion: reduce)').matches),
			reducedMotion === 'reduce',
		)
	}
	const pair = async (label, active, inactive) => {
		await expect(active).toBeVisible()
		await expect(inactive).toBeVisible()
		await page.mouse.move(0, 0)
		await page.evaluate(() => document.activeElement?.blur())
		const selected = await paint(active)
		const other = await paint(inactive)
		observe(name(label), JSON.stringify(selected) !== JSON.stringify(other), { selected, other })
	}
	const focus = async (label, control) => {
		const resting = await paint(control)
		await page.keyboard.press('Tab')
		await control.focus()
		await expect(control).toBeFocused()
		const keyboard = await paint(control)
		const visible = await control.evaluate((node) => node.matches(':focus-visible'))
		observe(name(label), visible && Boolean(keyboard.outline) && keyboard.outline !== resting.outline, {
			resting,
			keyboard,
			visible,
		})
	}
	const glyph = async (label, control) => {
		await control.scrollIntoViewIfNeeded()
		await page.evaluate(() => document.fonts.ready)
		const sample = await control.evaluate((node) => {
			const text = Array.from(node.childNodes).find((child) => child.nodeType === 3 && child.data.trim())
			if (!text) throw new Error('Expected a directly rendered label')
			const range = new Range()
			range.setStart(text, text.data.length - text.data.trimStart().length)
			range.setEnd(text, text.data.trimEnd().length)
			const bounds = range.getBoundingClientRect()
			const control = node.getBoundingClientRect()
			return {
				x: bounds.x - control.x,
				y: bounds.y - control.y,
				width: bounds.width,
				height: bounds.height,
				ink: getComputedStyle(node).color.match(/\d+/g).slice(0, 3).map(Number),
			}
		})
		const png = await control.screenshot({ scale: 'css', animations: 'disabled' })
		const reading = await page.evaluate(
			async ({ pixels, sample }) => {
				const bitmap = await createImageBitmap(
					new Blob([Uint8Array.from(atob(pixels), (c) => c.charCodeAt(0))]),
				)
				const ctx = new OffscreenCanvas(bitmap.width, bitmap.height).getContext('2d')
				ctx.drawImage(bitmap, 0, 0)
				bitmap.close()
				const { x, y, width, height, ink } = sample
				const { data } = ctx.getImageData(
					Math.round(x),
					Math.round(y + height * 0.2),
					Math.round(width),
					Math.round(height * 0.6),
				)
				let solid = 0
				const shades = new Map()
				for (let offset = 0; offset < data.length; offset += 4) {
					if (ink.every((channel, index) => Math.abs(data[offset + index] - channel) <= 15)) {
						solid++
						continue
					}
					const shade = data.subarray(offset, offset + 3).join(',')
					shades.set(shade, (shades.get(shade) ?? 0) + 1)
				}
				const mostCommon = [...shades].sort((a, b) => b[1] - a[1])[0]?.[0]
				const luminance = (channels) => {
					const [r, g, b] = channels.map((channel) => {
						const c = channel / 255
						return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4
					})
					return 0.2126 * r + 0.7152 * g + 0.0722 * b
				}
				const inkLum = luminance(ink) + 0.05
				const fillLum = mostCommon ? luminance(mostCommon.split(',').map(Number)) + 0.05 : inkLum
				return {
					inkCoverage: Number((solid / (data.length / 4)).toFixed(3)),
					contrast: Number((Math.max(inkLum, fillLum) / Math.min(inkLum, fillLum)).toFixed(2)),
				}
			},
			{ pixels: png.toString('base64'), sample },
		)
		// A legible label needs both strokes and gaps. Chromium text backplates can
		// look like solid ink even when the computed foreground and background differ.
		observe(
			name(label),
			reading.inkCoverage > 0.03 && reading.inkCoverage < 0.8 && reading.contrast >= 4.5,
			reading,
		)
	}
	const run = async (label, fn) => {
		step(name(label))
		try {
			await media('active')
			await fn()
			report(name(label) + ' checked')
		} catch (error) {
			failures.push(name(label) + ': ' + error.message.split('\n')[0])
			console.error(name(label), error.message)
			await capture(label + '-failure').catch(() => {})
		}
	}

	await run('dashboard', async () => {
		const desk = page.locator('.desk')
		const ranges = desk.locator('.range[aria-pressed]')
		await visit(page, '/', ranges.first())
		await ranges.and(page.locator('[aria-pressed=false]')).first().click()
		await pair(
			'dashboard-range',
			ranges.and(page.locator('[aria-pressed=true]')),
			ranges.and(page.locator('[aria-pressed=false]')).first(),
		)
		await capture('dashboard-forced')
	})
	await run('dial', async () => {
		if (width < 700) await page.locator('.mast [data-open-navigation]').click()
		const opener = button(page, 'Workspace dial').filter({ visible: true }).last()
		await opener.click()
		const dial = page.locator('.wd')
		await expect(dial).toBeVisible()
		const current = dial.locator('.wd-blade[aria-checked=true] .wd-label')
		const other = dial.locator('.wd-blade[aria-checked=false] .wd-label').first()
		await pair('dial-sector', current, other)
		await capture('dial-forced')
		await page.keyboard.press('Escape')
	})
	await run('board', async () => {
		const card = page.locator('[data-card] [data-open]').filter({ hasText: taskTitle }).first()
		await visit(page, data.board, card)
		const stops = page.locator('.ba-stop')
		if ((await stops.count()) > 1) {
			await pair(
				'board-lane',
				stops.and(page.locator('[aria-current=true]')),
				stops.and(page.locator(':not([aria-current])')).first(),
			)
		}
		await capture('board-forced')
		await focus('board-card-focus', card)
		await capture('board-keyboard-forced')
		await media('none', 'no-preference')
		await card.click()
		const detail = page.locator('dialog.detail[open]')
		await expect(detail).toContainText('Read the current gauge')
		const animated = width < 600 ? detail.locator('.inside > header') : detail
		const pseudo = width < 600 ? '::before' : null
		const normal = await motion(animated, pseudo)
		await media('none')
		const reduced = await motion(animated, pseudo)
		await expect(detail).toContainText('Read the current gauge')
		await capture('board-detail-reduced')
		await media('none', 'no-preference')
		const restored = await motion(animated, pseudo)
		observe(name('board-detail-motion'), animates(normal) && !animates(reduced) && animates(restored), {
			normal,
			reduced,
			restored,
		})
	})
	await run('history', async () => {
		const history = page.locator('.history')
		await visit(
			page,
			'/projects/history?year=2025&q=' + encodeURIComponent(marker),
			history.locator('article').first(),
		)
		await pair(
			'history-tab',
			history.locator('nav a[aria-current]'),
			history.locator('nav a:not([aria-current])').first(),
		)
		await history.locator('.months button').filter({ hasText: /^Oct$/ }).click()
		await pair(
			'history-month',
			history.locator('.months [aria-pressed=true]'),
			history.locator('.months button').filter({ hasText: /^Sep$/ }),
		)
		const target = history.locator(`[data-day="${date}"]`)
		await target.press('Enter')
		await expect(target).toHaveAttribute('aria-pressed', 'true')
		const blank = history.locator('[data-day="2025-10-20"]')
		await pair('history-day', target, blank)
		const occupied = await paint(history.locator('[data-day="2025-10-14"]'))
		const unoccupied = await paint(blank)
		observe(
			name('history-occupied'),
			occupied.background !== unoccupied.background || occupied.border.join() !== unoccupied.border.join(),
			{ occupied, unoccupied },
		)
		const dueDay = history.locator('[data-day="2025-10-18"].due')
		const due = await dueDay.evaluate((node) => getComputedStyle(node, '::after').backgroundColor)
		const dueBackground = (await paint(dueDay)).background
		observe(name('history-due'), due !== dueBackground && due !== 'rgba(0, 0, 0, 0)', { due, dueBackground })
		const track = history.locator('.track').first()
		const bar = await paint(track.locator('.bar.elapsed').first())
		const background = await track.evaluate((node) => getComputedStyle(node, '::before').backgroundColor)
		observe(name('history-elapsed'), bar.background !== background || bar.border.some(Boolean), {
			bar,
			background,
		})
		await capture('history-forced')
		await glyph('history-month-glyph', history.locator('.months [aria-pressed=true]'))
		await track.screenshot({ path: join(output, name('history-track-forced') + '.png') })
		await media('active', 'reduce', 'dark')
		await pair(
			'history-month-dark',
			history.locator('.months [aria-pressed=true]'),
			history.locator('.months button').filter({ hasText: /^Sep$/ }),
		)
		await history.evaluate((node) => node.scrollIntoView({ block: 'start' }))
		await capture('history-forced-dark')
		await glyph('history-month-dark-glyph', history.locator('.months [aria-pressed=true]'))
		await media('none')
		await history.evaluate((node) => node.scrollIntoView({ block: 'start' }))
		await capture('history-standard')
		await track.screenshot({ path: join(output, name('history-track-standard') + '.png') })
	})
	await run('calendar', async () => {
		await visit(page, '/calendar?view=week&date=' + date, page.locator('.cal-controls'))
		const toolbar = page.locator('.cal-controls .switches button')
		if (await toolbar.count())
			await pair(
				'calendar-view',
				toolbar.and(page.locator('[aria-pressed=true]')),
				toolbar.and(page.locator('[aria-pressed=false]')).first(),
			)
		else await expect(page.getByRole('combobox', { name: 'View', exact: true })).toHaveValue('week')
		const day = page.locator('button.heading')
		await pair(
			'calendar-day',
			day.and(page.locator('[aria-pressed=true]')),
			day.and(page.locator('[aria-pressed=false]')).first(),
		)
		await capture('calendar-forced')
		await glyph('calendar-day-glyph', day.and(page.locator('[aria-pressed=true]')).locator('b'))
		if (width < 700) await page.locator('.mast [data-open-navigation]').click()
		const navigation = page.locator(width < 700 ? '#mobile-menu nav' : 'nav')
		await pair(
			'navigation-current',
			navigation.locator('a[href="/calendar"][aria-current="page"]:visible').first(),
			navigation.locator('a[href="/tasks/by/upcoming"]:visible').first(),
		)
		await capture('navigation-forced')
		await glyph(
			'navigation-glyph',
			navigation.locator('a[href="/calendar"][aria-current="page"]:visible').first(),
		)
		if (width < 700) await page.keyboard.press('Escape')
	})
	await run('compass', async () => {
		const instrument = page.locator('.instrument')
		const launch = page.locator('.poster .launch')
		await visit(page, `/compass/spaces/${data.space.id}`, launch)
		await launch.click()
		await expect(instrument.locator('.still')).toBeVisible()
		const choices = instrument.locator('.selectors button')
		await choices.filter({ hasText: /Memory/ }).click()
		await expect(instrument.locator('.preview strong')).toHaveText('Observation')
		await pair(
			'compass-category',
			choices.and(page.locator('[aria-pressed=true]')),
			choices.and(page.locator('[aria-pressed=false]')).first(),
		)
		await capture('compass-forced')
	})
	await run('voice', async () => {
		await visit(page, '/', page.locator('.desk'))
		await media('none', 'no-preference')
		await page.evaluate(() => {
			document.documentElement.dataset.voiceAnimations = '0'
			document.addEventListener('animationstart', (event) => {
				if (event.target.matches('dialog.voice-unit') && event.animationName === 'v-open') {
					const html = document.documentElement
					html.dataset.voiceAnimations = String(Number(html.dataset.voiceAnimations) + 1)
				}
			})
		})
		const launcher = button(page, 'Voice control')
		const playCount = () => page.locator('html').getAttribute('data-voice-animations').then(Number)
		await launcher.click()
		const panel = page.locator('dialog.voice-unit[open]')
		await expect(panel).toBeVisible()
		await expect.poll(playCount).toBeGreaterThan(0)
		await button(panel, 'Voice settings').click()
		const modes = panel.locator('.v-mode button')
		await modes.and(page.locator('[aria-pressed=false]')).first().click()
		const selected = await modes.and(page.locator('[aria-pressed=true]')).textContent()
		const normal = await playCount()
		await media('active')
		await expect(modes.and(page.locator('[aria-pressed=true]'))).toHaveText(selected.trim())
		await pair(
			'voice-mode',
			modes.and(page.locator('[aria-pressed=true]')),
			modes.and(page.locator('[aria-pressed=false]')).first(),
		)
		await capture('voice-forced')
		await glyph('voice-mode-glyph', modes.and(page.locator('[aria-pressed=true]')))
		await page.keyboard.press('Escape')
		await expect(panel).toHaveCount(0)
		await launcher.click()
		await expect(panel).toBeVisible()
		const running = await panel.evaluate(
			(node) =>
				new Promise((resolve) =>
					requestAnimationFrame(() => requestAnimationFrame(() => resolve(node.getAnimations().length))),
				),
		)
		const reduced = (await playCount()) - normal
		observe(name('voice-panel-motion'), reduced === 0 && running === 0, { normal, reduced, running })
	})
}

await witness(async () => {
	const setup = await actor('mapper')
	const data = await seed(setup)
	await setup.context.close()
	try {
		for (const width of process.env.MOTION_WIDTH ? [Number(process.env.MOTION_WIDTH)] : [390, 1366]) {
			const person = await actor('mapper', { width })
			try {
				await person.page.setViewportSize({ width, height: width === 390 ? 844 : 900 })
				await journey(person, data, width)
			} finally {
				await person.context.close()
			}
		}
		assert.deepEqual(failures, [])
		if (process.env.MOTION_RECORD !== '1') assert.deepEqual(issues, [])
	} finally {
		await writeFile(join(output, 'summary.json'), JSON.stringify({ failures, issues, reports }, null, 2))
		report(
			`${reports.length} measurements · ${issues.length} visual issues · ${failures.length} scenario failures`,
		)
	}
})
