import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { chromium, expect, firefox, webkit } from '@playwright/test'
import { calendarTaskReturn } from './calendar-agenda-task-return.mjs'
import { calendarTaskShare } from './calendar-agenda-task-share.mjs'

const { origin, password, output, record, taskReturn, taskShare } = JSON.parse(readFileSync(0, 'utf8'))
const engine = process.env.ENGINE
assert.match(origin, /^http:\/\/127\.0\.0\.1:[1-9]\d+$/)
assert(!process.env.DATABASE_URL)
const first = '2026-11-02'
const dense = '2026-11-07'
const next = '2026-11-08'
const issues = []
const reports = []
const browser = await { chromium, firefox, webkit }[engine].launch({
	executablePath: process.env.BROWSER_PATH,
})

async function login(context, language, timezone = 'UTC') {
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
	await api('/user/settings/general', { timezone, language, week_start: 1 }, 'PATCH', [200, 304])
	return api
}

async function seed() {
	const context = await browser.newContext()
	try {
		const api = await login(context, 'en')
		const project = await api('/projects', { title: 'Calendar signal and instrument booking' })
		const fixtures = Array.from({ length: 500 }, (_, index) => {
			const start = Date.UTC(2026, 10, 2 + Math.floor(index / 80), 6, (index % 80) * 10)
			return {
				title: `Instrument shift ${index + 1}`,
				start_date: new Date(start).toISOString(),
				end_date: new Date(start + 30 * 60_000).toISOString(),
			}
		})
		for (let index = 0; index < fixtures.length; index += 100)
			await api(`/projects/${project.id}/tasks/bulk`, { tasks: fixtures.slice(index, index + 100) })
		await api(`/projects/${project.id}/tasks`, {
			title: 'Clock rollback shift',
			start_date: '2026-11-01T05:30:00Z',
			end_date: '2026-11-01T07:30:00Z',
		})
		return project
	} finally {
		await context.close()
	}
}

function watch(page) {
	const calls = { ranges: 0, writes: [], outside: [], errors: [] }
	page.on('request', (request) => {
		const url = new URL(request.url())
		if (['http:', 'https:'].includes(url.protocol) && url.origin !== origin) calls.outside.push(url.hostname)
		if (url.pathname === '/api/v2/tasks/calendar') calls.ranges++
		if (/^\/api\/v2\/(projects\/\d+\/tasks|tasks\/\d+)$/.test(url.pathname) && request.method() !== 'GET')
			calls.writes.push(request.method())
	})
	page.on('pageerror', (error) => calls.errors.push(error.name))
	return calls
}

function anchor(project, date) {
	const url = new URL('/calendar', origin)
	url.search = new URLSearchParams({ view: 'agenda', date, project: project.id })
	return url.href
}

const section = (page, date) => page.locator(`.agenda-list [data-agenda-date="${date}"]`)
const screenshot = (page, name) =>
	page.screenshot({ path: join(output, name + '.png'), animations: 'disabled' })
const shift = (group, id) => group.getByRole('button', { name: new RegExp(`Instrument shift ${id}\\b`) })

async function contextAt(row) {
	return row.evaluate((target) => {
		const list = target.closest('.agenda-list')
		const scroller = getComputedStyle(list).overflowY === 'auto' ? list : list.closest('.calendar-content')
		const group = target.closest('section')
		const heading = group.querySelector('header')
		const crop = scroller.getBoundingClientRect()
		const h = heading.getBoundingClientRect()
		const r = target.getBoundingClientRect()
		return {
			date: group.dataset.agendaDate,
			contextVisible: h.top >= crop.top - 1 && h.bottom <= crop.bottom + 1,
			focusedVisible:
				r.top >= crop.top - 1 &&
				r.bottom <= crop.bottom + 1 &&
				(h.right <= r.left + 1 || r.top >= h.bottom - 1),
			focused: document.activeElement === target,
			scroll: scroller.scrollTop,
			clearance: Math.round(r.top - h.bottom),
			topGap: Math.round(h.top - crop.top),
		}
	})
}

const afterPaint = (page) =>
	page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))))

function observe(name, criterion, data) {
	if (!criterion) issues.push({ name, data })
}

