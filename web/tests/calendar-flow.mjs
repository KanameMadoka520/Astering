import { advancedCalendar } from './calendar-flow-advanced.mjs'
import { calendarMonth, calendarWeek } from './calendar-flow-dates.mjs'
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { writeFile } from 'node:fs/promises'
import { chromium, expect as baseExpect } from '@playwright/test'
import { workspace, workspaceAccess, workspaceEmpty } from './calendar-flow-workspace.mjs'
import { civil } from './calendar-flow-civil.mjs'
import { upcomingPage } from './calendar-flow-upcoming.mjs'
import { connection } from './calendar-flow-connection.mjs'
import { calendarContinuity } from './calendar-flow-continuity.mjs'
import { calendarWallTime } from './calendar-flow-wall-time.mjs'
import { calendarCivilCreate } from './calendar-flow-civil-create.mjs'
import { calendarMonthCreate } from './calendar-flow-month-create.mjs'
import { calendarDense } from './calendar-flow-dense.mjs'
import { calendarToolbar } from './calendar-flow-toolbar.mjs'
import { shortEvents } from './calendar-flow-short.mjs'
import { createReminder, openReminder } from './calendar-flow-reminder.mjs'
import { quarterHour } from './calendar-flow-quarter.mjs'

const {
	LAB_ORIGIN: origin,
	LAB_DATABASE: database,
	CALENDAR_EVIDENCE: output,
	CALENDAR_VERSION: version,
	CALENDAR_SUITE: suite,
	SYNTHETIC_LAB_LOGIN: password,
} = process.env
assert.match(origin, /^http:\/\/127\.0\.0\.1:\d+$/)
assert.match(database, /^rehearsal_[0-9a-f]{12}_[ab]$/)
assert.equal(database.endsWith('_b') || (version === 'legacy' && suite.startsWith('reminder-')), true)
assert.ok(output && password && !process.env.DATABASE_URL)
const legacy = version === 'legacy'
const expect = baseExpect.configure({ timeout: 12_000 })
const browser = await chromium.launch()
const results = {}
let stage = 'setup'
let active
const assetFailures = new WeakMap()
const readFailures = new WeakMap()
const button = (root, name) => root.getByRole('button', { name, exact: true })

async function actor(username, width = 1440, language = 'en', timezone = 'Asia/Shanghai') {
	const mobile = width <= 768
	const context = await browser.newContext({
		locale: language === 'en' ? 'en-US' : 'zh-CN',
		timezoneId: 'Europe/Paris',
		viewport: { width, height: mobile ? 844 : 900 },
		hasTouch: mobile,
		isMobile: mobile,
		serviceWorkers: 'block',
		reducedMotion: 'reduce',
	})
	await context.route('**/*', (route) =>
		new URL(route.request().url()).origin === origin ? route.continue() : route.abort(),
	)
	if (username.startsWith('calendar-')) {
		const registered = await context.request.post(origin + '/api/v2/register', {
			data: { username, password, language, email: username + '@example.test' },
			maxRedirects: 0,
		})
		assert.equal(registered.status(), 201, 'new synthetic calendar account')
	}
	const signed = await context.request.post(origin + '/api/v2/login', { data: { username, password } })
	assert.equal(signed.status(), 200, 'synthetic sign-in')
	const { token } = await signed.json()
	assert.ok(token)
	if (legacy) {
		await context.addInitScript(
			({ origin, token }) => {
				localStorage.setItem('API_URL', origin)
				localStorage.setItem('token', token)
			},
			{ origin, token },
		)
	}
	async function request(path, data, method = data ? 'POST' : 'GET', statuses = [200]) {
		const response = await context.request.fetch(origin + '/api/v2' + path, {
			method,
			data,
			headers: { authorization: 'Bearer ' + token },
			maxRedirects: 0,
		})
		assert.ok(
			statuses.includes(response.status()),
			`${method} ${path.split('?')[0]} returned ${response.status()}`,
		)
		return response
	}
	const api = async (...args) => (await request(...args)).json()
	const settings = async (data) => request('/user/settings/general', data, 'PATCH', [200, 204, 304])
	const page = await context.newPage()
	page.setDefaultTimeout(13_000)
	const assets = []
	const reads = []
	assetFailures.set(page, assets)
	readFailures.set(page, reads)
	page.on('requestfailed', (request) => {
		const url = new URL(request.url())
		if (url.origin !== origin) return
		const failure = request.failure()?.errorText
		if (url.pathname.startsWith('/assets/')) assets.push([url.pathname, failure])
		if (request.method() === 'GET' && failure !== 'net::ERR_ABORTED' && url.pathname.startsWith('/api/v2/'))
			reads.push([url.pathname.replace(/\d+/g, '#'), failure])
	})
	page.on('response', (response) => {
		const url = new URL(response.url())
		if (url.origin !== origin || response.status() < 400) return
		if (url.pathname.startsWith('/assets/')) assets.push([url.pathname, response.status()])
		if (response.request().method() === 'GET' && url.pathname.startsWith('/api/v2/'))
			reads.push([url.pathname.replace(/\d+/g, '#'), response.status()])
	})
	const writes = []
	const errors = []
	page.on('pageerror', (err) => errors.push(err.name))
	page.on('request', (req) => {
		const url = new URL(req.url())
		if (url.origin !== origin || !/^\/api\/v2\/(?:projects\/\d+\/tasks|tasks\/\d+)$/.test(url.pathname))
			return
		if (!['GET', 'HEAD', 'OPTIONS'].includes(req.method())) writes.push([req.method(), url.pathname])
	})
	await settings({ language, timezone, week_start: 1, frontend_settings: { time_format: '24h' } })
	return { context, page, words: translations[language], request, api, settings, errors, writes }
}

