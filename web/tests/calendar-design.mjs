/** The isolated launcher in docs/rewrite/CALENDAR-CHECKS.md restores
 * synthetic reference data to a new lab database before each run. */
import assert from 'node:assert/strict'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { randomBytes } from 'node:crypto'
import { chromium, firefox, webkit, expect as playwrightExpect } from '@playwright/test'

const { LAB_DATABASE, LAB_ORIGIN: url, CALENDAR_EVIDENCE: out, ENGINE, SUITE } = process.env
assert.ok(out && /^http:\/\/127\.0\.0\.1:\d+$/.test(url))
assert.match(LAB_DATABASE, /^rehearsal_[0-9a-f]{12}_b$/)
assert.ok(!process.env.DATABASE_URL)
const expect = playwrightExpect.configure({ timeout: 15000 })
const browser = await { chromium, firefox, webkit }[ENGINE].launch({
	executablePath: process.env.BROWSER_PATH,
})
const errors = []
console.log(ENGINE, browser.version(), SUITE)
async function account(username) {
	const auth = { username, password: randomBytes(22).toString('hex') }
	let token
	async function api(path, body, method) {
		const r = await fetch(url + '/api/v2' + path, {
			redirect: 'error',
			method: method ?? (body ? 'POST' : 'GET'),
			headers: { 'content-type': 'application/json', ...(token && { authorization: 'Bearer ' + token }) },
			body: body && JSON.stringify(body),
		})
		assert.ok(r.ok, 'Fixture API ' + r.status + ' on ' + path.split('/')[1])
		const raw = await r.text()
		return raw ? JSON.parse(raw) : undefined
	}
	await api('/register', { ...auth, email: username.toLowerCase() + '@example.test', language: 'zh-CN' })
	token = (await api('/login', auth)).token
	return { api, auth, me: await api('/user') }
}

const zone = 'America/New_York'
const date = '2031-06-16',
	next = '2031-06-17',
	spring = '2031-03-09',
	fall = '2031-11-02'
const wall = (at, day = date, offset = '-04:00') => day + 'T' + at + ':00' + offset
async function seed() {
	const person = await account('Almanac')
	const { api } = person
	await api('/user/settings/general', { timezone: zone, week_start: 1 }, 'PATCH')
	const project = await api('/projects', { title: '秦岭观测站 · 夏季外业与通讯保障' })
	const add = (title, body) => api('/projects/' + project.id + '/tasks', { title, ...body })
	const meeting = (title, day, start, end, color) =>
		add(title, { start_date: wall(start, day), end_date: wall(end, day), hex_color: color })
	const anchor = await add('北坡样带联合巡护', {
		all_day: true,
		all_day_start: date,
		all_day_end: '2031-06-19',
		hex_color: '00587e',
	})
	const short = await add('校验雨量计 · 两分钟对表', {
		start_date: wall('08:00'),
		end_date: wall('08:02'),
		priority: 4,
		hex_color: '007069',
	})
	const point = await add('提交早班观测报告', { due_date: wall('09:00'), hex_color: 'cc6c13', priority: 3 })
	await meeting('西支流巡测', date, '10:00', '11:30', '3a5bb0')
	await meeting('传感器交接', date, '10:15', '11:45', 'c0571b')
	for (let i = 1; i <= 8; i++) await meeting('并行样地核查 ' + i, date, '12:00', '12:52', '5e448d')
	const night = await add('夜间取样与交接', {
		start_date: wall('23:47'),
		end_date: wall('00:20', next),
		hex_color: '6b5191',
	})
	const midnight = await add('零点数据封存', { due_date: wall('00:00', '2031-06-18') })
	for (const [d, title, start, end, color] of [
		[17, '山口站设备回收', '08:20', '10:15', '88611f'],
		[17, '剖面制图', '11:30', '12:30', '2b865c'],
		[17, '接收巡护记录', '15:00', '16:00', '254390'],
		[18, '补测沿线流量', '10:15', '11:45', '3a5bb0'],
		[18, '水位记录比对', '12:45', '14:30', '2c7e82'],
		[19, '南岸徒步踏勘', '09:00', '11:30', '2a7f62'],
		[19, '镜头维护', '13:00', '14:30', 'b7592d'],
		[20, '通讯联测', '08:00', '09:20', '776494'],
		[20, '驻地汇报', '11:00', '12:30', '2a7f62'],
		[21, '归还仪器', '12:00', '13:00', '6b5191'],
	])
		await meeting(title, '2031-06-' + d, start, end, color)
	await add('回传无人机航拍成果', { due_date: wall('14:20', next) })
	await add('整理备用数字高程模型、远程感应地图与西南侧样带勘测成果', {
		due_date: wall('17:00', next),
		priority: 4,
	})
	await add('发出返程通知', { due_date: wall('11:00', '2031-06-19') })
	await add('提交验收单', { due_date: wall('15:00', '2031-06-20') })
	await add('待定返程物料', { priority: 3 })
	await add('春季采样', { start_date: wall('01:50', spring, '-05:00'), end_date: wall('03:10', spring) })
	await add('第一次校时', { due_date: wall('01:30', fall) })
	await add('第二次校时', { due_date: wall('01:30', fall, '-05:00') })
	return { ...person, project, short, night, anchor, point, midnight }
}
const dest = (person, view, at = '09:00', day = date, days = 7, zoom = 100) =>
	'/calendar?date=' +
	day +
	'&project=' +
	person.project.id +
	(view ? '&view=' + view : '') +
	'&at=' +
	at +
	'&days=' +
	days +
	'&zoom=' +
	zoom
