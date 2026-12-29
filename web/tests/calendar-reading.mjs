import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { chromium, expect, firefox, webkit } from '@playwright/test'

const { origin, password, output, mode } = JSON.parse(readFileSync(0, 'utf8'))
const engine = process.env.ENGINE
assert.match(origin, /^http:\/\/127\.0\.0\.1:[1-9]\d+$/)
assert(!process.env.DATABASE_URL)
const day = '2026-11-04'
const first = '2026-11-03'
const last = '2026-11-05'
const shifted = '2026-11-01'
const at = (date, clock, offset = '-05:00') => new Date(`${date}T${clock}:00${offset}`).toISOString()
const long = '监测仪器校准与交接记录 North Atlantic instrumentation check and handoff '
const issues = []
const reports = []

async function seed(context) {
	const login = await context.request.post(origin + '/api/v2/login', {
		data: { username: 'reader', password },
	})
	assert.equal(login.status(), 200)
	const { token } = await login.json()
	async function api(path, data, method = 'POST', status = 201) {
		const reply = await context.request.fetch(origin + '/api/v2' + path, {
			method,
			data,
			headers: { authorization: 'Bearer ' + token },
			maxRedirects: 0,
		})
		assert.equal(reply.status(), status, path)
		return reply.json()
	}
	await api(
		'/user/settings/general',
		{ timezone: 'America/New_York', language: 'en', week_start: 1 },
		'PATCH',
		200,
	)
	const project = await api('/projects', { title: 'Calendar reading trials for instrument technicians' })
	const task = (title, fields) => api(`/projects/${project.id}/tasks`, { title, ...fields })
	const range = (title, date, start, end) =>
		task(title, { start_date: at(date, start), end_date: at(date, end) })
	const deadline = (title, date, time) => task(title, { due_date: at(date, time) })
	const events = [
		{
			date: day,
			task: await deadline(long + 'midnight reading', day, '00:00'),
			times: ['00:00'],
			kind: 'due',
		},
		{
			date: day,
			task: await range(long + 'short handoff', day, '05:00', '05:01'),
			times: ['05:00', '05:01'],
			kind: 'range',
		},
		{
			date: day,
			task: await range(long + 'several lines for narrow dates', day, '08:00', '08:49'),
			times: ['08:00', '08:49'],
			kind: 'range',
		},
		{ date: day, task: await deadline(long + 'late deadline', day, '23:59'), times: ['23:59'], kind: 'due' },
		{
			date: first,
			task: await task(long + 'handoff after midnight', {
				start_date: at(first, '23:59'),
				end_date: at(day, '00:00'),
			}),
			times: ['23:59', '24:00'],
			kind: 'range',
		},
		{
			date: last,
			task: await range(long + 'next shift', last, '10:00', '10:52'),
			times: ['10:00', '10:52'],
			kind: 'range',
		},
		{
			date: first,
			task: await task(long + 'continued from yesterday', {
				start_date: at('2026-11-02', '23:58'),
				end_date: at(first, '00:01'),
			}),
			times: ['←', '00:00', '00:01'],
			kind: 'range',
		},
		{
			date: shifted,
			task: await task(long + 'clock rollback', {
				start_date: at(shifted, '01:59', '-04:00'),
				end_date: at(shifted, '01:00'),
			}),
			times: ['01:59', '01:00', 'GMT-4', 'GMT-5'],
			kind: 'range',
		},
	]
	const busy = []
	for (let index = 0; index < 19; index++) {
		const start = new Date(Date.parse(at(day, '12:00')) + 10 * index * 60000).toISOString()
		const end = new Date(Date.parse(start) + 35 * 60000).toISOString()
		busy.push(await task(`Dense shift reading ${index + 1}`, { start_date: start, end_date: end }))
	}
	return { project, events, busy }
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

const screenshot = (page, name) =>
	page.screenshot({ path: join(output, name + '.png'), animations: 'disabled' })
const cardFor = (page, item) => page.locator(`[data-event="${item.task.id}:${item.kind}:${item.date}"]`)

async function open(page, data, date, zoom, days = '3') {
	const url = new URL('/calendar', origin)
	url.search = new URLSearchParams({
		view: 'week',
		days,
		date,
		selected: date === shifted ? date : day,
		at: '08:00',
		project: data.project.id,
		zoom,
	})
	await page.goto(url.href, { waitUntil: 'domcontentloaded' })
	await expect(page.locator(`[data-timeline-date="${date}"]`)).toHaveCount(1)
	await page.evaluate(() => document.fonts.ready)
}

async function inspectCard(card) {
	return card.evaluate((element) => {
		const frame = element.getBoundingClientRect()
		const part = (selector) => {
			const label = element.querySelector(selector)
			if (!label) return null
			const box = label.getBoundingClientRect()
			const walker = document.createTreeWalker(label, NodeFilter.SHOW_TEXT)
			const rows = new Set()
			const clockClips = []
			for (let node = walker.nextNode(); node; node = walker.nextNode()) {
				for (let index = 0; index < node.length; index++) {
					if (/\s/.test(node.data[index])) continue
					const range = new Range()
					range.setStart(node, index)
					range.setEnd(node, index + 1)
					const glyph = range.getBoundingClientRect()
					if (!glyph.width || !glyph.height) continue
					const containerBottom = Math.min(box.bottom, frame.bottom)
					if (glyph.top < containerBottom - 1) rows.add(Math.round(glyph.top))
					if (
						selector === 'small' &&
						(glyph.bottom > containerBottom + 1 ||
							glyph.top < frame.top - 1 ||
							glyph.right > Math.min(box.right, frame.right) + 1 ||
							glyph.left < frame.left - 1)
					)
						clockClips.push(node.data[index])
				}
			}
			return {
				top: box.top - frame.top,
				bottom: box.bottom - frame.bottom,
				height: box.height,
				rows: rows.size,
				line: parseFloat(getComputedStyle(label).lineHeight),
				clockClips: clockClips.join(''),
			}
		}
		return {
			width: frame.width,
			height: frame.height,
			title: part('b'),
			clock: part('small'),
			project: part('span'),
		}
	})
}

function check(ok, label, details) {
	if (ok) return
	issues.push({ label, details })
	console.log('OBSERVED', label, JSON.stringify(details))
}

async function readings(page, name, items, allowGroups = false) {
	const measures = []
	const folded = new Map()
	for (const item of items) {
		const card = cardFor(page, item)
		if (!(await card.count())) {
			if (allowGroups) folded.set(item.date, [...(folded.get(item.date) ?? []), item])
			else check(false, name + ' independent event folded', { date: item.date, title: item.task.title })
			continue
		}
		const accessible = await card.getAttribute('aria-label')
		assert.ok(accessible.includes(item.task.title))
		for (const time of item.times) assert.ok(accessible.includes(time), `${name} ${time}: ${accessible}`)
		const metrics = await inspectCard(card)
		const full = (part) => part && part.rows > 0 && part.height + 1 >= part.line && part.bottom <= 1
		check(
			full(metrics.title) &&
				full(metrics.clock) &&
				!metrics.clock.clockClips &&
				(!metrics.project || full(metrics.project)),
			name + ' clipped label',
			{ title: item.task.title, metrics },
		)
		measures.push({ title: item.task.title, metrics })
	}
	for (const [date, events] of folded) {
		const group = page.locator(`[data-timeline-date="${date}"] .overflow`).first()
		await group.click()
		const dialog = page.locator('dialog[open]')
		await expect(dialog.getByRole('button', { name: 'Show full day', exact: true })).toBeVisible()
		await dialog.getByRole('button', { name: 'Show full day', exact: true }).click()
		for (const item of events) {
			const event = dialog.locator(`[data-task-id="${item.task.id}"]`)
			await expect(event.getByText(item.task.title, { exact: true })).toBeVisible()
			for (const time of item.times) await expect(event.locator('time')).toContainText(time)
		}
		await page.keyboard.press('Escape')
		await expect(dialog).toHaveCount(0)
	}
	check(
		await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1),
		name + ' page overflow',
		await page.evaluate(() => ({ viewport: innerWidth, actual: document.documentElement.scrollWidth })),
	)
	reports.push({ name, measures, folded: [...folded.values()].flat().map((item) => item.task.title) })
}

