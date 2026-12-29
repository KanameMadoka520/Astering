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
const reports = []
const issues = []
const date = '2026-11-02'
const lastTitle = 'Final instrument check'
const penultimate = 'Read the pressure gauge'

async function login(context, language) {
	const signed = await context.request.post(origin + '/api/v2/login', {
		data: { username: 'reader', password },
	})
	assert.equal(signed.status(), 200)
	const { token } = await signed.json()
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

async function seed() {
	const context = await browser.newContext()
	try {
		const api = await login(context, 'en')
		const project = await api('/projects', { title: 'Calibration bench working schedule' })
		await api(`/projects/${project.id}/tasks/bulk`, {
			tasks: Array.from({ length: 10 }, (_, index) => {
				const ms = Date.UTC(2026, 10, 2, 1 + index)
				return {
					title: index === 9 ? lastTitle : index === 8 ? penultimate : 'Gauge inspection ' + (index + 1),
					start_date: new Date(ms).toISOString(),
					end_date: new Date(ms + 30 * 60_000).toISOString(),
				}
			}),
		})
		await api(`/projects/${project.id}/tasks`, {
			title: 'Timeline meter reading',
			start_date: '2026-11-23T01:00:00Z',
			end_date: '2026-11-23T02:00:00Z',
		})
		return project
	} finally {
		await context.close()
	}
}

function observe(name, criterion, measurements) {
	if (!criterion) issues.push({ name, measurements })
}

async function eventGeometry(row) {
	return row.evaluate((target) => {
		const list = target.closest('.agenda-list')
		const scroller = getComputedStyle(list).overflowY === 'auto' ? list : list.closest('.calendar-content')
		const heading = target.closest('section').querySelector('header')
		const title = target.querySelector('strong')
		const rect = target.getBoundingClientRect()
		const view = scroller.getBoundingClientRect()
		const label = heading.getBoundingClientRect()
		const overlap = Math.min(rect.bottom, label.bottom) - Math.max(rect.top, label.top)
		return {
			fullyExposed: rect.top >= view.top - 1 && rect.bottom <= view.bottom + 1 && overlap <= 1,
			titleFits: title.scrollWidth <= title.clientWidth + 1,
			covered: Math.max(0, overlap),
			sticky: getComputedStyle(heading).position === 'sticky',
			focused: document.activeElement === target,
			height: rect.height,
			headingHeight: label.height,
			available: scroller.clientHeight,
			top: Math.round(rect.top - view.top),
			scroll: scroller.scrollTop,
			hits: [1, rect.height / 2, rect.height - 1].map((dy) =>
				target.contains(document.elementFromPoint(rect.x + rect.width / 2, rect.y + dy)),
			),
		}
	})
}

async function journey(project, width, height, language) {
	const tag = `${width}-${height}-${language}`
	const context = await browser.newContext({
		viewport: { width, height },
		locale: language,
		timezoneId: 'Europe/Paris',
		hasTouch: true,
		serviceWorkers: 'block',
		reducedMotion: 'reduce',
	})
	const page = await context.newPage()
	const calls = { ranges: 0, writes: [], outside: [], errors: [] }
	page.on('request', (request) => {
		const url = new URL(request.url())
		if (['http:', 'https:'].includes(url.protocol) && url.origin !== origin) calls.outside.push(url.hostname)
		if (url.pathname === '/api/v2/tasks/calendar') calls.ranges++
		if (/^\/api\/v2\/(tasks|projects)(?:\/|$)/.test(url.pathname) && request.method() !== 'GET')
			calls.writes.push(request.method())
	})
	page.on('pageerror', (error) => calls.errors.push(error.name))
	const shot = (name) =>
		page.screenshot({ path: join(output, tag + '-' + name + '.png'), animations: 'disabled' })
	const afterPaint = () =>
		page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))))
	try {
		await login(context, language)
		await page.goto(`${origin}/calendar?view=agenda&date=${date}&project=${project.id}`)
		const group = page.locator(`.agenda-list [data-agenda-date="${date}"]`)
		await expect(group.locator('.event')).toHaveCount(10)
		await page.evaluate(() => document.fonts.ready)
		await page.evaluate(() => (document.documentElement.style.fontSize = '200%'))
		const last = group.getByRole('button', { name: new RegExp(lastTitle) })
		const earlier = group.getByRole('button', { name: new RegExp(penultimate) })
		await shot('start')
		const scrollArea = await last.evaluate((target, supportsWheel) => {
			const list = target.closest('.agenda-list')
			const scroller = getComputedStyle(list).overflowY === 'auto' ? list : list.closest('.calendar-content')
			const view = scroller.getBoundingClientRect()
			if (!supportsWheel) scroller.scrollTo({ top: scroller.scrollHeight, behavior: 'instant' })
			return { x: view.left + view.width / 2, y: view.top + view.height / 2, target: scroller.scrollHeight }
		}, engine !== 'firefox')
		if (engine !== 'firefox') {
			await page.mouse.move(scrollArea.x, scrollArea.y)
			await page.mouse.wheel(0, scrollArea.target)
		}
		await expect
			.poll(() =>
				last.evaluate((target) => {
					const list = target.closest('.agenda-list')
					const scroller =
						getComputedStyle(list).overflowY === 'auto' ? list : list.closest('.calendar-content')
					return Math.abs(scroller.scrollHeight - scroller.clientHeight - scroller.scrollTop)
				}),
			)
			.toBeLessThanOrEqual(1)
		await afterPaint()
		const atEnd = await eventGeometry(last)
		await shot('scrolled-last')
		observe(
			tag + ' scroll end obscures the latest event',
			atEnd.fullyExposed && atEnd.titleFits && atEnd.hits.every(Boolean),
			atEnd,
		)
		await earlier.focus()
		await page.keyboard.press('Tab')
		await expect(last).toBeFocused()
		await afterPaint()
		const forward = await eventGeometry(last)
		observe(tag + ' tab misses last event', forward.fullyExposed && forward.hits.every(Boolean), forward)
		await page.keyboard.press('Shift+Tab')
		await expect(earlier).toBeFocused()
		await afterPaint()
		const back = await eventGeometry(earlier)
		observe(tag + ' shift+tab misses preceding event', back.fullyExposed && back.hits.every(Boolean), back)
		await page.keyboard.press('Tab')
		await expect(last).toBeFocused()
		await afterPaint()
		const beforeDetails = await eventGeometry(last)
		const dialog = page.locator('dialog[open]')
		if (beforeDetails.hits[1]) await last.tap()
		else await page.keyboard.press('Enter')
		await expect(dialog.getByText(lastTitle, { exact: true }).first()).toBeVisible()
		await shot('last-details')
		await page.keyboard.press('Escape')
		await expect(dialog).toHaveCount(0)
		await afterPaint()
		const returned = await eventGeometry(last)
		await shot('return')
		observe(
			tag + ' coming back to the last event loses it',
			returned.focused && returned.fullyExposed && returned.hits.every(Boolean),
			returned,
		)
		observe(tag + ' coming back scrolls the agenda', Math.abs(returned.scroll - beforeDetails.scroll) <= 1, {
			returned,
			beforeDetails,
		})
		const picker = page.locator('.date-strip .unfold')
		const dates = page.locator('.date-strip [data-day]')
		await expect(dates).toHaveCount(7)
		await picker.press('Enter')
		await expect(picker).toHaveAttribute('aria-expanded', 'true')
		assert((await dates.count()) >= 28)
		await page.keyboard.press('Enter')
		await expect(picker).toBeFocused()
		await expect(dates).toHaveCount(7)
		assert.deepEqual(calls, { ranges: 1, writes: [], outside: [], errors: [] })
		reports.push({ tag, atEnd, forward, back, beforeDetails, returned, calls })
	} catch (error) {
		await shot('failure').catch(() => {})
		throw error
	} finally {
		await context.close()
	}
}

