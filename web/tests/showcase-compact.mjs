import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { chromium, expect, firefox, webkit } from '@playwright/test'

const { LAB_ORIGIN: base, SHOWCASE_COMPACT_OUTPUT: output, ENGINE: engine } = process.env
assert.match(base, /^http:\/\/127\.0\.0\.1:\d+$/)
assert.ok(output)
const baseline = process.env.SHOWCASE_COMPACT_BASELINE === '1'
const slug = 'observatory-public-schedule'
const alias = '合成访客预约'
const boundary = '第八天预约'
const title = '山间观测站 · 对外开放日程'
const intro = '合成访客公告。请先核对可联系时段并预约参观；此页只显示访客允许查看的信息。'
const privateMarker = 'PRIVATE-SHOWCASE-LAYOUT-WITNESS'
const api = base + '/api/v2'

async function call(path, { method = 'GET', body, token, status = 200 } = {}) {
	const response = await fetch(api + path, {
		method,
		redirect: 'error',
		headers: {
			'Accept-Language': 'zh-CN',
			'Content-Type': 'application/json',
			...(token ? { Authorization: 'Bearer ' + token } : {}),
		},
		body: body === undefined ? undefined : JSON.stringify(body),
	})
	assert.equal(response.status, status, method + ' ' + path)
	if (status < 300 && status !== 204) return response.json()
}

async function publication() {
	const username = 'showcase-' + randomUUID().slice(0, 10)
	const password = randomUUID() + randomUUID()
	await call('/register', {
		method: 'POST',
		body: { username, password, email: username + '@example.test' },
		status: 201,
	})
	const { token } = await call('/login', { method: 'POST', body: { username, password } })
	assert.ok(token)
	const own = (path, body, status = 200) => call(path, { method: 'POST', body, token, status })
	const { id } = await own('/projects', { title: privateMarker }, 201)
	const hour = 3600000
	const day = 24 * hour
	const start = Math.floor((Date.now() + 8 * hour) / day) * day - 8 * hour
	const iso = (days, hours) => new Date(start + days * day + hours * hour).toISOString()
	const create = (dates) => own('/projects/' + id + '/tasks', { title: privateMarker, ...dates }, 201)
	const task = await create({ start_date: iso(1, 10), end_date: iso(1, 11) })
	const last = await create({ due_date: iso(7, 23) })
	await create({ start_date: iso(1, 13), end_date: iso(1, 14) })
	await create({ due_date: iso(8, 0) })
	const draft = {
		slug,
		title,
		intro,
		days: 8,
		start_hour: 9,
		end_hour: 18,
		weekdays: [0, 1, 2, 3, 4, 5, 6],
		format: 'html',
		content: '',
		custom_layout: false,
		projects: [{ id, alias: '山间观测台', mode: 'busy' }],
		tasks: [
			{ id: task.id, alias, hidden: false },
			{ id: last.id, alias: boundary, hidden: false },
		],
	}
	await own('/showcase/settings', draft)
	await call('/public/' + slug, { status: 404 })
	await own('/showcase/publish', draft)
	const data = await call('/public/' + slug)
	assert.equal(Date.parse(data.until), Date.parse(iso(8, 0)))
	assert.deepEqual(
		data.events.map((row) => row.title),
		[alias, '忙碌', boundary],
	)
	assert.doesNotMatch(
		JSON.stringify(data),
		/PRIVATE-SHOWCASE-LAYOUT-WITNESS|"(?:task_id|project_id|description)"\s*:/,
	)
	return { own, draft, firstDay: Date.parse(iso(1, 0)), lastDay: Date.parse(iso(7, 0)) }
}