async function screen(page, width, height, size) {
	await page.setViewportSize({ width, height })
	await page.evaluate(async (percent) => {
		document.documentElement.style.fontSize = percent + '%'
		await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))
	}, size)
}

async function dateOnScreen(heading) {
	return heading.evaluate((heading) => {
		const scroller = heading.closest('.viewport')
		const header = heading.getBoundingClientRect()
		const left = heading.parentElement.querySelector('.corner').getBoundingClientRect().right
		const right = scroller.getBoundingClientRect().left + scroller.clientWidth
		return {
			scroll: scroller.scrollLeft,
			visible: Math.max(0, Math.min(header.right, right) - Math.max(header.left, left)),
			width: Math.min(header.width, right - left),
		}
	})
}

async function panTo(heading) {
	await heading.evaluate(async (node) => {
		const axis = node.closest('.viewport')
		axis.scrollLeft +=
			node.getBoundingClientRect().left -
			node.parentElement.querySelector('.corner').getBoundingClientRect().right
		await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))
	})
}

async function matrix(page, data, calls) {
	const ordinary = data.events.filter((item) => item.date !== shifted)
	for (const [width, height, size] of [
		[320, 640, 100],
		[320, 640, 200],
		[390, 844, 150],
		[1366, 800, 125],
	]) {
		await page.setViewportSize({ width, height })
		for (const zoom of [100, 25, 250]) {
			await open(page, data, first, zoom)
			await screen(page, width, height, size)
			const name = `${width}-${size}-timeline-${zoom}`
			await readings(page, name, ordinary, zoom === 25)
			if (zoom === 100) {
				await cardFor(page, ordinary[2]).scrollIntoViewIfNeeded()
				await screenshot(page, name)
			}
		}
	}
	await open(page, data, shifted, 100)
	await screen(page, 320, 640, 200)
	await readings(page, '320-200-calendar-clock-rollback', [data.events.at(-1)])
	await cardFor(page, data.events.at(-1)).scrollIntoViewIfNeeded()
	await screenshot(page, '320-200-calendar-clock-rollback')

	await open(page, data, first, 100, '7')
	await screen(page, 390, 844, 150)
	const dense = page.locator(`[data-timeline-date="${day}"] .overflow`).first()
	await dense.scrollIntoViewIfNeeded()
	const reads = calls.ranges
	await screenshot(page, '390-dense-portrait')
	await screen(page, 844, 390, 150)
	await screenshot(page, '844-dense-landscape')
	await dense.click()
	const dialog = page.locator('dialog[open]')
	await expect(dialog).toBeVisible()
	const full = dialog.getByRole('button', { name: 'Show full day', exact: true })
	await expect(full).toBeVisible()
	await expect(dialog.getByText(/^Dense shift reading \d+$/).first()).toBeVisible()
	await expect(dialog.getByText(ordinary[1].task.title, { exact: true })).toHaveCount(0)
	await full.click()
	for (const task of data.busy) await expect(dialog.getByText(task.title, { exact: true })).toBeVisible()
	await expect(dialog.getByText(ordinary[1].task.title, { exact: true })).toBeVisible()
	await screenshot(page, '844-dense-full-day')
	await page.keyboard.press('Escape')
	await screen(page, 390, 844, 150)
	await expect(page.locator('dialog[open]')).toHaveCount(0)
	await expect(dense).toBeVisible()
	assert.equal(calls.ranges, reads, 'orientation and unfolding must reuse the fetched week')
	await open(page, data, first, 100)
	await screen(page, 320, 640, 200)
	const heading = page.locator('.heads .heading[aria-pressed="true"]')
	await panTo(heading)
	const before = await dateOnScreen(heading)
	assert.ok(before.visible >= before.width - 4, JSON.stringify(before))
	const rotationReads = calls.ranges
	await screen(page, 844, 390, 200)
	const unfolded = await dateOnScreen(heading)
	await screen(page, 320, 640, 200)
	const restored = await dateOnScreen(heading)
	reports.push({ rotation: { before, unfolded, restored } })
	check(
		restored.visible >= restored.width - 4,
		'rotation lost the selected date behind the fixed clock gutter',
		{
			before,
			unfolded,
			restored,
		},
	)
	await screenshot(page, '320-200-return-from-rotation')
	const manual = page.locator('.heads .heading').nth(2)
	await panTo(manual)
	const manualBefore = await dateOnScreen(manual)
	assert.ok(manualBefore.visible >= manualBefore.width * 0.75, JSON.stringify(manualBefore))
	await screen(page, 844, 390, 200)
	await screen(page, 320, 640, 200)
	const panned = await dateOnScreen(manual)
	const manualRotation = { before: manualBefore, restored: panned }
	check(
		Math.abs(panned.visible - manualBefore.visible) <= 1,
		'rotation lost the date reached by manually panning',
		manualRotation,
	)
	reports.push({ manualRotation })
	assert.equal(calls.ranges, rotationReads)
}