const translations = {
	en: {
		dialog: legacy ? 'Schedule a task' : 'Schedule an event',
		title: legacy ? 'What would you like to arrange?' : 'What are you planning?',
		start: legacy ? 'Start time' : 'Starts',
		end: legacy ? 'End time' : 'Ends',
		save: legacy ? 'Create and open task' : 'Save event',
	},
	'zh-CN': {
		dialog: legacy ? '安排一项任务' : '新建安排',
		title: legacy ? '想安排什么事情？' : '要安排什么？',
		start: '开始时间',
		end: '结束时间',
		save: legacy ? '创建并查看任务' : '保存安排',
	},
}
const projectTask = (id) => '/projects/' + id + '/tasks'
const taskRoute = (id) => '/tasks/' + id
const calendarRoute = (id, day, at) =>
	'/calendar?' + new URLSearchParams({ view: 'day', date: day, project: String(id), at, zoom: '100' })
const make = (person, project, data) => person.api(projectTask(project), data, 'POST', [201])
const newProject = (person, title) => person.api('/projects', { title }, 'POST', [201])
const grant = (person, project, username, permission) =>
	person.request('/projects/' + project + '/users', { username, permission }, 'POST', [201])

async function go(person, path, ready) {
	active = person.page
	for (let attempt = 0; ; attempt++) {
		const assets = assetFailures.get(active)
		const before = assets?.length
		try {
			await person.page.goto(origin + path, { waitUntil: 'domcontentloaded' })
			await ready?.()
			return
		} catch (error) {
			const interrupted = assets?.slice(before).some(([, failure]) => failure === 'net::ERR_NETWORK_CHANGED')
			if (attempt === 2 || (!interrupted && !error.message.includes('ERR_NETWORK_CHANGED'))) throw error
			console.log(version, 'ERR_NETWORK_CHANGED during read navigation', attempt + 1)
		}
	}
}
async function shot(page, name) {
	await page.evaluate(() => document.fonts.ready)
	await page.screenshot({ path: join(output, name + '.png'), animations: 'disabled' })
}
function cell(page, day, hour) {
	const column = page.locator('[data-timeline-date="' + day + '"]')
	return legacy
		? column.locator('.calendar-time-slot[data-slot-minute="' + hour * 60 + '"]')
		: column.locator('[data-cell$="-' + hour + '"]')
}
function form(person) {
	return person.page.getByRole('dialog', { name: person.words.dialog, exact: true })
}
async function assertTimes(person, first, last) {
	const dialog = form(person)
	await expect(dialog).toHaveCount(1)
	await expect(dialog.getByLabel(person.words.start, { exact: true })).toHaveValue(first)
	await expect(dialog.getByLabel(person.words.end, { exact: true })).toHaveValue(last)
	return dialog
}
async function point(locator, fraction = 0.4) {
	await locator.scrollIntoViewIfNeeded()
	const bounds = await locator.boundingBox()
	assert.ok(bounds)
	return { x: bounds.x + bounds.width * 0.64, y: bounds.y + bounds.height * fraction }
}
async function drag(page, from, to) {
	await page.mouse.move(from.x, from.y)
	await page.mouse.down()
	await page.mouse.move(to.x, to.y, { steps: 8 })
	await page.mouse.up()
}
async function touch(page, from, to) {
	const cdp = await page.context().newCDPSession(page)
	try {
		await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [from] })
		for (let step = 1; step <= 8; step++)
			await cdp.send('Input.dispatchTouchEvent', {
				type: 'touchMove',
				touchPoints: [{ x: from.x + ((to.x - from.x) * step) / 8, y: from.y + ((to.y - from.y) * step) / 8 }],
			})
		await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
	} finally {
		await cdp.detach()
	}
}
async function create(person, owner, project, title, first, last, tap = false) {
	const dialog = form(person)
	await dialog.getByPlaceholder(person.words.title, { exact: true }).fill(title)
	await dialog.getByRole('combobox').first().selectOption(String(project))
	const receipt = person.page.waitForResponse(
		(response) =>
			response.request().method() === 'POST' &&
			new URL(response.url()).pathname === '/api/v2' + projectTask(project),
	)
	const submit = button(dialog, person.words.save)
	await (tap ? submit.tap() : submit.click())
	const response = await receipt
	assert.equal(response.status(), 201, 'one browser creation receipt')
	const { id } = await response.json()
	const stored = await owner.api(taskRoute(id))
	assert.equal(stored.title, title)
	assert.equal(stored.project_id, project)
	assert.equal(Date.parse(stored.start_date), Date.parse(first))
	assert.equal(Date.parse(stored.end_date), Date.parse(last))
	return stored
}