const upcoming = '/tasks/by/upcoming?from=2031-06-16&to=2031-06-23&showOverdue=false'
const sessions = new WeakMap()
const btn = (locator, name) => locator.getByRole('button', { name, exact: true })
async function open(
	person,
	width,
	height,
	path,
	{ en = false, tone = 'light', record = false, scale = 100, reduced = false, forced = false } = {},
) {
	const touch = width < 600 || height < 500
	const context = await browser.newContext({
		storageState: sessions.get(person.auth),
		locale: en ? 'en-US' : 'zh-CN',
		viewport: { width, height },
		hasTouch: touch,
		isMobile: touch && ENGINE !== 'firefox',
		timezoneId: 'Asia/Shanghai',
		serviceWorkers: 'block',
		reducedMotion: reduced ? 'reduce' : 'no-preference',
		recordVideo: record ? { dir: out, size: { width, height } } : undefined,
		forcedColors: forced ? 'active' : 'none',
	})
	if (!sessions.has(person.auth)) {
		const login = await context.request.post(url + '/api/v2/login', { data: person.auth })
		assert.equal(login.status(), 200)
	}
	const p = await context.newPage()
	p.setDefaultTimeout(20000)
	const failed = new Set()
	p.on('requestfailed', (r) => {
		const code = r.failure()?.errorText
		failed.add(r.resourceType() + ' ' + (/^net::[A-Z_]{1,60}$/.test(code) ? code : 'failed'))
	})
	const gets = [],
		posts = []
	p.on('pageerror', (e) => errors.push(/^[A-Za-z ]{1,40}$/.test(e.name) ? e.name : 'PageError'))
	await p.route('**/*', (route) =>
		new URL(route.request().url()).origin === url ? route.continue() : route.abort(),
	)
	p.on('response', (response) => {
		if (response.status() >= 400)
			console.log(width, response.status(), new URL(response.url()).pathname.split('/').slice(0, 4).join('/'))
	})
	p.on('request', (req) => {
		const target = new URL(req.url())
		if (target.origin !== url && !['data:', 'blob:'].includes(target.protocol)) errors.push('external')
		if (target.pathname.endsWith('/tasks/calendar')) gets.push(Object.fromEntries(target.searchParams))
		if (req.method() === 'POST' && target.pathname.endsWith('/tasks')) posts.push(1)
	})
	await p.addInitScript(
		({ id, tone, en, scale }) => {
			if (en)
				for (const lang of ['auto', 'en', 'zh-CN'])
					localStorage.setItem('astering.ui.person.' + id + '.lang.' + lang, 'en')
			for (const theme of ['auto', 'light', 'dark', 'stars'])
				localStorage.setItem('astering.ui.person.' + id + '.theme.' + theme, tone)
			if (scale !== 100)
				window.addEventListener(
					'DOMContentLoaded',
					() => (document.documentElement.style.fontSize = scale + '%'),
				)
		},
		{ id: person.me.id, tone, en, scale },
	)
	await p.goto(url + path)
	const root = p.locator('.calendar-screen')
	const modal = p.locator('dialog[open]')
	const vp = root.locator('.viewport')
	const event = (t) => root.locator('[data-event^="' + t.id + ':"]')
	const tap = (target) => (touch ? target.tap() : target.click())
	const go = async (view) => {
		const selector = root.locator('.top select')
		if (await selector.count()) await selector.selectOption(view)
		else await tap(btn(root, { week: '周', day: '日', agenda: '议程', month: '月' }[view]))
	}
	try {
		await root.waitFor()
	} catch (e) {
		console.log('Calendar initialization', {
			width,
			failed: Array.from(failed),
			errors,
			queries: gets.length,
		})
		throw e
	}
	sessions.set(person.auth, { cookies: await context.cookies(), origins: [] })
	return { p, context, gets, posts, root, modal, vp, tap, event, go }
}