async function journey(project, width, height, language, scale) {
	const tag = `${width}-${scale}`
	const context = await browser.newContext({
		viewport: { width, height },
		locale: language,
		timezoneId: 'Europe/Paris',
		hasTouch: width < 768,
		serviceWorkers: 'block',
		reducedMotion: 'reduce',
	})
	const page = await context.newPage()
	const calls = watch(page)
	let delayedReads = 0
	try {
		await login(context, language)
		if (width === 390)
			await page.route('**/api/v2/tasks/calendar?*', async (route) => {
				delayedReads++
				await new Promise((resolve) => setTimeout(resolve, 350))
				await route.continue()
			})
		await page.goto(anchor(project, first))
		const day = section(page, dense)
		const adjacent = section(page, next)
		await expect(day.locator('.event')).toHaveCount(40)
		await expect(adjacent.locator('.event')).toHaveCount(20)
		await page.evaluate(() => document.fonts.ready)
		await page.evaluate((scale) => (document.documentElement.style.fontSize = scale + '%'), scale)
		const reads = calls.ranges
		assert.equal(reads, 1)
		await expect(day.locator('header time')).toHaveAttribute('datetime', dense)
		await day.locator('.more').press('Enter')
		await expect(day.locator('.event')).toHaveCount(80)
		await day.evaluate((group) => group.scrollIntoView({ block: 'start' }))
		await screenshot(page, tag + '-ruler')
		const target = shift(day, 435)
		await target.evaluate((row) => row.scrollIntoView({ block: 'center' }))
		const middle = await contextAt(target)
		observe(tag + ' date missing midway through a long day', middle.contextVisible, middle)
		if (width < 500 && middle.contextVisible)
			observe(tag + ' a clipped row above the date', Math.abs(middle.topGap) <= 1, middle)
		await screenshot(page, tag + '-within-day')
		const timeLabels = await day.locator('.ruler-labels span').allTextContents()
		observe(
			tag + ' normal-day quarter marks',
			timeLabels.join(',') === '00:00,06:00,12:00,18:00,00:00',
			timeLabels,
		)
		if (timeLabels.length) {
			const labels = await day.locator('.ruler-labels span').evaluateAll((marks) => {
				const visible = marks.filter((mark) => mark.getClientRects().length > 0)
				const boxes = visible.map((mark) => mark.getBoundingClientRect())
				return {
					times: visible.map((mark) => mark.textContent),
					overlaps: boxes.some((box, index) => index > 0 && boxes[index - 1].right > box.left + 1),
				}
			})
			const expected = width === 320 ? ['00:00', '12:00', '00:00'] : timeLabels
			observe(
				tag + ' readable ruler labels',
				!labels.overlaps && labels.times.join(',') === expected.join(','),
				labels,
			)
		}
		const band = await day
			.locator('.ruler i')
			.evaluateAll((marks) =>
				marks.map((mark) => [parseFloat(mark.style.left), parseFloat(mark.style.width)]),
			)
		assert.equal(band.length, 1)
		assert.equal(band[0][0], 25)
		assert.ok(Math.abs(band[0][1] - (100 * 820) / 1440) < 0.001)

		// Simulate tabbing backward to a row that was partly behind the sticky date.
		await target.evaluate((row) => row.scrollIntoView({ block: 'start' }))
		await shift(day, 436).evaluate((row) => row.focus({ preventScroll: true }))
		await page.keyboard.press('Shift+Tab')
		await expect(target).toBeFocused()
		await afterPaint(page)
		const backward = await contextAt(target)
		observe(tag + ' backwards focus covered by date', backward.focusedVisible, backward)
		await page.keyboard.press('Tab')
		await afterPaint(page)
		const forward = await contextAt(shift(day, 436))
		observe(tag + ' forward focus covered by date', forward.focused && forward.focusedVisible, forward)
		await screenshot(page, tag + '-keyboard-focus')
		if (width === 390) {
			await page.evaluate(() => (document.documentElement.style.fontSize = '175%'))
			await page.keyboard.press('Shift+Tab')
			await afterPaint(page)
			const enlarged = await contextAt(target)
			observe(
				tag + ' focus covered after live text resize',
				enlarged.focused && enlarged.focusedVisible,
				enlarged,
			)
			await screenshot(page, tag + '-keyboard-enlarged')
			await page.evaluate(() => (document.documentElement.style.fontSize = '100%'))
		}
		assert.equal(calls.ranges, reads)

		const nextRow = shift(adjacent, 485)
		await nextRow.evaluate((row) => row.scrollIntoView({ block: 'center' }))
		const boundary = await contextAt(nextRow)
		observe(
			tag + ' next day did not replace outgoing date',
			boundary.contextVisible && boundary.date === next,
			boundary,
		)
		await screenshot(page, tag + '-next-day')
		const create = adjacent.locator('header button')
		await create.press('Enter')
		const form = page.locator('dialog[open]')
		await expect(form.locator('input[type=datetime-local]').first()).toHaveValue(/^2026-11-08T/)
		await page.keyboard.press('Escape')
		await expect(form).toHaveCount(0)
		await expect(create).toBeFocused()
		assert.equal(calls.ranges, reads)

		await nextRow.evaluate((row) => row.scrollIntoView({ block: 'center' }))
		await nextRow.focus()
		await afterPaint(page)
		const beforeDetails = await contextAt(nextRow)
		await nextRow.press('Enter')
		await expect(
			page.locator('dialog[open]').getByText('Instrument shift 485', { exact: true }).first(),
		).toBeVisible()
		await page.keyboard.press('Escape')
		await expect(page.locator('dialog[open]')).toHaveCount(0)
		await afterPaint(page)
		const afterDetails = await contextAt(nextRow)
		observe(tag + ' scroll changed on return from details', afterDetails.scroll === beforeDetails.scroll, {
			before: beforeDetails.scroll,
			after: afterDetails.scroll,
		})
		await page.locator(`.date-strip [data-day="${next}"]`).press('Enter')
		await expect(page).toHaveURL((url) => url.searchParams.get('selected') === next)
		const pickerRevealedDate = await expect(adjacent.locator('header'))
			.toBeInViewport({ timeout: 1000 })
			.then(
				() => true,
				() => false,
			)
		observe(tag + ' keyboard picker did not reveal the date', pickerRevealedDate, await contextAt(nextRow))
		assert.equal(calls.ranges, reads)
		assert.equal(delayedReads, width === 390 ? 1 : 0)
		assert.deepEqual({ ...calls, ranges: 0 }, { ranges: 0, errors: [], outside: [], writes: [] })
		assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
		reports.push({
			tag,
			middle,
			backward,
			forward,
			boundary,
			timeLabels,
			beforeDetails,
			afterDetails,
			ranges: reads,
			delayedReads,
		})
	} catch (error) {
		await screenshot(page, tag + '-failure').catch(() => {})
		throw error
	} finally {
		await context.close()
	}
}