async function portrait(project, width, language) {
	const context = await browser.newContext({
		viewport: { width, height: 800 },
		locale: language,
		reducedMotion: 'reduce',
		serviceWorkers: 'block',
	})
	try {
		await login(context, language)
		const page = await context.newPage()
		const range = width === 390 ? `agenda&date=${date}` : 'week&days=14&date=2026-11-23'
		const title = width === 390 ? 'Gauge inspection 1' : 'Timeline meter reading'
		await page.goto(`${origin}/calendar?view=${range}&project=${project.id}`)
		await expect(page.getByText(title, { exact: true })).toBeVisible()
		await page.evaluate(() => document.fonts.ready)
		await page.evaluate(() => (document.documentElement.style.fontSize = '200%'))
		await page.screenshot({
			path: join(output, `${width}-200-${language}-portrait.png`),
			animations: 'disabled',
		})
		if (width === 390) {
			const groups = await page.locator('.period h1').evaluate((heading) => {
				const pieces = ['2026年', '11月']
				const walker = document.createTreeWalker(heading, NodeFilter.SHOW_TEXT)
				const nodes = []
				while (walker.nextNode()) nodes.push(walker.currentNode)
				return pieces.map((piece) => {
					const node = nodes.find((node) => node.data.includes(piece))
					if (!node) return { piece, lines: 0 }
					const range = document.createRange()
					const start = node.data.indexOf(piece)
					range.setStart(node, start)
					range.setEnd(node, start + piece.length)
					return { piece, lines: new Set([...range.getClientRects()].map((rect) => rect.y)).size }
				})
			})
			observe(
				'390 Chinese date units split across lines',
				groups.every((group) => group.lines === 1),
				groups,
			)
			reports.push({ tag: '390-200-zh-CN-heading', groups })
		} else {
			const event = page.getByRole('button', { name: /Timeline meter reading$/ })
			const spacing = await event.evaluate((button) => {
				const title = button.querySelector('b')
				const rail = document.querySelector('[data-voice-scroll="timeline"] .hours')
				const tick = [...rail.querySelectorAll('span')].find(
					(candidate) => candidate.textContent.trim() === '09:00',
				)
				const landmark = rail.getBoundingClientRect()
				const first = title.getBoundingClientRect()
				return {
					railGap: first.left - landmark.right,
					labelGap: first.left - tick.getBoundingClientRect().right,
				}
			})
			observe(
				'320 two-week label touches the hour rail',
				spacing.railGap >= 6 && spacing.labelGap >= 13,
				spacing,
			)
			reports.push({ tag: '320-200-en-two-weeks', spacing })
		}
	} finally {
		await context.close()
	}
}

try {
	const project = await seed()
	for (const [width, height, language] of [
		[568, 320, 'en'],
		[667, 320, 'en'],
		[667, 320, 'zh-CN'],
	])
		await journey(project, width, height, language)
	await portrait(project, 390, 'zh-CN')
	await portrait(project, 320, 'en')
	if (!record) assert.deepEqual(issues, [])
} finally {
	await writeFile(join(output, 'summary.json'), JSON.stringify({ engine, reports, issues }, null, 2))
	console.log(engine, reports.length, 'short agenda scenarios,', issues.length, 'findings')
	await browser.close()
}