async function shot(p, tag, strict = true) {
	await p.evaluate(() => document.fonts.ready)
	await p.waitForTimeout(140)
	const info = await p.evaluate(() => {
		const first = (s) => document.querySelector(s)
		const els = (s) => [...document.querySelectorAll(s)]
		const roots = els(
			'body,.calendar-screen,.cal-controls,.calendar-content,.overview,.mobile,dialog[open],dialog[open] .inner,dialog[open] footer,.date-strip,.chart,aside',
		)
		const cards = els('.viewport .event,.viewport .overflow')
		const clipped = cards.filter((n) =>
			[...n.children].some(
				(child) =>
					child.getBoundingClientRect().bottom > n.getBoundingClientRect().bottom + 1 ||
					child.getBoundingClientRect().top < n.getBoundingClientRect().top - 1,
			),
		)
		const misses = els('.viewport .event small,.viewport .overflow small').filter(
			(c) => c.scrollWidth > c.clientWidth + 1 || c.scrollHeight > c.clientHeight + 1,
		)
		const vp = first('.viewport')
		return {
			area: first('.calendar-content').getBoundingClientRect().top,
			visible: vp ? vp.clientHeight - first('.heads').offsetHeight : null,
			overflow: roots.filter((n) => n.scrollWidth > n.clientWidth + 1).map((n) => n.className || n.tagName),
			clipped: clipped.length,
			times: misses.length,
			columns: vp ? [Math.round(vp.clientWidth), Math.round(vp.scrollWidth)] : undefined,
			dayWidth: first('.axis')?.clientWidth,
			events: cards.length,
			elided: els('.viewport .event b').filter(
				(b) => b.scrollWidth > b.clientWidth + 1 || b.scrollHeight > b.clientHeight + 1,
			).length,
		}
	})
	await p.screenshot({ path: join(out, tag + '.png') })
	console.log(tag, JSON.stringify(info))
	if (strict) {
		assert.deepEqual(info.overflow, [])
		assert.equal(info.clipped, 0)
		assert.equal(info.times, 0)
		if (info.visible !== null) assert.ok(info.visible >= 100)
	}
	assert.deepEqual(errors, [])
	return info
}
async function visual(person, strict = true) {
	for (const [width, height] of [
		[1440, 900],
		[390, 844],
		[320, 640],
	]) {
		const { p, context, root, event, go } = await open(person, width, height, dest(person, 'week'))
		const snap = (tag) => shot(p, 'design-' + width + '-' + tag, strict)
		await event(person.point).waitFor()
		await snap('week')
		await go('day')
		await expect(root.locator('.axis')).toHaveCount(1)
		await snap('day')
		await go('month')
		await root.locator('[data-day]').first().waitFor()
		await snap('month')
		await go('agenda')
		await root.locator('.agenda-list [data-task-id]').first().waitFor()
		await snap('agenda')
		await p.goto(url + dest(person, 'week', '09:00', date, 3))
		await expect(root.locator('.axis')).toHaveCount(3)
		const three = await snap('three')
		if (strict) assert.ok(three.columns[1] <= three.columns[0] + 1)
		await p.goto(url + dest(person, 'week', '01:30', fall, 3))
		await expect(root.locator('.axis')).toHaveCount(3)
		await snap('fold')
		await p.goto(url + upcoming)
		await root.locator('[data-upcoming]').first().waitFor()
		await snap('upcoming')
		sessions.set(person.auth, { cookies: await context.cookies(), origins: [] })
		await context.close()
	}
}

async function actions(person) {
	for (const width of [320, 390]) {
		const { p, context, gets, root, modal, vp, tap, event, go } = await open(
			person,
			width,
			width === 320 ? 640 : 844,
			dest(person, ''),
		)
		const snap = (name) => shot(p, 'tap-' + width + '-' + name)
		const dateButton = (day) => root.locator('[data-day="' + day + '"]')
		const today = btn(root, '今天')
		await root.locator('.agenda-list [data-task-id]').first().waitFor()
		await snap('agenda')
		const seen = gets.length
		await tap(dateButton(next))
		await expect(dateButton(next)).toHaveAttribute('aria-pressed', 'true')
		assert.equal(gets.length, seen)
		await go('month')
		await expect(dateButton(next)).toHaveAttribute('aria-pressed', 'true')
		const monthGets = gets.length
		await tap(dateButton(date))
		await expect(root.locator('aside [data-task-id="' + person.short.id + '"]')).toBeVisible()
		await tap(btn(root, '折为一周'))
		await expect(root.locator('[data-day]')).toHaveCount(7)
		await snap('fold-month')
		assert.equal(gets.length, monthGets)
		await go('3')
		await expect(root.locator('.axis')).toHaveCount(3)
		await expect(event(person.midnight)).toHaveAccessibleName('00:00 截止 · ' + person.midnight.title)
		await expect(event(person.night)).toHaveCount(2)
		await expect(event(person.night).first().locator('small')).toHaveText('23:47–24:00 →')
		await expect(event(person.night).last().locator('small')).toHaveText('← 00:00–00:20')
		const box = await snap('three')
		assert.ok(box.columns[1] <= box.columns[0] + 1)
		const threeGets = gets.length
		await tap(event(person.short))
		await expect(modal.getByText(person.short.title, { exact: true }).first()).toBeVisible()
		await p.goBack()
		await expect(modal).toHaveCount(0)
		await tap(root.locator('.overflow').filter({ hasText: '并行样地核查' }).first())
		await expect(modal.locator('[data-task-id]')).toHaveCount(8)
		await tap(btn(modal, '查看当天全部安排'))
		await expect(modal.locator('[data-task-id]')).toHaveCount(14)
		await tap(btn(modal, '关闭'))
		await expect(modal).toHaveCount(0)
		assert.equal(gets.length, threeGets)
		await go('14')
		await expect(root.locator('.axis')).toHaveCount(14)
		await go('week')
		await expect(root.locator('.axis')).toHaveCount(7)
		await go('day')
		await expect(root.locator('.axis')).toHaveCount(1)
		await tap(btn(root, '当天安排'))
		await expect(modal.locator('[data-task-id]')).toHaveCount(14)
		await tap(btn(modal, '关闭'))
		await tap(today)
		await expect(root.locator('.axis.today .now')).toBeInViewport()
		await vp.evaluate((n) => (n.scrollTop = n.scrollTop > n.scrollHeight / 3 ? 0 : n.scrollHeight))
		await tap(today)
		const line = root.locator('.axis.today .now')
		await expect(line).toBeInViewport()
		assert.ok(
			await line.evaluate(
				(n) =>
					n.getBoundingClientRect().top >=
					n.closest('.viewport').querySelector('.heads').getBoundingClientRect().bottom - 1,
			),
		)
		await snap('now')
		const checkToday = async (changeFilter) => {
			await line.evaluate((n) => {
				const vp = n.closest('.viewport')
				const y = n.getBoundingClientRect().top - vp.getBoundingClientRect().top + vp.scrollTop
				vp.scrollTop = y < vp.scrollHeight / 2 ? vp.scrollHeight : 0
			})
			await expect(line).not.toBeInViewport()
			await tap(btn(root, '下一段'))
			await expect(root.locator('.axis:not(.today)')).toHaveCount(1)
			if (changeFilter) {
				await tap(btn(root, '筛选'))
				await root.getByLabel('按项目筛选').selectOption('0')
				await expect.poll(() => gets.at(-1)?.project_id).toBeUndefined()
				await expect(root.locator('.axis:not(.today)')).toHaveCount(1)
				await tap(btn(root, '筛选'))
			}
			await tap(today)
			await expect(line).toBeInViewport()
			await snap(changeFilter ? 'return-filter' : 'return-today')
		}
		await checkToday(false)
		assert.ok(gets.every((g) => g.project_id === String(person.project.id) && g.timezone === zone))
		await checkToday(true)
		await p.goto(url + upcoming)
		const rows = root.locator('[data-upcoming]')
		await expect(rows).toHaveCount(6)
		await tap(btn(root, '选择起止日期'))
		await tap(btn(modal, '应用'))
		await expect(rows).toHaveCount(6)
		await tap(rows.first())
		await modal.waitFor()
		await p.goBack()
		await expect(modal).toHaveCount(0)
		await tap(root.locator('.open-day').first())
		await expect(root.locator('[data-timeline-date="' + date + '"]')).toBeVisible()
		await expect(event(person.point)).toBeInViewport()
		await p.goBack()
		await expect(rows).toHaveCount(6)
		await snap('upcoming')
		sessions.set(person.auth, { cookies: await context.cookies(), origins: [] })
		await context.close()
	}
	const { p, context, root } = await open(person, 1440, 900, upcoming)
	const rows = root.locator('[data-upcoming]')
	await rows.first().focus()
	await p.keyboard.press('j')
	await expect(rows.nth(1)).toBeFocused()
	await p.keyboard.press('k')
	await expect(rows.nth(0)).toBeFocused()
	await p.keyboard.press('x')
	await expect(rows).toHaveCount(5)
	assert.equal((await person.api('/tasks/' + person.point.id)).done, true)
	await shot(p, 'upcoming-complete')
	await context.close()
}