async function schedule() {
	const owner = await actor('mapper')
	const editor = await actor('editor')
	const source = await newProject(owner, 'Laboratory window · read only')
	const target = await newProject(owner, 'Fieldwork · accepted measurements')
	const privateProject = await newProject(owner, 'Closed area · private measurements')
	await grant(owner, source.id, 'editor', 0)
	await grant(owner, target.id, 'editor', 1)

	stage = 'desktop upward selection and cross-project save'
	const date = '2031-06-16'
	await go(editor, calendarRoute(source.id, date, '14:00'))
	const lower = cell(editor.page, date, 15)
	const upper = cell(editor.page, date, 14)
	const from = await point(lower, 0.59)
	const to = await point(upper, 0.34)
	await drag(editor.page, from, to)
	const desktop = await assertTimes(editor, date + 'T14:15', date + 'T15:45')
	const projectOptions = desktop.getByRole('combobox').first().locator('option')
	await expect(projectOptions.filter({ hasText: target.title })).toHaveCount(1)
	await expect(projectOptions.filter({ hasText: source.title })).toHaveCount(0)
	await expect(projectOptions.filter({ hasText: privateProject.title })).toHaveCount(0)
	await shot(editor.page, '1440-upward-selection')
	const saved = await create(
		editor,
		owner,
		target.id,
		'Cross-project range from the calendar',
		date + 'T14:15:00+08:00',
		date + 'T15:45:00+08:00',
	)
	assert.deepEqual(editor.writes, [['POST', '/api/v2' + projectTask(target.id)]])
	await expect(form(editor)).toHaveCount(0)
	await editor.request(
		projectTask(source.id),
		{ title: 'Forbidden write on read-only schedule' },
		'POST',
		[403, 404],
	)
	await editor.request(taskRoute(saved.id), undefined, 'GET', [200])
	results.crossProject = {
		source: 'read only',
		target: 'write allowed',
		private: 'absent',
		taskWrites: editor.writes.length,
	}

	stage = 'keyboard End on Lord Howe transition'
	await editor.settings({ timezone: 'Australia/Lord_Howe' })
	const shortDay = '2026-10-04'
	await go(editor, calendarRoute(target.id, shortDay, '09:00'))
	const last = cell(editor.page, shortDay, 23)
	await cell(editor.page, shortDay, 9).focus()
	await editor.page.keyboard.press('End')
	await expect(last).toBeFocused()
	const sizes = await Promise.all([cell(editor.page, shortDay, 0).boundingBox(), last.boundingBox()])
	assert.ok(sizes[0] && sizes[1] && Math.abs(sizes[0].height / 2 - sizes[1].height) < 1)
	await editor.page.keyboard.press('Enter')
	await assertTimes(editor, shortDay + 'T23:30', '2026-10-05T00:00')
	await shot(editor.page, '1440-lord-howe-keyboard')
	await editor.page.keyboard.press('Escape')
	await expect(form(editor)).toHaveCount(0)
	if (!legacy) await expect(last).toBeFocused()
	const focusReturned = await last.evaluate((element) => document.activeElement === element)
	results.keyboard = { hours: 23.5, lastStart: '23:30', end: '00:00', focusReturned }
	assert.deepEqual(editor.errors, [])
	await editor.context.close()

	stage = 'Chinese phone tap and selection gesture'
	const phone = await actor('editor', 390, 'zh-CN')
	await go(phone, calendarRoute(target.id, date, '09:00'))
	const tapAt = await point(cell(phone.page, date, 9), 0.43)
	await phone.page.touchscreen.tap(tapAt.x, tapAt.y)
	const mobile = await assertTimes(phone, date + 'T09:15', date + 'T09:45')
	await shot(phone.page, '390-tap-selection')
	await expect(mobile.getByRole('combobox').first()).toHaveValue(String(target.id))
	await create(
		phone,
		owner,
		target.id,
		'Phone schedule',
		date + 'T09:15:00+08:00',
		date + 'T09:45:00+08:00',
		true,
	)
	assert.equal(phone.writes.length, 1)
	await go(phone, calendarRoute(target.id, date, '11:00'))
	const axis = phone.page.locator(legacy ? '.calendar-time-scroll' : '.viewport')
	const swipeFrom = await point(cell(phone.page, date, 12), 0.52)
	const swipeTo = await point(cell(phone.page, date, 11), 0.29)
	const scrollTop = await axis.evaluate((element) => element.scrollTop)
	await touch(phone.page, swipeFrom, swipeTo)
	await expect.poll(() => axis.evaluate((element) => element.scrollTop)).toBeGreaterThan(scrollTop)
	await expect(form(phone)).toHaveCount(0)
	if (!legacy) {
		const toggle = phone.page.getByRole('button', { name: '拖动选择时段', exact: true })
		await axis.evaluate(
			(element) =>
				new Promise((resolve) => {
					let frames = 0,
						prior = element.scrollTop
					function settled() {
						frames = prior === element.scrollTop ? frames + 1 : 0
						prior = element.scrollTop
						if (frames === 8) resolve()
						else requestAnimationFrame(settled)
					}
					requestAnimationFrame(settled)
				}),
		)
		await toggle.tap()
		await expect(toggle).toHaveAttribute('aria-pressed', 'true')
		const pickFrom = await point(cell(phone.page, date, 12), 0.58)
		const pickTo = await point(cell(phone.page, date, 11), 0.3)
		await touch(phone.page, pickFrom, pickTo)
		await assertTimes(phone, date + 'T11:15', date + 'T12:45')
		await shot(phone.page, '390-touch-range')
		await phone.page.keyboard.press('Escape')
		await expect(form(phone)).toHaveCount(0)
		await expect(toggle).toHaveAttribute('aria-pressed', 'false')
	}
	assert.equal(phone.writes.length, 1)
	results.touch = {
		regularTap: '09:15–09:45',
		scroll: 'no form',
		explicitRange: !legacy,
		writes: phone.writes.length,
	}

	stage = 'revoke project access while the form is open'
	await go(phone, calendarRoute(target.id, date, '16:00'))
	const late = await point(cell(phone.page, date, 16))
	await phone.page.touchscreen.tap(late.x, late.y)
	const retained = await assertTimes(phone, date + 'T16:15', date + 'T16:45')
	const title = retained.getByPlaceholder(phone.words.title, { exact: true })
	const unsaved = 'Keep draft when the project grant is revoked'
	await title.fill(unsaved)
	await owner.request('/projects/' + target.id + '/users/editor', undefined, 'DELETE', [204])
	const revoked = await phone.request(taskRoute(saved.id), undefined, 'GET', [403, 404])
	const submit = button(retained, phone.words.save)
	let denied
	if (await submit.isEnabled()) {
		const answer = phone.page
			.waitForResponse(
				(response) =>
					response.request().method() === 'POST' &&
					new URL(response.url()).pathname === '/api/v2' + projectTask(target.id),
				{ timeout: 5000 },
			)
			.catch(() => undefined)
		await submit.tap({ timeout: 3000 }).catch(async (error) => {
			if (await submit.isEnabled()) throw error
		})
		denied = (await answer)?.status()
		if (denied) assert.ok([403, 404].includes(denied))
	}
	await expect(title).toHaveValue(unsaved)
	const targetWrites = phone.writes.length - 1
	assert.equal(targetWrites, denied ? 1 : 0)
	if (!denied) await expect(submit).toBeDisabled()
	const stored = await owner.api(projectTask(target.id))
	assert.deepEqual(stored.items.map((row) => row.title).sort(), [
		'Cross-project range from the calendar',
		'Phone schedule',
	])
	await shot(phone.page, '390-revoked-project-draft')
	results.revokedProject = {
		readStatus: revoked.status(),
		deniedWrite: denied ?? 'disabled',
		draftRetained: true,
	}
	assert.deepEqual(phone.errors, [])
	await phone.context.close()
	await owner.context.close()
}