async function desktopZoom(page, data, calls, context) {
	await open(page, data, first, 100, '7')
	const worker = context.serviceWorkers()[0] ?? (await context.waitForEvent('serviceworker'))
	const dimensions = () => page.evaluate(() => [innerWidth, devicePixelRatio])
	const [baseWidth, baseScale] = await dimensions()
	assert.ok(baseWidth >= 1280, `unexpected desktop width ${baseWidth}`)
	const reads = calls.ranges
	for (const scale of [1.25, 1.5, 2, 1]) {
		const actual = await worker.evaluate(
			async ({ origin, scale }) => {
				const [tab] = await chrome.tabs.query({ url: `${origin}/*` })
				await chrome.tabs.setZoom(tab.id, scale)
				return chrome.tabs.getZoom(tab.id)
			},
			{ origin, scale },
		)
		assert.equal(actual, scale)
		await expect.poll(async () => (await dimensions())[1]).toBeCloseTo(baseScale * scale, 2)
		const [width, ratio] = await dimensions()
		assert.ok(Math.abs(width - baseWidth / scale) <= 2, [baseWidth, scale, width].join('/'))
		const name = `desktop-page-zoom-${scale * 100}`
		await readings(
			page,
			name,
			data.events.filter((item) => item.date !== shifted),
		)
		await cardFor(page, data.events[2]).scrollIntoViewIfNeeded()
		await screenshot(page, name)
		reports.push({ pageZoom: actual, width, ratio })
	}
	assert.equal(calls.ranges, reads)
}

