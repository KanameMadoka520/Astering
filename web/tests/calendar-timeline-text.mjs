import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { chromium, expect, firefox, webkit } from '@playwright/test'

const { origin, password, output, record } = JSON.parse(readFileSync(0, 'utf8'))
const engine = process.env.ENGINE
assert.match(origin, /^http:\/\/127\.0\.0\.1:[1-9]\d+$/)
assert(!process.env.DATABASE_URL)
const browser = await { chromium, firefox, webkit }[engine].launch({
	executablePath: process.env.BROWSER_PATH,
})
const results = []
const issues = []
const start = '2026-11-23'
const fixedTime = '2026-11-23T00:15:00Z'
const longTitle = 'Long inspection of the laboratory ventilation controls'
const times = [
	['Midnight intake', 0, 0, 7, '00:00', '00:07'],
	['Pump reset', 5, 0, 1, '05:00', '05:01'],
	['Noon alignment', 12, 0, 5, '12:00', '12:05'],
]
const concurrent = [
	'Alpha laboratory circulation isolation valve',
	'Bravo valve',
	'Charlie valve',
	'Delta valve',
]
const appointment = (day, title, hour, minute, duration) => {
	const stamp = Date.UTC(2026, 10, day, hour - 8, minute)
	return {
		title,
		start_date: new Date(stamp).toISOString(),
		end_date: new Date(stamp + duration * 60_000).toISOString(),
	}
}

async function login(context, language) {
	const loggedIn = await context.request.post(origin + '/api/v2/login', {
		data: { username: 'reader', password },
	})
	assert.equal(loggedIn.status(), 200)
	const { token } = await loggedIn.json()
	async function api(path, data, method = 'POST', statuses = [201]) {
		const reply = await context.request.fetch(origin + '/api/v2' + path, {
			method,
			data,
			headers: { authorization: 'Bearer ' + token },
			maxRedirects: 0,
		})
		assert(statuses.includes(reply.status()), path + ' · ' + reply.status())
		if (reply.status() !== 304) return reply.json()
	}
	await api(
		'/user/settings/general',
		{ timezone: 'Asia/Shanghai', language, week_start: 1 },
		'PATCH',
		[200, 304],
	)
	return api
}

async function fixture() {
	const context = await browser.newContext()
	try {
		const api = await login(context, 'en')
		const project = await api('/projects', { title: 'Field schedule readability check' })
		await api(`/projects/${project.id}/tasks/bulk`, {
			tasks: [
				...times.map(([title, hour, minute, duration]) => appointment(23, title, hour, minute, duration)),
				appointment(23, 'Timeline meter reading', 9, 0, 60),
				appointment(23, longTitle, 14, 30, 210),
				appointment(24, 'Tuesday meter reading', 9, 0, 60),
				...concurrent.map((title, index) => appointment(25, title, 11, index, 5)),
			],
		})
		return project
	} finally {
		await context.close()
	}
}

function observe(name, criterion, measurements) {
	if (!criterion) issues.push({ name, measurements })
}

async function position(card) {
	await card.evaluate((node) => {
		const viewport = node.closest('[data-voice-scroll="timeline"]')
		const head = viewport.querySelector('.heads')
		const area = viewport.getBoundingClientRect()
		const target = node.getBoundingClientRect()
		const visible = viewport.clientHeight - head.clientHeight
		viewport.scrollTop +=
			target.top - area.top - head.clientHeight - Math.max(2, (visible - target.height) / 2)
	})
}

async function bounds(card) {
	return card.evaluate((node) => {
		const viewport = node.closest('[data-voice-scroll="timeline"]')
		const area = viewport.getBoundingClientRect()
		const head = viewport.querySelector('.heads').getBoundingClientRect()
		const hour = viewport.querySelector('.hours').getBoundingClientRect()
		const frame = node.getBoundingClientRect()
		return {
			left: viewport.scrollLeft,
			width: frame.width,
			height: frame.height,
			viewportWidth: viewport.clientWidth,
			timeBudget: frame.top - head.bottom,
			parts: ['b', 'small'].map((selector) => {
				const element = node.querySelector(selector)
				const box = element.getBoundingClientRect()
				const range = document.createRange()
				range.selectNodeContents(element)
				const fragments = Array.from(range.getClientRects()).filter((rect) => rect.width && rect.height)
				const last = fragments.at(-1)
				return {
					selector,
					text: element.textContent.trim(),
					leftGap: box.left - hour.right,
					rightGap: area.left + viewport.clientLeft + viewport.clientWidth - box.right,
					bottomGap: Math.min(frame.bottom, area.bottom) - box.bottom,
					firstGlyphGap: (fragments[0]?.left ?? -100) - hour.right,
					firstGlyphTop: (fragments[0]?.top ?? -100) - Math.max(head.bottom, frame.top),
					lastTimePixel: Math.max(...fragments.map((rect) => rect.right)) - box.right,
					lastLineFits: !!last && last.bottom <= box.bottom + 1 && last.right <= box.right + 1,
					height: box.height,
					line: parseFloat(getComputedStyle(element).lineHeight),
					lineClamp: getComputedStyle(element).webkitLineClamp,
					ellipsis: getComputedStyle(element).textOverflow,
				}
			}),
		}
	})
}