function civilDay(offset) {
	const parts = new Intl.DateTimeFormat('sv-SE', {
		timeZone: 'America/New_York',
		year: 'numeric',
		month: '2-digit',
		day: '2-digit',
	}).format(new Date())
	const day = new Date(parts + 'T00:00:00Z')
	day.setUTCDate(day.getUTCDate() + offset)
	return day.toISOString().slice(0, 10)
}

async function density() {
	const owner = await actor('calendar-density', 320, 'zh-CN')
	const project = await newProject(owner, '东北岸水位和气象站')
	const date = '2031-06-18'
	const time = (hm) => date + 'T' + hm + ':00+08:00'
	const event = (title, first, last) =>
		make(owner, project.id, { title, start_date: time(first), end_date: time(last) })
	const short = await event('湿地自动记录仪两分钟校验与交接', '08:00', '08:02')
	for (let i = 1; i <= 8; i++) {
		await event('上午水位观测 ' + i, '09:00', '10:00')
		await event('中午泥沙记录 ' + i, '12:00', '13:00')
	}
	stage = '320 timeline short event and two separate overlap groups'
	await go(owner, calendarRoute(project.id, date, '08:00').replace('zoom=100', 'zoom=70'))
	const page = owner.page
	const column = page.locator('[data-timeline-date="' + date + '"]')
	const marker = legacy
		? column.locator('[data-task-id="' + short.id + '"]')
		: column.locator('[data-event^="' + short.id + ':"]')
	await expect(marker).toBeVisible()
	await expect(marker).toHaveAttribute('aria-label', /08:00.*08:02/)
	const stamp = marker.locator(legacy ? '.calendar-event-time' : 'small')
	const [card, printed] = await Promise.all([marker.boundingBox(), stamp.boundingBox()])
	assert.ok(card && printed && printed.height > 8 && printed.y + printed.height <= card.y + card.height + 1)
	const groups = column.locator(legacy ? '.calendar-time-overflow' : 'button.overflow')
	await expect(groups).toHaveCount(2)
	const groupCounts = await groups.evaluateAll((items) =>
		items.map((element) => Number(element.getAttribute('aria-label')?.match(/\d+/)?.[0])),
	)
	assert.ok(groupCounts.every((hidden) => hidden >= 2 && hidden <= 8))
	assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
	await shot(page, '320-dense-timeline')
	await groups.first().tap()
	if (legacy) {
		const agenda = page.locator('#calendar-selected-day [data-agenda-date="' + date + '"]')
		await expect(agenda.locator('.calendar-event')).toHaveCount(17)
		await expect(agenda.getByText('中午泥沙记录 8', { exact: true })).toBeVisible()
	} else {
		const agenda = page.locator('dialog[open]')
		await expect(agenda.getByText(/^上午水位观测 \d$/)).toHaveCount(groupCounts[0])
		await expect(agenda.getByText(/^中午泥沙记录 \d$/)).toHaveCount(0)
		await agenda.getByRole('button', { name: '查看当天全部安排', exact: true }).tap()
		await expect(agenda.getByText(/^中午泥沙记录 \d$/)).toHaveCount(8)
	}
	await shot(page, '320-dense-full-day')
	assert.deepEqual(owner.writes, [])
	assert.deepEqual(owner.errors, [])
	results.density = {
		groups: groupCounts,
		fullDay: 17,
		shortEvent: '08:00–08:02',
		onlyClickedGroup: !legacy,
		writes: 0,
	}
	await owner.context.close()
}