async function measure(person) {
	for (const [width, height] of [
		[1366, 800],
		[320, 640],
	]) {
		const { p, context, gets, root, tap } = await open(person, width, height, dest(person, 'week'))
		const heads = root.locator('.heading')
		await heads.first().waitFor()
		await p.evaluate(() => document.fonts.ready)
		await p.waitForTimeout(300)
		await p.evaluate(() => {
			const owner = Intl.DateTimeFormat.prototype
			const orig = Object.getOwnPropertyDescriptor(owner, 'format')
			window.count = []
			Object.defineProperty(owner, 'format', {
				configurable: true,
				get() {
					const actual = orig.get.call(this)
					return (...args) => {
						const value = actual(...args)
						window.count.push(value)
						return value
					}
				},
			})
		})
		const seen = gets.length
		for (const index of [1, 0, 1, 0]) {
			await tap(heads.nth(index))
			await expect(heads.nth(index)).toHaveClass(/current/)
		}
		const formats = await p.evaluate(() => window.count)
		console.log(width, 'format', formats.length, 'queries', gets.length - seen)
		assert.ok(formats.length < 48)
		assert.equal(gets.length, seen)
		sessions.set(person.auth, { cookies: await context.cookies(), origins: [] })
		await context.close()
	}
}

async function scaling(person, strict = true, touring = false) {
	for (const [width, height, opts] of [
		[320, 640, { scale: 200, tone: 'stars', en: true }],
		[390, 844, { scale: 150, tone: 'dark' }],
		[1440, 900, { scale: 125 }],
		[1366, 800, { reduced: true }],
		[430, 820, { forced: true }],
		[768, 915, {}],
		[1024, 760, { en: true }],
		[1280, 720, {}],
		[1920, 1080, {}],
		[2560, 1080, {}],
		[360, 720, {}],
	]) {
		if (touring === [320, 390, 1366, 1440].includes(width)) continue
		const { p, context, gets, root, modal, tap } = await open(
			person,
			width,
			height,
			dest(person, 'week', '09:00', date, 3),
			opts,
		)
		const cols = root.locator('.axis')
		await expect(cols).toHaveCount(3)
		const seen = gets.length
		const en = opts.en
		for (const scale of width === 320 || width === 390 || width === 1366 || width === 1440
			? [25, 40, 65, 75, 95, 100, 125, 155, 200, 250]
			: [100]) {
			const slider = root.locator('.zoom input')
			if (await slider.isVisible()) await slider.fill(String(scale))
			else if (scale !== 100 || [320, 390].includes(width)) {
				await tap(btn(root, en ? 'Display settings' : '显示设置'))
				await modal.getByRole('slider').fill(String(scale))
				await tap(btn(modal, en ? 'Done' : '完成'))
				await expect(modal).toHaveCount(0)
			}
			await shot(p, 'scale-' + width + '-' + scale, strict)
			const target = await root.locator('[data-cell="0-9"]').evaluate((cell) => {
				const vp = cell.closest('.viewport')
				const top = vp.querySelector('.heads').getBoundingClientRect().bottom
				const bottom = vp.getBoundingClientRect().bottom
				const y = cell.getBoundingClientRect().top
				return { visible: y >= top - 1 && y <= bottom - 1, delta: Math.round(y - (bottom + top) / 2) }
			})
			if (strict) assert.ok(target.visible, 'lost the requested hour after zoom')
			if (scale === 250) {
				console.log(width, scale, 'offset from center', target.delta)
				assert.ok(Math.abs(target.delta) <= 33)
			}
		}
		assert.equal(gets.length, seen, 'zoom must reuse existing window')
		sessions.set(person.auth, { cookies: await context.cookies(), origins: [] })
		await context.close()
	}
}