async function panTo(page, viewport, target) {
	if (engine === 'firefox') {
		await viewport.evaluate((node, next) => node.scrollTo({ left: next, behavior: 'instant' }), target)
	} else {
		const area = await viewport.boundingBox()
		await page.mouse.move(area.x + area.width / 2, area.y + area.height / 2)
		await page.mouse.wheel(target - (await viewport.evaluate((node) => node.scrollLeft)), 0)
	}
	await expect.poll(() => viewport.evaluate((node) => Math.round(node.scrollLeft))).toBe(Math.round(target))
}

function visibleText(tag, metrics) {
	const [title, time] = metrics.parts
	for (const part of [title, time])
		observe(
			tag + ' · ' + part.selector,
			part.leftGap >= 0 &&
				part.rightGap >= -1 &&
				part.bottomGap >= -1 &&
				part.firstGlyphGap >= 0 &&
				part.firstGlyphTop >= -1 &&
				part.height + 1 >= part.line,
			part,
		)
	observe(tag + ' · full time', time.lastTimePixel <= 1, time)
	observe(
		tag + ' · title overflow appearance',
		title.ellipsis === 'ellipsis' || parseInt(title.lineClamp) >= 1,
		title,
	)
}

async function journey(project, width, scale, language, days) {
	const tag = `${width}-${scale}-${days}`
	const context = await browser.newContext({
		viewport: { width, height: width < 500 ? 820 : 1000 },
		locale: language,
		hasTouch: width < 500,
		timezoneId: 'Europe/Paris',
		reducedMotion: 'reduce',
		serviceWorkers: 'block',
	})
	const page = await context.newPage()
	const shots = (name) =>
		page.screenshot({ path: join(output, `${tag}-${name}.png`), animations: 'disabled' })
	const calls = { ranges: 0, writes: [], outside: [], errors: [] }
	page.on('request', (request) => {
		const url = new URL(request.url())
		if (['http:', 'https:'].includes(url.protocol) && url.origin !== origin) calls.outside.push(url.hostname)
		if (url.pathname === '/api/v2/tasks/calendar') calls.ranges++
		if (/^\/api\/v2\/(tasks|projects)(?:\/|$)/.test(url.pathname) && request.method() !== 'GET')
			calls.writes.push(request.method())
	})
	page.on('pageerror', (error) => calls.errors.push(error.name))
	try {
		await login(context, language)
		await page.clock.setFixedTime(new Date(fixedTime))
		await page.goto(`${origin}/calendar?view=week&days=${days}&date=${start}&project=${project.id}`)
		const viewport = page.locator('[data-voice-scroll="timeline"]')
		const find = (title) => viewport.getByRole('button', { name: new RegExp(title + '$') })
		const meter = find('Timeline meter reading')
		await expect(meter).toHaveCount(1)
		await expect(viewport.locator('.axis')).toHaveCount(days)
		await page.evaluate(() => document.fonts.ready)
		await page.evaluate((scale) => (document.documentElement.style.fontSize = scale + '%'), scale)
		await expect(viewport.locator('.axis.today')).toHaveCount(1)
		// Wait for the gutter to match the measured root font before saving positions.
		await expect
			.poll(() => viewport.locator('.hours').evaluate((node) => node.clientWidth))
			.toBeGreaterThanOrEqual((3 * 16 * scale) / 100 - 1)
		const left = await viewport.evaluate((node) => node.scrollLeft)
		const geometry = {}
		for (const title of [...times.map((row) => row[0]), 'Timeline meter reading', longTitle]) {
			const item = find(title)
			await expect(item).toHaveCount(1)
			await position(item)
			const info = await bounds(item)
			const expected = times.find((row) => row[0] === title)
			if (expected) for (const time of expected.slice(4)) assert(info.parts[1].text.includes(time))
			visibleText(tag + ' · ' + title, info)
			if (width === 390 && title === longTitle)
				observe(
					tag + ' · long title fits the available card height',
					info.parts[0].lastLineFits,
					info.parts[0],
				)
			geometry[title] = info
			await shots(title.toLowerCase().replace(/ +/g, '-'))
		}
		let panned
		if (width === 320) {
			await position(meter)
			const initial = await bounds(meter)
			await panTo(page, viewport, left + 18)
			const offset = await bounds(meter)
			visibleText(tag + ' · after horizontal pan', offset)
			assert.equal(offset.width, initial.width)
			assert.equal(offset.height, initial.height)
			await shots('partial-pan')
			const rect = await meter.boundingBox()
			await page.touchscreen.tap(rect.x + rect.width / 2, rect.y + rect.height / 2)
			const details = page.locator('dialog[open]')
			await expect(details.getByText('Timeline meter reading', { exact: true }).first()).toBeVisible()
			await page.keyboard.press('Escape')
			await expect(details).toHaveCount(0)
			assert.equal(await viewport.evaluate((node) => node.scrollLeft), left + 18)
			const col = await viewport
				.locator('.axis')
				.first()
				.evaluate((node) => node.getBoundingClientRect().width)
			await panTo(page, viewport, left + col)
			const next = find('Tuesday meter reading')
			const secondDay = await bounds(next)
			visibleText(tag + ' · next day after pan', secondDay)
			await shots('next-day-pan')
			const anchor = await viewport.evaluate((node) => {
				const axis = node.querySelector('.axis')
				return (
					(node.scrollTop + (node.clientHeight - node.querySelector('.heads').clientHeight) / 2) /
					axis.clientHeight
				)
			})
			const display = page.getByRole('button', { name: 'Display settings', exact: true })
			await display.tap()
			const zoom = page.getByRole('dialog').getByRole('slider', { name: /Time scale/ })
			await zoom.press('ArrowRight')
			await expect(page).toHaveURL(/[?&]zoom=105(?:&|$)/)
			await page.keyboard.press('Escape')
			const zoomed = await viewport.evaluate((node) => {
				const axis = node.querySelector('.axis')
				return {
					center:
						(node.scrollTop + (node.clientHeight - node.querySelector('.heads').clientHeight) / 2) /
						axis.clientHeight,
					left: node.scrollLeft,
				}
			})
			observe(tag + ' · day anchor kept when zoomed', Math.abs(zoomed.left - (left + col)) <= 1, zoomed)
			observe(tag + ' · time anchor kept when zoomed', Math.abs(anchor - zoomed.center) <= 0.015, {
				anchor,
				zoomed,
			})
			panned = { initial, offset, secondDay, anchor, zoomed }
		}
		let overlap
		{
			const axis = viewport.locator('[data-timeline-date="2026-11-25"]')
			const collapsed = axis.locator('.overflow')
			const cards = axis.locator('.event')
			if (width < 500) {
				const col = await axis.evaluate((node) => node.getBoundingClientRect().width)
				await panTo(page, viewport, 2 * col + (width === 320 ? 18 : 0))
			}
			await position(collapsed)
			const groupedLabel = await bounds(collapsed)
			visibleText(tag + ' · dense group label', groupedLabel)
			const rects = await axis.locator('.event, .overflow').evaluateAll((buttons) =>
				buttons.map((button) => {
					const r = button.getBoundingClientRect()
					return {
						left: r.left,
						right: r.right,
						top: r.top,
						bottom: r.bottom,
						wide: button.classList.contains('wide'),
					}
				}),
			)
			const nonOverlapping = rects.every((a, index) =>
				rects
					.slice(index + 1)
					.every((b) => a.right <= b.left || b.right <= a.left || a.bottom <= b.top || b.bottom <= a.top),
			)
			assert(nonOverlapping)
			if (width >= 1440) {
				assert(rects.every((rect) => !rect.wide))
				assert(rects.length >= 2)
				for (const card of await cards.all()) visibleText(tag + ' · parallel event label', await bounds(card))
			}
			await expect(collapsed).toHaveCount(1)
			const groupedCount = Number((await collapsed.getAttribute('aria-label')).match(/\d+$/)[0])
			assert.equal((await cards.count()) + groupedCount, concurrent.length)
			await shots('overlap')
			if (width < 500) await collapsed.tap()
			else await collapsed.click()
			const dialog = page.locator('dialog[open]')
			await expect(dialog).toBeVisible()
			const all = dialog.getByRole('button', {
				name: language === 'zh-CN' ? '查看当天全部安排' : 'Show full day',
				exact: true,
			})
			if (await all.isVisible()) await all.click()
			for (const title of concurrent) await expect(dialog.getByText(title, { exact: true })).toBeVisible()
			await page.keyboard.press('Escape')
			await expect(dialog).toHaveCount(0)
			overlap = { groupedCount, rects, groupedLabel }
		}
		assert.deepEqual(calls, { ranges: 1, writes: [], outside: [], errors: [] })
		results.push({ tag, geometry, panned, overlap, calls })
	} catch (error) {
		await shots('failure').catch(() => {})
		throw error
	} finally {
		await context.close()
	}
}

try {
	const project = await fixture()
	for (const [width, scale, language, days] of [
		[320, 200, 'en', 14],
		[390, 200, 'zh-CN', 7],
		[2048, 100, 'en', 7],
	])
		await journey(project, width, scale, language, days)
	if (!record) assert.deepEqual(issues, [])
} finally {
	await writeFile(join(output, 'summary.json'), JSON.stringify({ engine, results, issues }, null, 2))
	console.log(engine, results.length, 'timeline text scenarios,', issues.length, 'findings')
	await browser.close()
}