async function visit(browser, sample, view) {
	const { width, height, scale, locale } = view
	const access = engine === 'firefox' ? 'keyboard' : width < 680 ? 'touch' : 'mouse'
	const zh = locale === 'zh-CN'
	const name = width + '-' + scale + '-' + locale
	const context = await browser.newContext({
		locale,
		viewport: { width, height },
		...(access === 'touch' && { hasTouch: true, isMobile: true }),
		reducedMotion: 'reduce',
		timezoneId: 'America/New_York',
		serviceWorkers: 'block',
	})
	const errors = []
	const reads = []
	const rejected = []
	let documents = 0
	let writes = 0
	const page = await context.newPage()
	page.on('pageerror', (error) => errors.push(error.name))
	page.on('request', (request) => {
		if (request.isNavigationRequest() && request.frame() === page.mainFrame()) documents++
		if (!['GET', 'HEAD'].includes(request.method())) writes++
	})
	await context.route('**/*', async (route) => {
		const request = route.request()
		if (new URL(request.url()).origin !== base) {
			rejected.push(new URL(request.url()).protocol)
			return route.abort()
		}
		if (new URL(request.url()).pathname === '/api/v2/public/' + slug) {
			const headers = await request.allHeaders()
			reads.push(Boolean(headers.cookie || headers.authorization || headers.referer))
		}
		await route.continue()
	})
	await page.addInitScript((size) => {
		document.addEventListener('DOMContentLoaded', () => {
			document.documentElement.style.fontSize = size + '%'
		})
		window.showcaseInput = []
		document.addEventListener(
			'pointerup',
			(event) => {
				if (event.isTrusted) window.showcaseInput.push(event.pointerType)
			},
			true,
		)
		document.addEventListener(
			'keydown',
			(event) => {
				if (event.isTrusted) window.showcaseInput.push(event.key)
			},
			true,
		)
	}, scale)
	async function activate(target, backward = false) {
		if (access === 'touch') return target.tap()
		if (access === 'mouse') return target.click()
		for (let press = 0; press < 24; press++) {
			if (await target.evaluate((node) => node === document.activeElement)) {
				await page.keyboard.press('Enter')
				return
			}
			await page.keyboard.press(backward ? 'Shift+Tab' : 'Tab')
		}
		assert.fail('Keyboard tab traversal did not reach a visible schedule control')
	}
	const shot = (label) => page.screenshot({ path: join(output, name + '-' + label + '.png') })
	try {
		await page.goto(base + '/p/' + slug)
		await expect(page.getByRole('heading', { name: title, exact: true })).toBeVisible()
		await expect(page.getByText(intro, { exact: true })).toBeVisible()
		await expect(page.getByText(/UTC\+8/).first()).toBeVisible()
		await expect(page.getByText('山间观测台', { exact: true }).first()).toBeVisible()
		await page.evaluate(() => document.fonts.ready)
		const first = await page.evaluate(() => {
			const bounds = (selector) => {
				const item = document.querySelector(selector)?.getBoundingClientRect()
				return item?.height ? [Math.round(item.top), Math.round(item.bottom)] : null
			}
			const labelsFit = [...document.querySelectorAll('.days .tile b, .days .all')].every((label) => {
				const range = document.createRange()
				range.selectNodeContents(label)
				const text = range.getClientRects()
				const cell = label.closest('button').getBoundingClientRect()
				return text.length === 1 && text[0].left >= cell.left - 1 && text[0].right <= cell.right + 1
			})
			return {
				width: innerWidth,
				height: innerHeight,
				overflow: document.documentElement.scrollWidth - innerWidth,
				labelsFit,
				title: bounds('.publication h1'),
				range: bounds('.publication .times'),
				intro: bounds('.publication .intro'),
				calendar: bounds('.calendar'),
				date: bounds('.days .tile'),
				event: bounds('.entries li'),
				jump: bounds('.publication [href="#public-schedule-days"]'),
			}
		})
		await shot('first')
		console.log(JSON.stringify({ engine, name, first }))
		assert.deepEqual([first.width, first.height], [width, height])
		assert.ok(first.overflow <= 1)
		if (!baseline) assert.ok(first.labelsFit, 'Each date and All must fit on one line inside its button')
		const browse = page.locator('.calendar')
		const days = (stamp) => browse.locator('button[data-day="' + stamp + '"]')
		const next = browse.getByRole('button', { name: zh ? '后七天' : 'Next seven days' })
		const previous = browse.getByRole('button', { name: zh ? '前七天' : 'Previous seven days' })
		const all = browse.getByRole('button', { name: zh ? '全部' : 'All', exact: true })
		if (!baseline && width < 680 && scale === 200) {
			const jump = page.getByRole('link', { name: zh ? '查看日程' : 'Browse schedule', exact: true })
			assert.ok(first.jump && first.jump[0] >= 0 && first.jump[1] <= height)
			assert.ok(first.jump[1] - first.jump[0] >= 44)
			await activate(jump)
			await expect(page).toHaveURL(/#public-schedule-days$/)
			await expect(days(sample.firstDay)).toBeInViewport({ ratio: 0.9 })
			if (access === 'keyboard') await expect(page.locator('#public-schedule-days')).toBeFocused()
			await shot('jump')
		} else if (!baseline) assert.equal(first.jump, null)
		await activate(days(sample.firstDay))
		await expect(days(sample.firstDay)).toHaveAttribute('aria-pressed', 'true')
		await expect(page.getByText(alias, { exact: true })).toBeVisible()
		await expect(page.getByText(boundary, { exact: true })).toHaveCount(0)
		const firstEvent = page.locator('.entries li').filter({ hasText: alias })
		await expect(firstEvent.locator('time')).toContainText(/10:00.*11:00/)
		await firstEvent.scrollIntoViewIfNeeded()
		await expect(firstEvent).toBeInViewport({ ratio: 0.9 })
		await shot('first-day')
		await activate(next, true)
		await expect(days(sample.lastDay)).toHaveAttribute('aria-pressed', 'true')
		await expect(page.getByText(boundary, { exact: true })).toBeVisible()
		await activate(previous, true)
		await activate(all)
		if (width < 680) {
			const availability = page.getByRole('button', { name: zh ? /^可联系 ·/ : /^Availability ·/ })
			await activate(availability)
			await expect(availability).toHaveAttribute('aria-pressed', 'true')
		}
		await expect(
			page.getByText(
				zh
					? '仅根据公开安排计算，联系前请再次确认。'
					: 'Based on public events only. Confirm before making plans.',
			),
		).toBeVisible()
		assert.equal(documents, 1)
		assert.deepEqual(reads, [false])
		assert.equal(writes, 0)
		assert.deepEqual(rejected, [])
		assert.deepEqual(errors, [])
		const input = await page.evaluate(() => [...new Set(window.showcaseInput)])
		if (access === 'touch') assert.ok(input.includes('touch'))
		if (access === 'keyboard') assert.ok(input.includes('Tab') && input.includes('Enter'))
		console.log(
			JSON.stringify({ engine, name, access, input, first, documents, reads: reads.length, writes }),
		)
	} finally {
		await context.close()
	}
}

const sample = await publication()
const browser = await { chromium, firefox, webkit }[engine].launch({
	executablePath: process.env.BROWSER_PATH,
})
try {
	for (const view of [
		{ width: 320, height: 768, scale: 200, locale: 'zh-CN' },
		{ width: 390, height: 844, scale: 200, locale: 'en-US' },
		{ width: 390, height: 844, scale: 100, locale: 'zh-CN' },
		{ width: 1366, height: 900, scale: 100, locale: 'en-US' },
	])
		await visit(browser, sample, view)
	await sample.own('/showcase/unpublish', {})
	await call('/public/' + slug, { status: 404 })
	await writeFile(join(output, 'verified.json'), JSON.stringify({ engine, baseline, withdrawn: true }) + '\n')
} finally {
	await browser.close()
}