async function changedClock(project) {
	const context = await browser.newContext({
		viewport: { width: 1366, height: 900 },
		timezoneId: 'Europe/Paris',
	})
	try {
		const page = await context.newPage()
		await login(context, 'en', 'America/New_York')
		const date = '2026-11-01'
		await page.goto(anchor(project, date))
		const group = section(page, date)
		await expect(group.getByText('Clock rollback shift', { exact: true })).toBeVisible()
		const labels = await group.locator('.ruler-labels span').allTextContents()
		observe('25-hour day quarter marks', labels.join(',') === '00:00,05:15,11:30,17:45,00:00', labels)
		const bands = await group
			.locator('.ruler i')
			.evaluateAll((marks) => marks.map((mark) => [mark.style.left, mark.style.width]))
		assert.deepEqual(bands, [['6%', '8%']])
		reports.push({ clockChange: date, labels })
		await screenshot(page, '1366-fall-clock')
	} finally {
		await context.close()
	}
}

try {
	if (taskReturn)
		reports.push(await calendarTaskReturn({ browser, engine, login, origin, screenshot, watch }))
	else if (taskShare)
		reports.push(...(await calendarTaskShare({ browser, engine, login, origin, screenshot, watch })))
	else {
		const project = await seed()
		for (const [width, height, language, scale] of [
			[1366, 900, 'en', 100],
			[390, 844, 'zh-CN', 100],
			[320, 844, 'en', 200],
			[667, 320, 'en', 100],
		])
			await journey(project, width, height, language, scale)
		await changedClock(project)
		if (!record) assert.deepEqual(issues, [])
	}
} finally {
	await writeFile(join(output, 'summary.json'), JSON.stringify({ engine, reports, issues }, null, 2))
	console.log(engine, reports.length, 'agenda scenarios,', issues.length, 'findings')
	await browser.close()
}
