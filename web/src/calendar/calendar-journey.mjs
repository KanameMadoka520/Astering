import { chromium, webkit, firefox, expect } from '@playwright/test'
import { readFileSync } from 'node:fs'
import assert from 'node:assert/strict'
// Run against a fresh loopback clone per engine as described in CALENDAR-UX.md.
// The launcher provides only a synthetic login and the local output directory.
const { base, password, engine, folder } = JSON.parse(readFileSync(0, 'utf-8'))
assert.ok(/^http:\/\/127\.0\.0\.1:\d+$/.test(base) && password && folder)
assert.ok(['chromium', 'webkit', 'firefox'].includes(engine))
const browser = await { chromium, webkit, firefox }[engine].launch({
	executablePath: engine === 'webkit' ? process.env.BROWSER_PATH : undefined,
})
const seed = await browser.newContext()
async function login(ctx) {
	const r = await ctx.request.post(base + '/api/v2/login', { data: { username: 'mapper', password } })
	assert.equal(r.status(), 200)
	return (await r.json()).token
}
const token = await login(seed)
const api = async (path, data, method = 'POST', code = 201) => {
	const response = await seed.request.fetch(base + '/api/v2' + path, {
		method,
		headers: { Authorization: 'Bearer ' + token },
		data,
	})
	assert.equal(response.status(), code, path + ' ' + response.status())
	return response.json()
}
const zone = 'America/New_York'
const tokyo = 'Asia/Tokyo'
await api('/user/settings/general', { timezone: zone, week_start: 1 }, 'PATCH', 200)
const project = await api('/projects', { title: '秦岭北麓森林水文监测与古树巡护 · 驻地观测与资料审核' })
const date = '2031-06-16',
	tomorrow = '2031-06-17',
	next = '2031-06-23',
	spring = '2031-03-09',
	fall = '2031-11-02'
const add = (title, body) => api('/projects/' + project.id + '/tasks', { title, ...body })
const wall = (at, day = date, offset = '-04:00') => day + 'T' + at + ':00' + offset
const range = (start, end, day = date, endDay = day) => ({
	start_date: wall(start, day),
	end_date: wall(end, endDay),
})
const daily = await add('北坡样带联合巡护 · 联络人和物资准备', {
	all_day: true,
	all_day_start: date,
	all_day_end: '2031-06-18',
})
const short = await add('气象站定时校核 · 两分钟复核空气湿度和土壤含水率', {
	...range('08:00', '08:02'),
	priority: 4,
	hex_color: '005a74',
})
const point = await add('提交上午巡护记录', { due_date: wall('09:00') })
const first = await add('检查林间水位测量仪与备用电瓶', { ...range('10:00', '11:25'), hex_color: '2a7f62' })
const second = await add('东坡步道交接', { ...range('10:15', '11:45'), hex_color: 'ad5028' })
for (let i = 0; i < 8; i++)
	await add('并行样地核查 ' + (i + 1), { ...range('12:00', '12:52'), hex_color: '6b5191' })
const start = await add('无人机起飞', { start_date: wall('14:20') })
const cross = await add('夜间取样与次日交接', {
	...range('23:47', '00:20', date, tomorrow),
	hex_color: '4f42a9',
})
const late = await add('封存样本', { due_date: wall('23:59', tomorrow) })
await add('无事项重叠时的开始', { start_date: wall('10:05', next) })
const springItem = await add('切换前后实测二十分钟', {
	start_date: wall('01:50', spring, '-05:00'),
	end_date: wall('03:10', spring),
})
const f1 = await add('第一次一点半', { due_date: wall('01:30', fall) })
const f2 = await add('第二次一点半', { due_date: wall('01:30', fall, '-05:00') })

