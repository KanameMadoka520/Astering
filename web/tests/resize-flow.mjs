import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { chromium, expect, firefox, webkit } from '@playwright/test'

const { LAB_ORIGIN: origin, ENGINE: engine, RESIZE_SUITE: suite, RESIZE_OUTPUT: output } = process.env
assert.match(origin, /^http:\/\/127\.0\.0\.1:[1-9]\d+$/)
assert.ok(output && !process.env.DATABASE_URL)
const api = origin + '/api/v2'
const calendarDate = '2039-10-25'
const selected = '2039-10-26'
const historyDate = '2039-03-17'
const projectTitle = 'Signal Observatory · ' + 'Calibrating coast-to-coast instruments '.repeat(4).trimEnd()
const taskTitle =
	'Early-morning calibration · ' + 'Read instruments and verify the transmitter '.repeat(3).trimEnd()
const body = [
	'Inspect the range markers before signing the log.',
	...Array.from(
		{ length: 10 },
		(_, index) => `${index + 1}. Read every instrument before marking its position.`,
	),
	'The last recording goes in the observation register.',
].join('\n\n')
const concerns = []
const records = []
const browser = await { chromium, firefox, webkit }[engine].launch({
	executablePath: process.env.BROWSER_PATH,
})

function verify(ok, reason, detail) {
	records.push({ reason, ok, ...detail })
	if (!ok) concerns.push(reason)
}

async function seed(context) {
	const username = 'resize-' + randomUUID().slice(0, 10)
	const password = randomUUID() + randomUUID()
	let token
	async function call(path, body, method = 'POST', status = 200) {
		const response = await context.request.fetch(api + path, {
			method,
			data: body,
			headers: token ? { Authorization: 'Bearer ' + token } : undefined,
			maxRedirects: 0,
		})
		assert.equal(response.status(), status, method + ' ' + path)
		if (status !== 204) return response.json()
	}
	await call('/register', { username, password, email: username + '@example.test' }, 'POST', 201)
	const login = await call('/login', { username, password })
	token = login.token
	assert.ok(token)
	await call('/user/settings/general', { timezone: 'Asia/Shanghai', language: 'en', week_start: 1 }, 'PATCH')
	const project = await call('/projects', { title: projectTitle }, 'POST', 201)
	const task = (title, fields) => call(`/projects/${project.id}/tasks`, { title, ...fields }, 'POST', 201)
	const dated = await task(taskTitle, {
		description: body,
		start_date: selected + 'T09:00:00+08:00',
		end_date: selected + 'T10:00:00+08:00',
		priority: 4,
	})
	await task('Routine check stays out of the selected filter', {
		due_date: selected + 'T09:30:00+08:00',
		priority: 1,
	})
	await task('Spring maintenance signature', { due_date: historyDate + 'T16:00:00+08:00' })
	await task('Spring calibration review', { due_date: '2039-04-17T15:00:00+08:00' })
	return { project, dated }
}

async function screen(page, width, height, size = 100) {
	await page.setViewportSize({ width, height })
	await page.evaluate(async (percent) => {
		document.documentElement.style.fontSize = percent + '%'
		await new Promise((ready) => requestAnimationFrame(() => requestAnimationFrame(ready)))
	}, size)
}

const button = (root, name) => root.getByRole('button', { name, exact: true })
const shot = (page, name) => page.screenshot({ path: join(output, name + '.png'), animations: 'disabled' })

async function focused(locator) {
	return (await locator.count()) === 1 && (await locator.evaluate((node) => document.activeElement === node))
}

async function settledFocus(locator) {
	try {
		await expect(locator).toBeFocused({ timeout: 750 })
		return true
	} catch {
		return false
	}
}

const focusShape = (page) =>
	page.evaluate(() => ({
		tag: document.activeElement?.tagName,
		filter: document.activeElement?.dataset.calendarFilter,
		dialog: !!document.activeElement?.closest('dialog'),
	}))

async function geometry(page, tag) {
	const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)
	verify(overflow <= 1, `${tag} document width`, { overflow })
}

async function historyTabs(module, tag) {
	for (const name of ['Schedules', 'Milestones']) {
		const link = module.getByRole('link', { name, exact: true })
		const metrics = await link.evaluate((node) => {
			const label = Array.from(node.childNodes).find(
				(child) => child.nodeType === Node.TEXT_NODE && child.textContent.trim(),
			)
			const range = document.createRange()
			range.selectNodeContents(label)
			const text = range.getBoundingClientRect()
			const target = node.getBoundingClientRect()
			return {
				labelOverflow: Math.round(Math.max(target.left - text.left, text.right - target.right, 0)),
				height: Math.round(target.height),
			}
		})
		verify(
			metrics.labelOverflow <= 1 && metrics.height >= 44,
			`history ${tag} ${name} fits its target`,
			metrics,
		)
	}
}