async function upcoming() {
	const owner = await actor('mapper', 1440, 'en', 'America/New_York')
	const reader = await actor('calendar-reader', 320, 'en', 'America/New_York')
	const owned = await newProject(owner, 'Upcoming · laboratory calendar')
	const writable = await newProject(reader, 'Upcoming · field diary')
	const privateProject = await newProject(owner, 'Upcoming · private')
	await grant(owner, owned.id, 'calendar-reader', 0)
	const from = '2026-03-08T05:00:00.000Z'
	const to = '2026-03-09T04:00:00.000Z'
	const sample = [
		[owner, owned.id, 'Due exactly at the start', from],
		[owner, owned.id, 'Before the first local midnight', '2026-03-08T04:59:59Z'],
		[owner, owned.id, 'Due exactly at the next midnight', to],
		[owner, owned.id, 'Read-only morning deadline', '2026-03-08T08:30:00Z'],
		[reader, writable.id, 'Editable late evening deadline', '2026-03-09T03:59:00Z'],
		[reader, writable.id, 'No deadline in the field diary', undefined],
		[owner, owned.id, 'Already completed in the range', '2026-03-08T13:00:00Z', true],
		[owner, privateProject.id, 'Private deadline in the range', '2026-03-08T13:00:00Z'],
	]
	for (const [person, project, title, due_date, done] of sample)
		await make(person, project, { title, due_date, done })

	stage = 'Upcoming on the New York spring date boundary'
	const path = '/tasks/by/upcoming?' + new URLSearchParams({ from, to })
	await go(reader, path)
	const page = reader.page
	const entry = (title) => page.getByText(title, { exact: true })
	await expect(entry('Read-only morning deadline')).toBeVisible()
	await expect(entry('Editable late evening deadline')).toBeVisible()
	for (const title of [
		'Due exactly at the start',
		'Before the first local midnight',
		'Due exactly at the next midnight',
		'No deadline in the field diary',
		'Already completed in the range',
		'Private deadline in the range',
	])
		await expect(entry(title)).toHaveCount(0)
	await shot(page, '320-upcoming-spring-window')
	const earlier = page.getByText(legacy ? 'Show overdue tasks' : 'Include earlier tasks', { exact: true })
	const undated = page.getByText(legacy ? 'Show tasks without date' : 'Include undated', { exact: true })
	await earlier.tap()
	await expect(entry('Before the first local midnight')).toBeVisible()
	await earlier.tap()
	await expect(entry('Before the first local midnight')).toHaveCount(0)
	await undated.tap()
	await expect(entry('No deadline in the field diary')).toBeVisible()
	await undated.tap()
	await expect(entry('No deadline in the field diary')).toHaveCount(0)
	await expect(entry('Private deadline in the range')).toHaveCount(0)
	if (!legacy) {
		await button(page, 'Choose dates').tap()
		const dates = page.getByRole('dialog', { name: 'Choose dates', exact: true })
		await expect(dates.getByLabel('First day', { exact: true })).toHaveValue('2026-03-08')
		await expect(dates.getByLabel('Last day, inclusive', { exact: true })).toHaveValue('2026-03-08')
		await button(dates, 'Apply').tap()
		await expect(entry('Due exactly at the start')).toBeVisible()
		await expect(entry('Due exactly at the next midnight')).toHaveCount(0)
	}

	stage = 'Upcoming today, tomorrow and undated ordering'
	for (const [title, day] of [
		['Deadline today in New York', civilDay(0)],
		['Deadline tomorrow in New York', civilDay(1)],
	])
		await make(reader, writable.id, { title, due_date: day + 'T16:00:00Z' })
	await go(
		reader,
		'/tasks/by/upcoming?' + new URLSearchParams({ from: 'now/d', to: 'now/d+2d', showNulls: 'true' }),
	)
	const today = entry('Deadline today in New York')
	const tomorrow = entry('Deadline tomorrow in New York')
	const noDate = entry('No deadline in the field diary')
	const group = legacy ? 'section.task-group' : 'section.group'
	await expect(
		today.locator('xpath=ancestor::section[contains(@class, "group")][1]').locator('h2'),
	).toContainText('Today')
	await expect(
		tomorrow.locator('xpath=ancestor::section[contains(@class, "group")][1]').locator('h2'),
	).toContainText('Tomorrow')
	await expect(
		noDate.locator('xpath=ancestor::section[contains(@class, "group")][1]').locator('h2'),
	).toContainText(/No (deadline|due date)/i)
	await expect(page.locator(group).last()).toContainText('No deadline in the field diary')
	await shot(page, '320-upcoming-groups')
	assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true)
	if (!legacy) {
		stage = 'default seven-day window ending in a skipped local hour'
		await page.clock.setFixedTime(new Date('2026-03-01T07:30:12.005Z'))
		const range = page.waitForResponse(
			(response) =>
				response.ok() &&
				new URL(response.url()).pathname === '/api/v2/tasks' &&
				new URL(response.url()).searchParams.get('filter')?.includes("due_date < '2026-03-08T07:30:12.005Z'"),
		)
		await go(reader, '/tasks/by/upcoming')
		await range
		await expect(entry('Due exactly at the start')).toBeVisible()
		await expect(entry('Read-only morning deadline')).toHaveCount(0)
		await shot(page, '320-upcoming-relative-dst')
	}
	assert.equal(reader.writes.length, 0)
	assert.deepEqual(reader.errors, [])
	results.upcoming = {
		windowHours: 23,
		earlierToggle: true,
		undatedToggle: true,
		privateVisible: false,
		explicitStart: 'excluded',
		customDayFirstMidnight: legacy ? 'not checked' : 'included',
		skippedHourEnd: legacy ? 'not checked' : '03:30',
		writes: 0,
	}
	await reader.context.close()
	await owner.context.close()
}