async function run(width, height, english = false) {
	const touch = height < 500 || width <= 560
	const ctx = await browser.newContext({
		locale: english ? 'en-US' : 'zh-CN',
		timezoneId: 'Asia/Shanghai',
		viewport: { width, height },
		hasTouch: touch,
		isMobile: touch && engine !== 'firefox',
	})
	await login(ctx)
	const page = await ctx.newPage()
	page.setDefaultTimeout(9200)
	const gets = [],
		errs = []
	await page.route('**/*', (route) =>
		new URL(route.request().url()).origin === base ? route.continue() : route.abort(),
	)
	await page.addInitScript(() => {
		window.formatCalls = 0
		const p = Intl.DateTimeFormat.prototype
		const original = Object.getOwnPropertyDescriptor(p, 'format')
		Object.defineProperty(p, 'format', {
			configurable: true,
			get() {
				const fn = original.get.call(this)
				return (...args) => {
					window.formatCalls++
					return fn(...args)
				}
			},
		})
	})
	page.on('pageerror', (e) => errs.push(e.name))
	page.on('request', (req) => {
		const u = new URL(req.url())
		if (u.origin !== base && !['data:', 'blob:'].includes(u.protocol)) errs.push('external')
		if (u.pathname.endsWith('/tasks/calendar')) gets.push(Object.fromEntries(u.searchParams))
	})
	const root = page.locator('.calendar-screen'),
		vp = root.locator('.viewport')
	const button = (name) => root.getByRole('button', { name, exact: true })
	const tap = (target) => (touch ? target.tap() : target.click())
	const url = (view, day, at = '09:00') =>
		base + '/calendar?project=' + project.id + '&view=' + view + '&date=' + day + '&at=' + at
	const cells = root.locator('[data-cell]')
	const item = (t) => root.locator('[data-event^="' + t.id + ':"]')
	async function shot(n) {
		await page.evaluate(() => document.fonts.ready)
		await page.waitForTimeout(170)
		const info = await root.evaluate((r) => {
			const els = (s) => [...r.querySelectorAll(s)],
				vp = r.querySelector('.viewport'),
				calendar = r.querySelector('.calendar-content')
			const axis = r.querySelector('.axis'),
				heads = r.querySelector('.heads')
			const stat = {
				overflow: [
					document.documentElement,
					r,
					...els('.calendar-content,.mobile,.cal-controls,.agenda-list,.chart,.date-strip,aside'),
					...document.querySelectorAll('dialog[open],dialog[open] .inner'),
				].filter((n) => n.scrollWidth > n.clientWidth + 1).length,
				nodes: r.querySelectorAll('*').length,
				available: calendar.clientHeight - (heads?.offsetHeight ?? 0),
				visible: vp ? Math.max(0, vp.clientHeight - heads.offsetHeight) : calendar.clientHeight,
				clipped: els('.viewport .event,.overflow').filter((n) =>
					[...n.children].some(
						(c) => c.getBoundingClientRect().bottom > n.getBoundingClientRect().bottom + 1,
					),
				).length,
				times: els('.viewport .event small').filter((n) => n.scrollWidth > n.clientWidth + 1).length,
				height: axis?.clientHeight,
				scroll: vp?.scrollTop,
				slots: els('.slot').length,
			}
			return stat
		})
		console.log(engine, width, n, JSON.stringify(info), 'requests', gets.length)
		assert.equal(info.overflow, 0, 'unexpected horizontal scroll')
		assert.equal(info.clipped, 0, 'clipped text')
		assert.equal(info.times, 0)
		assert.ok(info.visible >= 100, 'usable height')
		await page.screenshot({ path: folder + '/' + width + '-' + n + '.png' })
	}
	if (english) {
		await page.goto(url('day', date, '21:00'))
		await expect(item(short).locator('small')).toHaveText('21:00–21:02')
		await expect(item(point).locator('small')).toHaveText('22:00 Due')
		await expect(item(short)).toBeInViewport()
		await shot('english')
		assert.ok(gets.length && gets.every((g) => g.timezone === tokyo))
		assert.deepEqual(errs, [])
		await ctx.close()
		return
	}
	await page.goto(url('week', date))
	await expect(cells.first()).toBeVisible()
	await shot('week')
	const landscape = height < 500
	const aligned = await item(point).evaluate((n) => {
		const r = n.getBoundingClientRect(),
			v = n.closest('.viewport')
		return (
			r.top >= v.querySelector('.heads').getBoundingClientRect().bottom - 1 &&
			r.bottom <= v.getBoundingClientRect().bottom + 1
		)
	})
	assert.ok(aligned, '09:00 target fully visible')

	if (landscape) {
		const toggle = button('全天')
		await tap(toggle)
		await expect(root.locator('.pill')).toHaveCount(2)
		await expect(root.locator('.pill').first()).toHaveText(daily.title)
		await tap(toggle)
		await expect(root.locator('.pill')).toHaveCount(0)
		await tap(button('筛选'))
		await expect(page.locator('dialog[open]')).toBeVisible()
		await shot('filters')
		await tap(page.getByRole('button', { name: '完成', exact: true }))
		await expect(page.locator('dialog[open]')).toHaveCount(0)
	} else await expect(root.locator('.pill')).toHaveCount(2)
	if (width === 320) {
		await page.setViewportSize({ width: 640, height: 320 })
		await expect(button('全天')).toBeVisible()
		await shot('rotated')
		await page.setViewportSize({ width, height })
		await expect(root.locator('.pill')).toHaveCount(2)
	}
	assert.equal(gets.length, 1)
	assert.equal(gets[0].timezone, zone)
	await expect(item(short).locator('small')).toHaveText('08:00–08:02')
	await expect(item(short)).toHaveAccessibleName('08:00–08:02 · ' + short.title)
	await expect(item(point).locator('small')).toHaveText('09:00 截止')
	await expect(item(start).locator('small')).toHaveText('14:20 开始')
	await expect(item(cross)).toHaveCount(2)
	await expect(item(late).locator('small')).toHaveText('23:59 截止')
	const overlap = root.locator('.overflow').filter({ hasText: '并行样地核查' }).first()
	await tap(overlap)
	const modal = page.locator('dialog[open]')
	await expect(modal.locator('[data-task-id]')).toHaveCount(8)
	await shot('overlap')
	await tap(modal.getByRole('button', { name: '关闭', exact: true }))
	await expect(modal).toHaveCount(0)

	if (width === 1366 || width === 320) {
		const headings = root.locator('.heading')
		const made = gets.length
		await page.evaluate(() => (window.formatCalls = 0))
		for (const i of [1, 0, 1, 0]) {
			await tap(headings.nth(i))
			await expect(headings.nth(i)).toHaveClass(/current/)
		}
		const work = await page.evaluate(() => window.formatCalls)
		console.log('formatCalls', width, work, 'queries', gets.length - made)
		assert.equal(gets.length, made)
		assert.ok(work < 48)
	}

	const open = async (mode) => {
		const selector = root.locator('.top select')
		if (await selector.count()) await selector.selectOption(mode)
		else await tap(button({ week: '周', day: '日', agenda: '议程', month: '月' }[mode]))
	}
	await open('day')
	await expect(root.locator('.axis')).toHaveCount(1)
	await shot('day')
	// A wider day can show both cards without obscuring either title.
	if (width >= 390) {
		const a = await item(first).boundingBox(),
			b = await item(second).boundingBox()
		assert.ok(a && b && a.x + a.width <= b.x)
	}
	await vp.evaluate((n) => (n.scrollTop = n.scrollHeight))
	await shot('late')
	await expect(item(cross).locator('small')).toHaveText('23:47–24:00 →')
	const prior = await vp.evaluate((n) => n.scrollTop)
	await tap(button('下一段'))
	await expect(root.locator('[data-timeline-date="2031-06-17"]')).toBeVisible()
	await expect(item(cross).locator('small')).toHaveText('← 00:00–00:20')
	const seen = gets.length
	await tap(button('上一段'))
	await expect(item(short)).toBeVisible()
	await shot('restored')
	const drift = Math.abs(prior - (await vp.evaluate((n) => n.scrollTop)))
	console.log('restore-drift', width, drift)
	assert.ok(drift <= 1)
	assert.equal(gets.length, seen)

	await open('agenda')
	await expect(root.locator('[data-task-id]').first()).toBeVisible()
	await shot('agenda')
	if (landscape) await expect(root.locator('[data-task-id]').first()).toBeInViewport()
	const target = root.locator('[data-agenda-date="' + date + '"]')
	await expect(target.locator('[data-task-id="' + short.id + '"]')).toContainText('P4')
	await expect(target.locator('[data-task-id="' + daily.id + '"]')).toHaveCount(1)
	await expect(target.locator('[data-task-id="' + first.id + '"]')).toHaveCount(1)
	await expect(target.locator('[data-task-id="' + second.id + '"]')).toHaveCount(1)
	await open('month')
	await expect(root.locator('[data-day]').first()).toBeVisible()
	await shot('month')
	if (landscape) {
		await expect(root.locator('[data-day="' + date + '"]')).toBeInViewport()
		await expect(root.locator('aside [data-task-id]').first()).toBeInViewport()
	}
	// The time-axis component has been unmounted across both view changes.
	const monthGets = gets.length
	await open('day')
	await expect(item(short)).toBeVisible()
	await expect.poll(() => vp.evaluate((n) => n.scrollTop)).toBe(prior)
	assert.equal(gets.length, monthGets)
	await page.goto(url('day', spring, '03:00'))
	await expect(item(springItem)).toBeVisible()
	await shot('spring')
	await expect(cells).toHaveCount(23)
	const labels = vp.locator('.hours > span')
	assert.match(await labels.nth(2).innerText(), /^03:00/)
	assert.match(await labels.last().innerText(), /^23:00/)
	await page.goto(url('day', fall, '01:30'))
	await expect(item(f1)).toBeVisible()
	await shot('repeat')
	await expect(cells).toHaveCount(25)
	await expect(item(f1)).toBeInViewport()
	assert.match(await labels.nth(1).innerText(), /^01:00/)
	assert.match(await labels.nth(2).innerText(), /^01:00/)
	assert.notEqual(await labels.nth(1).innerText(), await labels.nth(2).innerText())
	assert.match(await labels.last().innerText(), /^23:00/)
	await vp.evaluate((n) => (n.scrollTop = 0))
	await shot('fall')
	const previousGets = gets.length
	await tap(button('下一段'))
	await expect(root.locator('[data-timeline-date="2031-11-03"]')).toBeVisible()
	await tap(button('上一段'))
	await expect(item(f2)).toBeVisible()
	await shot('back')
	assert.equal(await vp.evaluate((n) => n.scrollTop), 0)
	assert.equal(gets.length, previousGets + 1)
	assert.ok(gets.every((g) => g.timezone === zone && g.project_id === String(project.id)))
	assert.deepEqual(errs, [])
	await ctx.close()
}
try {
	for (const size of [
		[320, 640],
		[844, 390],
		[390, 844],
		[1366, 800],
		[640, 320],
	])
		await run(...size)
	await api('/user/settings/general', { language: 'en', timezone: tokyo }, 'PATCH', 200)
	await run(640, 320, true)
	await run(320, 640, true)
	await seed.close()
	console.log('PASS', engine)
} finally {
	await browser.close()
}