async function calendarLabels(map) {
	for (const [section, count, selector] of [
		['month', 12, '.months button'],
		['weekday', 7, '.calendar span'],
		['date', 30, '.calendar [data-day]'],
	]) {
		const metrics = await map.locator(selector).evaluateAll((nodes) => {
			const labelOverflow = nodes.map((node) => {
				const range = document.createRange()
				range.selectNodeContents(node)
				const text = range.getBoundingClientRect()
				const box = node.getBoundingClientRect()
				return Math.round(Math.max(box.left - text.left, text.right - box.right, 0))
			})
			return { count: nodes.length, labelOverflow: Math.max(0, ...labelOverflow) }
		})
		verify(
			metrics.count === count && metrics.labelOverflow <= 1,
			`history 200% ${section} labels fit`,
			metrics,
		)
	}
}

async function history(page, sample, activity) {
	const urls = new URLSearchParams({
		year: '2039',
		day: historyDate,
		status: 'active',
		project: sample.project.id,
	})
	await page.goto(origin + '/projects/history?' + urls)
	const module = page.getByRole('region', { name: 'Project timeline', exact: true })
	const map = module.getByRole('region', { name: 'Year calendar', exact: true })
	const date = (value) => map.locator(`[data-day="${value}"]`)
	const row = module.getByRole('article')
	await expect(row).toHaveCount(1)
	await expect(row).toContainText('Calibrating coast-to-coast instruments')
	await expect(date(historyDate)).toHaveAttribute('aria-pressed', 'true')
	await expect(module.getByRole('combobox', { name: 'Project', exact: true })).toHaveValue(
		String(sample.project.id),
	)
	await expect(module.getByRole('combobox', { name: 'Project status' })).toHaveValue('active')
	const reads = activity.reads.length
	const url = page.url()
	const october = date('2039-10-17')
	await expect(october).toBeVisible()
	await date(historyDate).focus()
	await page.keyboard.press('PageDown')
	const next = date('2039-04-17')
	await expect(next).toBeFocused()
	await shot(page, 'history-wide')
	for (const [width, height, size, tag] of [
		[844, 390, 100, 'landscape'],
		[640, 760, 150, 'split'],
		[320, 768, 200, 'zoomed-phone'],
		[1366, 850, 100, 'restored'],
	]) {
		await screen(page, width, height, size)
		verify(await focused(next), `history ${tag} preserves the keyboard date`, {
			date: await map.locator('[data-day][tabindex="0"]').getAttribute('data-day'),
		})
		await expect(row).toHaveCount(1)
		assert.equal(page.url(), url)
		await geometry(page, `history ${tag}`)
		if (size === 200) await historyTabs(module, tag)
		if (tag === 'split' || tag === 'zoomed-phone') await shot(page, 'history-' + tag)
		if (size === 200 && (await next.count())) {
			await calendarLabels(map)
			await next.scrollIntoViewIfNeeded()
			await shot(page, 'history-zoomed-date')
		}
	}
	await expect(date(historyDate)).toHaveAttribute('aria-pressed', 'true')
	assert.equal(activity.reads.length, reads, 'a resize must not change the filtered history query')
	await page.keyboard.press('ArrowRight')
	verify(await focused(date('2039-04-24')), 'history retains arrow-key navigation after restoring')
	await page.reload()
	await expect(row).toHaveCount(1)
	await expect(date(historyDate)).toHaveAttribute('aria-pressed', 'true')
	assert.equal(page.url(), url)
}