async function dragRange(page, width, slot, pace = 0) {
	const box = await slot.boundingBox()
	assert.ok(box)
	const x = Math.round(box.x + box.width / 2)
	const start = Math.round(box.y + 20),
		end = Math.round(box.y + 86)
	if (width < 500) {
		const cdp = await page.context().newCDPSession(page)
		const point = (type, y) =>
			cdp.send('Input.dispatchTouchEvent', { type, touchPoints: y ? [{ x, y, id: 1 }] : [] })
		await point('touchStart', start)
		for (let y = start + 6; y <= end; y += 6) {
			await point('touchMove', y)
			if (pace) await page.waitForTimeout(pace)
		}
		return async () => {
			await point('touchEnd')
			await cdp.detach()
		}
	}
	await page.mouse.move(x, end)
	await page.mouse.down()
	await page.mouse.move(x, start, { steps: 10 })
	return () => page.mouse.up()
}
async function createJourney(person) {
	const sizes = [
		[320, 640],
		[390, 844],
		[1440, 900],
	]
	for (const [width, height] of sizes) {
		const target = width === 320 ? '2031-06-22' : width === 390 ? '2031-06-23' : '2031-06-24'
		const { p, context, root, modal, tap, posts, event, vp } = await open(
			person,
			width,
			height,
			dest(person, 'day', '09:00', target),
		)
		const action = (name) => tap(btn(modal, name))
		const field = (label) => modal.getByLabel(label, { exact: true })
		const title = field('标题'),
			start = field('开始时间'),
			end = field('结束时间')
		const snap = (name) => shot(p, 'create-' + width + '-' + name)
		const slot = root.locator('[data-cell="0-9"]')
		const arm = btn(root, '拖动选择时段')
		const save = async (name, expectedStart, expectedEnd) => {
			await title.fill(name)
			const reply = p.waitForResponse(
				(r) =>
					r.request().method() === 'POST' && r.url().endsWith('/projects/' + person.project.id + '/tasks'),
			)
			await action('保存安排')
			const response = await reply
			assert.equal(response.status(), 201)
			const saved = await person.api('/tasks/' + (await response.json()).id)
			assert.equal(saved.title, name)
			assert.equal(Date.parse(saved.start_date), Date.parse(expectedStart))
			assert.equal(Date.parse(saved.end_date), Date.parse(expectedEnd))
			assert.equal(!!saved.all_day, false)
			await p.waitForURL((u) => u.searchParams.get('task') === String(saved.id))
			await p.goBack()
			await expect(modal).toHaveCount(0)
			await expect(event(saved).first()).toBeVisible()
			return saved
		}
		await slot.waitFor()
		await snap('empty')
		if (width < 500 && ENGINE !== 'chromium') {
			await tap(slot)
			await expect(start).toHaveValue(target + 'T09:30')
			await expect(end).toHaveValue(target + 'T10:00')
		} else {
			if (width < 500) {
				const startScroll = await vp.evaluate((n) => n.scrollTop)
				const cdp = await context.newCDPSession(p)
				const box = await vp.boundingBox()
				const x = Math.round(box.x + box.width * 0.7),
					y = Math.round(box.y + box.height * 0.8)
				const point = (type, at) =>
					cdp.send('Input.dispatchTouchEvent', { type, touchPoints: at ? [{ x, y: at, id: 1 }] : [] })
				await point('touchStart', y)
				for (let i = 1; i <= 5; i++) await point('touchMove', y - 20 * i)
				await point('touchEnd')
				await cdp.detach()
				await expect.poll(() => vp.evaluate((n) => n.scrollTop)).toBeGreaterThan(startScroll)
				await expect(modal).toHaveCount(0)
				await p.waitForTimeout(600)
				await vp.evaluate((n, y) => (n.scrollTop = y), startScroll)
				await tap(arm)
				await expect(arm).toHaveAttribute('aria-pressed', 'true')
			}
			const up = await dragRange(p, width, slot)
			await expect(root.locator('.preview strong')).toHaveText('09:15–10:30')
			await snap('drag')
			await up()
			await expect(start).toHaveValue(target + 'T09:15')
			await expect(end).toHaveValue(target + 'T10:30')
		}
		const first = await start.inputValue(),
			last = await end.inputValue()
		await title.fill('巡检接收器 · ' + width)
		await snap('draft')
		const saved = await save('巡检接收器 · ' + width, first + ':00-04:00', last + ':00-04:00')
		await snap('saved')
		if (width === 390) {
			await tap(event(saved).first())
			await expect(modal.getByText(saved.title, { exact: true }).first()).toBeVisible()
			await p.goBack()
			await expect(modal).toHaveCount(0)
			await p.goto(url + dest(person, 'day', '01:30', fall))
			await root.locator('.axis.shift').waitFor()
			await tap(btn(root, '新建安排'))
			await title.fill('重复时刻第二次校验')
			await start.fill(fall + 'T01:30')
			await end.fill(fall + 'T02:15')
			const offsets = modal
				.locator('select')
				.filter({ has: modal.page().locator('option[value="2031-11-02T06:30:00.000Z"]') })
			await expect(offsets).toHaveValue('')
			await action('保存安排')
			assert.equal(posts.length, 1)
			await offsets.selectOption('2031-11-02T06:30:00.000Z')
			await snap('offset')
			await save('重复时刻第二次校验', wall('01:30', fall, '-05:00'), wall('02:15', fall, '-05:00'))
			await p.goto(url + dest(person, 'day', '03:00', spring))
			await root.locator('.axis.shift').waitFor()
			await tap(btn(root, '新建安排'))
			await title.fill('春季采样确认')
			await start.fill(spring + 'T02:15')
			await end.fill(spring + 'T03:15')
			await expect(modal.getByText('该时间不存在')).toBeVisible()
			await action('保存安排')
			assert.equal(posts.length, 2)
			await snap('skipped')
			await start.fill(spring + 'T01:45')
			const crossed = await save('春季采样确认', wall('01:45', spring, '-05:00'), wall('03:15', spring))
			assert.equal(Date.parse(crossed.end_date) - Date.parse(crossed.start_date), 30 * 60000)
			await snap('spring')
		}
		if (width === 1440) {
			await vp.evaluate((n) => (n.scrollTop = 13 * 64))
			const free = root.locator('[data-cell="0-14"]')
			await free.focus()
			await p.keyboard.press('ArrowDown')
			await p.keyboard.press('Enter')
			await expect(start).toHaveValue(target + 'T15:00')
			await action('取消')
			await expect(modal).toHaveCount(0)
			const up = await dragRange(p, width, free)
			await p.keyboard.press('Escape')
			await up()
			await expect(modal).toHaveCount(0)
		}
		sessions.set(person.auth, { cookies: await context.cookies(), origins: [] })
		console.log(width, 'created', posts.length)
		await context.close()
	}
}