const options = { locale: 'en-US', timezoneId: 'Europe/Paris', reducedMotion: 'reduce' }
let temporary
let browser
let context
let version
if (mode === 'page-zoom') {
	temporary = await mkdtemp(join(tmpdir(), 'calendar-reading-'))
	const extension = join(temporary, 'zoom')
	await mkdir(extension)
	await writeFile(
		join(extension, 'manifest.json'),
		JSON.stringify({
			manifest_version: 3,
			name: 'Local calendar page zoom',
			version: '1.0',
			permissions: ['tabs'],
			background: { service_worker: 'zoom.js' },
		}),
	)
	await writeFile(join(extension, 'zoom.js'), 'chrome.runtime.onInstalled.addListener(() => {})')
	context = await chromium.launchPersistentContext(join(temporary, 'profile'), {
		...options,
		channel: 'chromium',
		viewport: null,
		args: [
			'--window-size=1440,900',
			`--disable-extensions-except=${extension}`,
			`--load-extension=${extension}`,
		],
	})
	version = (await context.newCDPSession(context.pages()[0]).then((cdp) => cdp.send('Browser.getVersion')))
		.product
} else {
	browser = await { chromium, firefox, webkit }[engine].launch({ executablePath: process.env.BROWSER_PATH })
	version = browser.version()
	context = await browser.newContext({
		...options,
		hasTouch: true,
		viewport: { width: 390, height: 844 },
		serviceWorkers: 'block',
	})
}
const page = await context.newPage()
page.setDefaultTimeout(13_000)
const calls = watch(page)
try {
	const data = await seed(context)
	if (mode === 'page-zoom') await desktopZoom(page, data, calls, context)
	else await matrix(page, data, calls)
	assert.deepEqual({ ...calls, ranges: 0 }, { ranges: 0, errors: [], outside: [], writes: [] })
	if (mode !== 'record') assert.deepEqual(issues, [])
} catch (error) {
	await screenshot(page, 'failure').catch(() => {})
	throw error
} finally {
	await writeFile(
		join(output, 'summary.json'),
		JSON.stringify({ engine, version, issues, reports, calls }, null, 2),
	)
	console.log(
		engine,
		version,
		reports.filter((report) => report.measures).length,
		'reading cases,',
		issues.length,
		'layout observations',
	)
	await context.close()
	await browser?.close()
	if (temporary) await rm(temporary, { recursive: true, force: true })
}