async function calendar(page, sample, activity) {
	const query = new URLSearchParams({
		view: 'week',
		days: '3',
		date: calendarDate,
		selected,
		project: sample.project.id,
		important: '1',
		zoom: '125',
		at: '08:30',
	})
	await page.goto(origin + '/calendar?' + query)
	const module = page.getByRole('region', { name: 'Calendar', exact: true })
	const item = module.locator(`[data-event="${sample.dated.id}:range:${selected}"]`)
	const target = () => page.getByRole('combobox', { name: 'Filter project', exact: true })
	const expectCalendar = async () => {
		await expect(module.locator('.heads .heading[aria-pressed="true"]')).toHaveAttribute(
			'aria-label',
			/October 26/,
		)
		await expect(item).toContainText('09:00')
		await expect(item).toContainText('10:00')
		await expect(item).toContainText('Read instruments')
		assert.ok((await item.getAttribute('aria-label')).endsWith(taskTitle))
		await expect(
			page.getByText('Routine check stays out of the selected filter', { exact: true }),
		).toHaveCount(0)
	}
	await expectCalendar()
	const reads = activity.reads.length
	const url = page.url()
	const filters = button(module, 'Filters')
	await filters.focus()
	await page.keyboard.press('Enter')
	await expect(filters).toHaveAttribute('aria-expanded', 'true')
	await expect(target()).toHaveValue(String(sample.project.id))
	await target().focus()
	await expect(target()).toBeFocused()
	await shot(page, 'calendar-filter-portrait')
	await screen(page, 844, 390)
	const dialog = page.getByRole('dialog', { name: 'Filters', exact: true })
	await expect(dialog).toBeVisible()
	await expect(target()).toHaveValue(String(sample.project.id))
	verify(
		await focused(target()),
		'calendar landscape preserves the active filter control',
		await focusShape(page),
	)
	await shot(page, 'calendar-filter-landscape')
	await target().focus()
	await screen(page, 640, 760, 150)
	await expect(dialog).toHaveCount(0)
	await expect(target()).toHaveValue(String(sample.project.id))
	verify(
		await settledFocus(target()),
		'calendar split view preserves the active filter control',
		await focusShape(page),
	)
	await shot(page, 'calendar-filter-split')
	await target().focus()
	await screen(page, 1366, 850)
	await expect(target()).toHaveValue(String(sample.project.id))
	verify(
		await focused(target()),
		'calendar wide toolbar preserves the active filter control',
		await focusShape(page),
	)
	await expect(module.getByRole('slider', { name: 'Time scale' })).toHaveValue('125')
	await target().focus()
	await screen(page, 320, 768, 200)
	await expect(filters).toBeVisible()
	verify((await focused(target())) || (await focused(filters)), 'calendar zoomed phone restores filter focus')
	await expectCalendar()
	await geometry(page, 'calendar zoomed phone')
	await item.scrollIntoViewIfNeeded()
	await shot(page, 'calendar-zoomed-phone')
	const jump = module.getByLabel('Go to date', { exact: true })
	await jump.focus()
	await screen(page, 1366, 850)
	await screen(page, 320, 768, 200)
	verify(await focused(jump), 'calendar rapid layout round trip leaves a date control focused')
	assert.equal(page.url(), url)
	assert.equal(activity.reads.length, reads, 'a resize must not query another calendar window')
	await reloadAtLargeText(page)
	await expectCalendar()
	await geometry(page, 'calendar cold zoomed phone')
	assert.equal(page.url(), url)
}

async function reloadAtLargeText(page) {
	await page.addInitScript(() => {
		const largeText = () => (document.documentElement.style.fontSize = '200%')
		if (document.documentElement) largeText()
		else document.addEventListener('DOMContentLoaded', largeText, { once: true })
	})
	await page.reload()
	assert.equal(await page.locator('html').evaluate((node) => getComputedStyle(node).fontSize), '32px')
}

async function calendarDetail(page, sample) {
	const query = new URLSearchParams({
		view: 'week',
		days: '3',
		date: calendarDate,
		selected,
		project: sample.project.id,
		important: '1',
		task: sample.dated.id,
	})
	await page.goto(origin + '/calendar?' + query)
	const detail = page.getByRole('dialog').filter({ hasText: taskTitle })
	const sentence = 'The last recording goes in the observation register.'
	const end = detail.getByText(sentence)
	const scrollToEnd = async () => {
		const inView = await end.evaluate((node, sentence) => {
			const texts = document.createTreeWalker(node, NodeFilter.SHOW_TEXT)
			let text = texts.nextNode()
			while (text && !text.textContent.includes(sentence)) text = texts.nextNode()
			if (!text) return false
			const range = document.createRange()
			const offset = text.textContent.indexOf(sentence)
			range.setStart(text, offset)
			range.setEnd(text, offset + sentence.length)
			let scroller = node.parentElement
			while (scroller && getComputedStyle(scroller).overflowY !== 'auto') scroller = scroller.parentElement
			if (!scroller) return false
			const box = scroller.getBoundingClientRect()
			const bottom = Math.min(innerHeight, box.bottom)
			scroller.scrollTop += range.getBoundingClientRect().bottom - bottom + 12
			const visible = range.getBoundingClientRect()
			return visible.bottom <= bottom + 1 && visible.top >= Math.max(0, box.top) - 1
		}, sentence)
		assert.ok(inView, 'the end of the actual description can scroll fully into view')
	}
	await expect(detail).toBeVisible()
	await expect(end).toBeVisible()
	await screen(page, 844, 390, 150)
	await scrollToEnd()
	await shot(page, 'calendar-detail-landscape')
	await screen(page, 320, 768, 200)
	await reloadAtLargeText(page)
	await expect(detail).toBeVisible()
	await scrollToEnd()
	await shot(page, 'calendar-detail-cold')
	await page.keyboard.press('Escape')
	await expect(detail).toHaveCount(0)
	const url = new URL(page.url())
	assert.equal(url.searchParams.has('task'), false)
	assert.equal(url.searchParams.get('selected'), selected)
	assert.equal(url.searchParams.get('project'), String(sample.project.id))
	assert.equal(url.searchParams.get('important'), '1')
	await expect(page.locator(`[data-event="${sample.dated.id}:range:${selected}"]`)).toBeVisible()
}