async function video(person) {
	assert.equal(ENGINE, 'chromium')
	const { p, context, root, modal, tap, go, event } = await open(person, 390, 844, dest(person, ''), {
		record: true,
	})
	const pause = (ms = 1000) => p.waitForTimeout(ms)
	await root.locator('.agenda-list [data-task-id]').first().waitFor()
	await pause(1400)
	await go('3')
	await expect(root.locator('.axis')).toHaveCount(3)
	await pause(1400)
	await tap(root.locator('.overflow').filter({ hasText: '并行样地核查' }).first())
	await expect(modal.locator('[data-task-id]')).toHaveCount(8)
	await pause(1300)
	await tap(btn(modal, '关闭'))
	await pause(520)
	await go('month')
	const day = '2031-06-23'
	const dateCell = root.locator('[data-day="' + day + '"]')
	await dateCell.waitFor()
	await pause(1000)
	await tap(dateCell)
	await expect(dateCell).toHaveAttribute('aria-pressed', 'true')
	await pause(900)
	await go('day')
	const free = root.locator('[data-cell="0-9"]')
	await free.waitFor()
	await pause(720)
	await tap(btn(root, '拖动选择时段'))
	await pause(750)
	const up = await dragRange(p, 390, free, 66)
	await expect(root.locator('.preview strong')).toHaveText('09:15–10:30')
	await pause(820)
	await up()
	const title = '巡检接收器'
	await modal.getByLabel('标题').waitFor()
	await pause(500)
	await modal.getByLabel('标题').fill(title)
	await pause(1100)
	const reply = p.waitForResponse(
		(r) => r.request().method() === 'POST' && r.url().endsWith('/projects/' + person.project.id + '/tasks'),
	)
	await tap(btn(modal, '保存安排'))
	const response = await reply
	assert.equal(response.status(), 201)
	const saved = await person.api('/tasks/' + (await response.json()).id)
	assert.equal(Date.parse(saved.start_date), Date.parse(wall('09:15', day)))
	assert.equal(Date.parse(saved.end_date), Date.parse(wall('10:30', day)))
	await expect(modal.getByText(title, { exact: true }).first()).toBeVisible()
	await pause(1250)
	await p.goBack()
	await expect(event(saved)).toBeVisible()
	await pause(1100)
	await tap(btn(root, '显示设置'))
	await pause(700)
	await modal.getByRole('slider').fill('135')
	await pause(700)
	await tap(btn(modal, '完成'))
	await pause(1100)
	await tap(btn(root, '当天安排'))
	await expect(modal.locator('[data-task-id="' + saved.id + '"]')).toBeVisible()
	await pause(1450)
	await tap(btn(modal, '关闭'))
	await pause(500)
	const clip = p.video()
	await context.close()
	await clip.saveAs(join(out, 'calendar.webm'))
	await clip.delete()
}