try {
	if (suite === 'advanced') {
		results.advanced = await advancedCalendar({
			actor,
			go,
			shot,
			newProject,
			grant,
			calendarRoute,
			taskRoute,
			expect,
			legacy,
			step: (name) => {
				stage = name
			},
		})
	} else if (suite === 'reminder-create' || suite === 'reminder-inbox') {
		const check = suite === 'reminder-create' ? createReminder : openReminder
		results[suite] = await check({
			actor,
			go,
			shot,
			newProject,
			grant,
			calendarRoute,
			taskRoute,
			expect,
			legacy,
			step: (name) => (stage = name),
		})
	} else if (suite === 'quarter-hour') {
		results[suite] = await quarterHour({
			actor,
			go,
			shot,
			newProject,
			cell,
			assertTimes,
			create,
			expect,
			legacy,
			step: (name) => (stage = name),
		})
	} else if (suite === 'short-events') {
		results[suite] = await shortEvents({
			actor,
			go,
			shot,
			newProject,
			make,
			expect,
			legacy,
			step: (name) => (stage = name),
		})
	} else if (suite === 'mixed-week' || suite === 'month-keys' || suite === 'month-keys-widths') {
		const options = {
			actor,
			go,
			shot,
			newProject,
			make,
			expect,
			legacy,
			step: (name) => (stage = name),
		}
		if (suite === 'month-keys-widths') {
			results[suite] = []
			for (const [user, width, language] of [
				['mapper', 1440, 'en'],
				['editor', 390, 'zh-CN'],
				['reader', 320, 'en'],
			])
				results[suite].push({ width, language, ...(await calendarMonth(options, { user, width, language })) })
		} else {
			results[suite] = await (suite === 'mixed-week' ? calendarWeek : calendarMonth)(options)
		}
	} else if (suite === 'workspace') {
		stage = 'workspace mobile theme and navigation'
		results.workspace = await workspace({ actor, go, shot, newProject, make, expect, legacy })
	} else if (suite === 'workspace-empty') {
		stage = 'workspace first project and first task'
		results.workspaceEmpty = await workspaceEmpty({ actor, go, shot, make, expect, legacy })
	} else if (suite === 'workspace-access') {
		results.workspaceAccess = await workspaceAccess({
			actor,
			go,
			shot,
			newProject,
			make,
			grant,
			expect,
			legacy,
			password,
			step: (name) => (stage = name),
		})
	} else if (suite === 'civil' || suite === 'civil-widths') {
		const civilDependencies = {
			actor,
			go,
			shot,
			newProject,
			make,
			grant,
			calendarRoute,
			taskRoute,
			expect,
			legacy,
			step: (name) => {
				stage = name
			},
		}
		if (suite === 'civil') results.civil = await civil(civilDependencies)
		else {
			results.civil = []
			const viewports = [
				['mapper', 1440, 'en'],
				['editor', 390, 'zh-CN'],
				['reader', 320, 'en'],
			].filter(
				([, width]) => !process.env.CALENDAR_CIVIL_WIDTH || width === +process.env.CALENDAR_CIVIL_WIDTH,
			)
			for (const [user, width, language] of viewports)
				results.civil.push(await civil(civilDependencies, { user, width, language, fromMonth: true }))
		}
	} else if (suite === 'upcoming-page' || suite === 'upcoming-receipt') {
		results.upcomingPage = await upcomingPage({
			actor,
			go,
			shot,
			newProject,
			make,
			grant,
			taskRoute,
			expect,
			legacy,
			lostReceipt: suite === 'upcoming-receipt',
			step: (name) => {
				stage = name
			},
		})
	} else if (suite === 'connection') {
		results.connection = await connection({
			actor,
			go,
			shot,
			newProject,
			make,
			calendarRoute,
			expect,
			legacy,
			step: (name) => {
				stage = name
			},
		})
	} else if (suite === 'continuity') {
		results.continuity = await calendarContinuity({
			actor,
			go,
			shot,
			newProject,
			make,
			expect,
			legacy,
			step: (name) => {
				stage = name
			},
		})
	} else if (
		suite === 'wall-time' ||
		suite === 'toolbar' ||
		suite === 'civil-create' ||
		suite === 'month-create' ||
		suite === 'dense-work'
	) {
		const check = {
			'wall-time': calendarWallTime,
			toolbar: calendarToolbar,
			'civil-create': calendarCivilCreate,
			'month-create': calendarMonthCreate,
			'dense-work': calendarDense,
		}[suite]
		results[suite] = await check({
			actor,
			go,
			shot,
			newProject,
			make,
			grant,
			calendarRoute,
			taskRoute,
			expect,
			legacy,
			step: (name) => (stage = name),
		})
	} else await { schedule, upcoming, density }[suite]()
	await writeFile(join(output, 'summary.json'), JSON.stringify(results, null, 2) + '\n')
	console.log(version, 'PASS', suite, JSON.stringify(results))
} catch (error) {
	console.error(version, 'FAIL', stage, error.message)
	const assets = assetFailures.get(active)
	if (assets?.length)
		console.error(version, 'asset failures', assets.length, JSON.stringify(assets.slice(0, 4)))
	const reads = readFailures.get(active)
	if (reads?.length) console.error(version, 'read failures', JSON.stringify(reads.slice(-12)))
	await active
		?.screenshot({ path: join(output, 'failure.png'), animations: 'disabled', timeout: 2000 })
		.catch(() => {})
	process.exitCode = 1
} finally {
	await browser.close()
}