async function milestones(page) {
	const query = new URLSearchParams({ tab: 'lifecycle', year: '2039', q: 'Signal Observatory' })
	await page.goto(origin + '/projects/history?' + query)
	const module = page.getByRole('region', { name: 'Project timeline', exact: true })
	await expect(module.getByText('No records in this range.', { exact: true })).toBeVisible()
	await expect(module.locator('.quality')).toContainText(/Projects\s*1/)
	const overflow = await module.evaluate((node) => {
		return {
			width: node.scrollWidth - node.clientWidth,
			nodes: Array.from(node.querySelectorAll('*'))
				.filter((child) => child.clientWidth > 0 && child.scrollWidth > child.clientWidth + 1)
				.map((child) => [child.tagName, child.classList[0], child.scrollWidth - child.clientWidth]),
		}
	})
	verify(overflow.width <= 1, 'history milestones section fits the full empty and filtered state', overflow)
	const schedule = button(module, 'See scheduled work')
	await expect(schedule).toBeVisible()
	await schedule.scrollIntoViewIfNeeded()
	await shot(page, 'history-milestones-empty')
	await schedule.press('Enter')
	await expect(module.getByRole('link', { name: 'Schedules', exact: true })).toHaveAttribute(
		'aria-current',
		'page',
	)
	await expect(module.getByRole('article')).toHaveCount(1)
}

try {
	const viewport =
		suite === 'history'
			? { width: 1366, height: 850 }
			: suite === 'milestones'
				? { width: 320, height: 768 }
				: { width: 390, height: 844 }
	const context = await browser.newContext({
		locale: 'en-US',
		viewport,
		hasTouch: true,
		isMobile: engine !== 'firefox',
		timezoneId: 'Europe/Paris',
		reducedMotion: 'reduce',
		serviceWorkers: 'block',
	})
	const sample = await seed(context)
	const page = await context.newPage()
	const activity = { reads: [], writes: [], errors: [], observations: [], documents: 0 }
	await context.route('**/*', (route) => {
		const url = new URL(route.request().url())
		return url.origin === origin || url.protocol === 'data:' || url.protocol === 'blob:'
			? route.continue()
			: route.abort()
	})
	await page.exposeBinding('__observeResizeLoop', () => activity.observations.push('ResizeObserver loop'))
	await page.addInitScript(() => {
		window.addEventListener('error', (event) => {
			if (event.isTrusted && /ResizeObserver loop/i.test(event.message ?? ''))
				void window.__observeResizeLoop().catch(() => {})
		})
	})
	page.on('pageerror', (error) => {
		activity.errors.push(
			/ResizeObserver loop/i.test(error.message) ? 'ResizeObserver loop' : error.name || 'PageError',
		)
	})
	page.on('request', (request) => {
		if (request.isNavigationRequest()) activity.documents++
		const url = new URL(request.url())
		if (/^\/api\/v2\/(tasks\/calendar|projects\/(timeline|history))$/.test(url.pathname))
			activity.reads.push(url.pathname)
		if (
			/^\/api\/v2\/(tasks|projects)(?:\/|$)/.test(url.pathname) &&
			!['GET', 'HEAD'].includes(request.method())
		)
			activity.writes.push(request.method())
	})
	try {
		await { calendar, history, 'calendar-detail': calendarDetail, milestones }[suite](page, sample, activity)
		const documents = suite === 'milestones' ? 1 : 2
		verify(activity.documents === documents, 'only the expected document loads', {
			documents: activity.documents,
		})
		verify(activity.writes.length === 0, 'zero browser business writes', { writes: activity.writes })
	} catch (error) {
		await shot(page, 'failure')
		throw error
	} finally {
		verify(activity.errors.length === 0, 'no pageerror', { errors: activity.errors })
		verify(activity.observations.length === 0, 'no ResizeObserver notifications', {
			observations: activity.observations,
		})
		const summary = { suite, engine, records, activity }
		await writeFile(join(output, 'verification.json'), JSON.stringify(summary, null, 2))
		console.log(JSON.stringify(summary))
		await context.close()
	}
	assert.deepEqual(concerns, [])
} finally {
	await browser.close()
}