async function recovery(owner) {
	const { p, context, root, event, tap, go, gets } = await open(owner, 320, 640, dest(owner, 'week'))
	await event(owner.short).waitFor()
	let retries = 0
	let release
	const waiting = new Promise((resolve) => (release = resolve))
	const fail = async (route) => {
		retries++
		if (retries === 1) await waiting
		await route.fulfill({
			status: 503,
			contentType: 'application/json',
			body: JSON.stringify({ message: 'Temporary unavailability' }),
		})
	}
	await p.route('**/api/v2/tasks/calendar?*', fail)
	await go('day')
	await expect(root.getByText('正在读取日程…')).toBeVisible()
	await shot(p, 'loading')
	release()
	await expect(btn(root, '重试')).toBeVisible()
	assert.equal(retries, 2)
	await shot(p, 'failed')
	await p.unroute('**/api/v2/tasks/calendar?*', fail)
	await tap(btn(root, '重试'))
	await event(owner.short).waitFor()
	await shot(p, 'retried')
	const before = gets.length
	await context.setOffline(true)
	await tap(btn(root, '显示设置'))
	const modal = p.locator('dialog[open]')
	await modal.getByRole('slider').fill('140')
	await tap(btn(modal, '完成'))
	await event(owner.short).waitFor()
	await shot(p, 'offline-read')
	assert.equal(gets.length, before)
	await context.setOffline(false)
	await context.close()
	const viewer = await account('Observer')
	await viewer.api('/user/settings/general', { timezone: zone, week_start: 1 }, 'PATCH')
	const share = '/projects/' + owner.project.id + '/users'
	await owner.api(share, { username: viewer.auth.username, permission: 0 })
	const read = await open(viewer, 390, 844, dest(owner, 'day'))
	await read.event(owner.short).waitFor()
	await read.tap(btn(read.root, '新建安排'))
	await read.modal.waitFor()
	await expect(read.modal.locator('select option').filter({ hasText: owner.project.title })).toHaveCount(0)
	assert.equal(read.posts.length, 0)
	await shot(read.p, 'read-only')
	await read.p.keyboard.press('Escape')
	await expect(read.modal).toHaveCount(0)
	await read.p.goto(url + upcoming)
	await expect(read.root.locator('[data-upcoming]')).toHaveCount(6)
	await expect(read.root.locator('.mark')).toHaveCount(0)
	await read.p.goto(url + dest(owner, 'day'))
	await read.event(owner.short).waitFor()
	await owner.api(share + '/' + encodeURIComponent(viewer.auth.username), undefined, 'DELETE')
	await read.p.reload()
	await expect(btn(read.root, '清除筛选')).toBeVisible()
	await expect(read.root).not.toContainText(owner.project.title)
	await expect(read.root).not.toContainText(owner.short.title)
	await shot(read.p, 'revoked')
	await read.tap(btn(read.root, '清除筛选'))
	await read.root.locator('.axis').first().waitFor()
	await expect(read.event(owner.short)).toHaveCount(0)
	await shot(read.p, 'empty')
	await read.context.close()
}

async function extras(person) {
	const { p, context, root, tap, modal, posts, event } = await open(person, 320, 640, dest(person, 'week'))
	const field = (name) => modal.getByLabel(name)
	const action = (name) => tap(btn(modal, name))
	const submit = async () => {
		const reply = p.waitForResponse(
			(r) => r.request().method() === 'POST' && r.url().endsWith('/projects/' + person.project.id + '/tasks'),
		)
		await action('保存安排')
		const response = await reply
		assert.equal(response.status(), 201)
		const result = await person.api('/tasks/' + (await response.json()).id)
		await p.waitForURL((u) => u.searchParams.get('task') === String(result.id))
		await p.goBack()
		await expect(modal).toHaveCount(0)
		return result
	}
	await event(person.point).waitFor()
	await tap(btn(root, '新建安排'))
	await field('标题').fill('夜巡交接补录')
	await field('开始时间').fill(date + 'T23:30')
	await field('结束时间').fill(next + 'T00:15')
	await tap(modal.getByText('截止时间与备注'))
	await field('独立截止时间').fill(next + 'T00:00')
	await action('取消')
	await expect(btn(modal, '放弃')).toBeVisible()
	await action('继续编辑')
	await expect(field('标题')).toHaveValue('夜巡交接补录')
	await shot(p, 'night-draft')
	const cross = await submit()
	assert.equal(Date.parse(cross.start_date), Date.parse(wall('23:30')))
	assert.equal(Date.parse(cross.end_date), Date.parse(wall('00:15', next)))
	assert.equal(Date.parse(cross.due_date), Date.parse(wall('00:00', next)))
	assert.equal(Boolean(cross.all_day), false)
	await tap(btn(root, '当天安排'))
	await expect(modal.locator('[data-task-id="' + cross.id + '"]')).toHaveCount(1)
	await action('关闭')
	await tap(root.locator('.heading').nth(1))
	await tap(btn(root, '当天安排'))
	await expect(modal.locator('[data-task-id="' + cross.id + '"]')).toHaveCount(2)
	await shot(p, 'night-due')
	await action('关闭')
	await tap(btn(root, '新建安排'))
	await field('标题').fill('巡检资料交接')
	await modal.getByRole('switch').check()
	await field('最后一天').fill('2031-06-18')
	await tap(modal.getByText('截止时间与备注'))
	await field('独立截止时间').fill('2031-06-18T13:15')
	await field('地点与备注').fill('资料 A <sample> & 观测数据')
	await tap(modal.locator('summary').filter({ hasText: '提醒' }))
	await field('准确提醒时间').fill(next + 'T10:15')
	await action('添加相对提醒')
	await tap(modal.locator('summary').filter({ hasText: '重复' }))
	await field('重复方式').selectOption('regular')
	await field('重复单位').selectOption('week')
	await shot(p, 'all-day-draft')
	const all = await submit()
	assert.equal(all.all_day, true)
	assert.equal(all.all_day_start, next)
	assert.equal(all.all_day_end, '2031-06-19')
	assert.equal(all.repeat_after, 604800)
	assert.equal(all.reminders.length, 2)
	assert.ok(all.description.includes('&lt;sample&gt;'))
	assert.equal(posts.length, 2)
	await shot(p, 'all-day-readback')
	await context.close()
}

async function trace(person) {
	assert.equal(ENGINE, 'chromium')
	const { p, context, gets, root } = await open(person, 1440, 900, dest(person, 'week'))
	await root.locator('.heading').first().waitFor()
	await p.evaluate(() => document.fonts.ready)
	const cdp = await context.newCDPSession(p)
	const seen = gets.length
	await cdp.send('Profiler.enable')
	await cdp.send('Profiler.start')
	await p.evaluate(() => {
		window.framesSeen = []
		const draw = (t) => {
			window.framesSeen.push(Math.round(t))
			window.frameID = requestAnimationFrame(draw)
		}
		window.frameID = requestAnimationFrame(draw)
	})
	const marks = []
	const mark = async (title) => marks.push([title, await p.evaluate(() => performance.now())])
	await mark('选日')
	const heading = root.locator('.heading')
	for (let i = 0; i < 100; i++) await heading.nth(1 - (i % 2)).click()
	await mark('缩放')
	const track = root.locator('.zoom input')
	const box = await track.boundingBox()
	await p.mouse.move(box.x + box.width / 3, box.y + box.height / 2)
	await p.mouse.down()
	for (const dest of [1, 0, 1 / 3])
		await p.mouse.move(box.x + box.width * dest, box.y + box.height / 2, { steps: 32 })
	await p.mouse.up()
	await btn(root, '恢复 100%').click()
	await expect(track).toHaveValue('100')
	await mark('拖动')
	const slot = root.locator('[data-cell="6-10"]')
	const release = await dragRange(p, 1440, slot)
	await release()
	await btn(p.locator('dialog[open]'), '取消').click()
	await p.waitForTimeout(300)
	const { profile } = await cdp.send('Profiler.stop')
	for (const { callFrame: f } of profile.nodes) {
		f.url = f.url.match(/\/assets\/[\w.-]+\.js$/)?.[0] ?? ''
		if (!f.url && !/^\([\w ]+\)$/.test(f.functionName)) f.functionName = '(browser)'
	}
	const { frames, resources } = await p.evaluate(() => {
		cancelAnimationFrame(window.frameID)
		const resources = performance.getEntriesByType('resource').map((e) => {
			const path = new URL(e.name).pathname
			const name =
				path.match(/^\/assets\/([\w.-]+)$/)?.[1] ??
				(path.startsWith('/api/v2/') ? 'API ' + path.split('/')[3].replace(/[^a-z-]/g, '') : 'Other')
			return {
				name,
				start: Math.round(e.startTime),
				duration: Math.round(e.duration),
				bytes: e.encodedBodySize,
			}
		})
		return { frames: window.framesSeen, resources }
	})
	const gaps = frames.slice(1).map((t, i) => t - frames[i])
	const chart = 100 + resources.length * 18
	const end = Math.max(...resources.map((r) => r.start + r.duration), frames.at(-1))
	const x = (ms) => Math.round((ms * 930) / end) + 320
	const svg = [
		'<svg xmlns="http://www.w3.org/2000/svg" width="1340" height="' +
			(chart + 190) +
			'" style="background:white;font:13px system-ui;fill:#1b222b">',
	]
	const text = (value, left, top) => svg.push('<text x="' + left + '" y="' + top + '">' + value + '</text>')
	const bar = (left, top, w, h, color) =>
		svg.push(
			'<rect x="' +
				left +
				'" y="' +
				top +
				'" width="' +
				Math.max(1, w) +
				'" height="' +
				h +
				'" fill="' +
				color +
				'"/>',
		)
	text('Astering · 日历选日、连续缩放与时段拉选 · 本机 Chromium', 18, 24)
	for (let t = 0; t < end; t += Math.ceil(end / 9000) * 750) {
		bar(x(t), 52, 1, chart + 90, '#dadde0')
		text(t + ' ms', x(t), 44)
	}
	for (const [i, r] of resources.entries()) {
		text(r.name, 18, 68 + i * 18)
		bar(
			x(r.start),
			58 + i * 18,
			x(r.start + r.duration) - x(r.start),
			10,
			r.name.startsWith('API ') ? '#17774a' : '#126595',
		)
	}
	for (const [title, t] of marks) {
		bar(x(t), chart - 25, 1, 151, '#667685')
		text(title, x(t) + 4, chart - 8)
	}
	for (const ms of [16, 33, 66, 100]) {
		bar(320, chart + 126 - ms, 930, 1, '#c7c9cd')
		text(ms + ' ms', 244, chart + 130 - ms)
	}
	for (const [i, ms] of gaps.entries())
		bar(x(frames[i]), chart + 126 - Math.min(ms, 100), 2, Math.min(ms, 100), ms > 33 ? '#cc451b' : '#126595')
	text('红色为相邻帧间隔超过 33 ms，柱高在 100 ms 封顶。计时包含采样开销。', 18, chart + 170)
	svg.push('</svg>')
	writeFileSync(join(out, 'calendar.cpuprofile'), JSON.stringify(profile))
	writeFileSync(join(out, 'timing.json'), JSON.stringify({ resources, frames, marks }))
	writeFileSync(join(out, 'timing.svg'), svg.join('\n'))
	console.log(
		'Trace',
		JSON.stringify({
			frames: frames.length,
			over33: gaps.filter((t) => t > 33).length,
			max: Math.max(...gaps),
			queries: gets.length - seen,
		}),
	)
	assert.equal(gets.length, seen)
	await context.close()
}

try {
	const person = await seed()
	if (SUITE === 'visual' || SUITE === 'baseline') await visual(person, SUITE === 'visual')
	else if (SUITE === 'measure') await measure(person)
	else if (SUITE === 'scaling') await scaling(person)
	else if (SUITE === 'actions') await actions(person)
	else if (SUITE === 'create') await createJourney(person)
	else if (SUITE === 'video') await video(person)
	else if (SUITE === 'recovery') await recovery(person)
	else if (SUITE === 'extras') await extras(person)
	else if (SUITE === 'layouts') await scaling(person, true, true)
	else if (SUITE === 'trace') await trace(person)
	else throw new Error('Unknown calendar suite')
	assert.deepEqual(errors, [])
	console.log('PASS', ENGINE, SUITE)
} finally {
	await browser.close()
}
