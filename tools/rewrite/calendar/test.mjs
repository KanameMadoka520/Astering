import { createServer } from 'vite'
import { chromium, expect } from '@playwright/test'
import { mkdirSync, mkdtempSync } from 'node:fs'
import assert from 'node:assert/strict'
const { LAB_LOGIN, LAB_ORIGIN: base } = process.env
assert.ok(
	LAB_LOGIN && process.env.DATABASE_URL?.endsWith('/candidate') && /^http:\/\/127\.0\.0\.1:\d+$/.test(base),
)
const out = process.env.CAL_EVIDENCE ?? mkdtempSync('/tmp/astering-calendar-')
mkdirSync(out, { recursive: true })
const server = await createServer({
	logLevel: 'error',
	server: { port: 13986, host: '127.0.0.1', strictPort: true, hmr: false },
})
await server.listen()
const browser = await chromium.launch()
const errors = []
const context = () => browser.newContext({ locale: 'zh-CN', timezoneId: 'Asia/Shanghai' })
const desktop = await context()
const phone = await browser.newContext({
	locale: 'zh-CN',
	timezoneId: 'Asia/Shanghai',
	hasTouch: true,
	isMobile: true,
})
let token
const call = async (path, body) => {
	const response = await fetch(base + '/api/v2' + path, {
		method: body ? 'POST' : 'GET',
		redirect: 'error',
		headers: { 'content-type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}) },
		body: body ? JSON.stringify(body) : undefined,
	})
	assert.ok(response.ok, path + ' ' + response.status)
	return response.json()
}
const date = '2031-06-16'
const tomorrow = '2031-06-17'
const instant = (time, day = date) => day + 'T' + time + ':00Z'
async function fixtures() {
	token = (await call('/login', { username: 'mapper', password: LAB_LOGIN })).token
	const zone = (await call('/user')).settings.timezone || 'UTC'
	console.log('zone', zone)
	const project = await call('/projects', { title: '回声峡谷研究站 · 夏季观测安排与研究成果归档' })
	const add = (body) => call('/projects/' + project.id + '/tasks', body)
	const first = await add({
		title: '校准地震台站 · 检查地表采样精度',
		priority: 3,
		start_date: instant('09:00'),
		end_date: instant('10:15'),
		hex_color: '006363',
	})
	await add({ title: '确认遥感底图', due_date: instant('08:00'), hex_color: 'ab3b27' })
	await add({
		title: '观测员交接',
		all_day: true,
		all_day_start: date,
		all_day_end: '2031-06-18',
		hex_color: '3b6ea2',
	})
	await add({ title: '已完成事项', done: true, due_date: instant('09:10') })
	await add({
		title: '深夜布置观测点',
		start_date: instant('22:40'),
		end_date: instant('00:00', tomorrow),
		due_date: instant('10:50', tomorrow),
	})
	await add({
		title: '远程协调',
		start_date: instant('13:15'),
		end_date: instant('16:00'),
		hex_color: '6c4ac0',
	})
	for (let i = 1; i <= 5; i++)
		await add({
			title: '整理风向分析图 ' + i,
			start_date: instant('09:20', '2031-06-' + (16 + i)),
			end_date: instant('11:15', '2031-06-' + (16 + i)),
			hex_color: ['d76b25', '5a61a0', '8a5a81', '287d4d', '186d83'][i - 1],
		})
	for (let i = 1; i <= 54; i++)
		await add({ title: '并行测点校对 ' + i, start_date: instant('11:00'), end_date: instant('12:30') })
	const label = (await call('/labels', { title: '观测站 ' + Date.now() })).id
	const due = await add({ title: '按时提交观测日志', due_date: instant('15:00') })
	await call('/tasks/' + due.id + '/labels', { label_id: label })
	return { id: project.id, first: first.id, label, due: due.id }
}
async function check(width, height, seed) {
	const page = await (width < 580 ? phone : desktop).newPage()
	await page.setViewportSize({ width, height })

	page.setDefaultTimeout(9500)
	let gets = 0
	let calendar = '/calendar?date=' + date + '&project=' + seed.id
	let path = calendar + '&at=09:00'
	const mobile = width <= 768
	page.on('pageerror', (err) => errors.push(err.message))
	page.on('response', (response) => {
		if (response.status() >= 400 && !response.url().endsWith('/token/refresh'))
			console.log('HTTP', response.status(), new URL(response.url()).pathname)
	})
	await page.route('**/*', async (route) => {
		const url = new URL(route.request().url())
		if (url.origin !== base) return route.abort()
		if (url.pathname.startsWith('/api/')) {
			if (url.pathname.endsWith('/tasks/calendar')) gets++
			return route.continue()
		}
		const response = await route.fetch({
			maxRetries: 2,
			url: 'http://127.0.0.1:13986' + url.pathname + url.search,
		})
		return route.fulfill({ response })
	})
	const root = page.locator('.calendar-screen')
	const button = (name) => root.getByRole('button', { name, exact: true })
	const dialog = page.locator('dialog[open]')
	const command = (name) => dialog.getByRole('button', { name, exact: true })
	const capture = async (name) => {
		await page.evaluate(() => document.fonts.ready)
		await page.waitForTimeout(140)
		await page.screenshot({ path: out + '/calendar-' + width + '-' + name + '.png' })
		const result = await page.evaluate(() => {
			const roots = [
				...document.querySelectorAll(
					'body,.calendar-screen,.cal-controls,.calendar-content,.overview,.mobile,dialog[open],.drive-ui .inner,dialog[open] footer',
				),
			]
			const clipped = [...document.querySelectorAll('.viewport [data-event]')].filter((el) =>
				[...el.children].some(
					(child) => child.getBoundingClientRect().bottom > el.getBoundingClientRect().bottom + 1,
				),
			)
			return {
				overflow: Math.max(...roots.map((r) => Math.max(0, r.scrollWidth - r.clientWidth))),
				clipped: clipped.length,
				start: Math.round(document.querySelector('.calendar-content')?.getBoundingClientRect().top ?? -1),
				events: document.querySelectorAll('.viewport [data-event]').length,
				agenda: document.querySelectorAll('[data-task-id]').length,
			}
		})
		console.log(width, name, result)
		assert.ok(result.overflow <= 1, name + ' overflow')
		assert.equal(result.clipped, 0, name + ' text')
		assert.deepEqual(errors, [])
	}
	const open = async (mode) => {
		if (await button({ month: '月', week: '周', day: '日', agenda: '议程' }[mode]).count())
			await button({ month: '月', week: '周', day: '日', agenda: '议程' }[mode]).click()
		else await root.getByRole('combobox', { name: '视图', exact: true }).selectOption(mode)
	}
	const active = root.locator('[data-event^="' + seed.first + ':range:"]')
	try {
		await page.goto(base + path)
		await page.locator('input[autocomplete=username],.calendar-screen').first().waitFor()
		if (await page.locator('input[autocomplete=username]').count()) {
			await page.locator('input[autocomplete=username]').fill('mapper')
			await page.locator('#password').fill(LAB_LOGIN)
			await page.locator('button[type=submit]').click()
		}
		await root.waitFor()
		if (mobile) {
			await root.locator('[data-task-id]').first().waitFor()
			await capture('agenda')
			await button('筛选').click()
			await capture('filters')
			await button('筛选').click()
			await open('week')
		}
		await active.waitFor()
		await capture('week')
		if (width === 1366 || width === 320) {
			const menu = page.getByRole('button', { name: width === 320 ? '打开导航' : '切换侧栏', exact: true })
			await menu.click()
			await capture('rail')
			const last = page.locator('a[href="/drive"]:visible').last()
			await last.scrollIntoViewIfNeeded()
			await expect(last).toBeInViewport()
			const projectShortcut = page.locator('nav:visible .shortcuts a').last()
			await projectShortcut.scrollIntoViewIfNeeded()
			await expect(projectShortcut).toBeInViewport()
			await capture('rail-end')
			if (width === 320) await page.keyboard.press('Escape')
			else await menu.click()
			await page.waitForTimeout(140)
		}
		const scroller = root.locator('.viewport')
		const before = await scroller.evaluate((n) => n.scrollTop)
		const count = gets
		await active.click()
		await dialog.getByText('校准地震台站 · 检查地表采样精度', { exact: true }).first().waitFor()
		await capture('detail')
		await page.goBack()
		await expect(dialog).toHaveCount(0)
		assert.ok(Math.abs((await scroller.evaluate((n) => n.scrollTop)) - before) < 4)
		await button('显示设置').click()
		await capture('settings')
		await dialog.getByRole('slider').fill('25')
		await command('完成').click()
		await capture('zoom')
		assert.equal(gets, count, 'zoom and reading an event should not refetch the window')
		await button('显示设置').click()
		await command('恢复 100%').click()
		await dialog.getByRole('combobox').selectOption('3')
		await command('完成').click()
		await expect(root.locator('[data-timeline-date]')).toHaveCount(3)
		await capture('three')
		await root.locator('.overflow').first().click()
		await dialog.locator('[data-task-id]').first().waitFor()
		await capture('overlap')
		await command('查看当天全部安排').click()
		await expect(dialog.locator('[data-task-id]').first()).toHaveText(/交接/)
		await command('关闭').click()
		await open('month')
		await root.locator('[data-day="' + date + '"]').waitFor()
		await capture('month')
		const monthGets = gets
		await root.locator('[data-day="' + tomorrow + '"]').click()
		await page.waitForURL((u) => u.searchParams.get('selected') === tomorrow)
		assert.equal(gets, monthGets, 'selecting in the same month reloaded the window')
		await button('折为一周').click()
		await expect(root.locator('[data-day]')).toHaveCount(7)
		await capture('fold')
		await button('新建安排').click()
		await dialog.getByLabel('标题').waitFor()
		await capture('create')
		if (width === 1366) {
			await dialog.getByLabel('标题').fill('绑定提醒的全天安排')
			await dialog.getByRole('switch').check()
			await dialog.getByText('截止时间与备注').click()
			await dialog.getByLabel('独立截止时间').fill(tomorrow + 'T13:15')
			await dialog.getByLabel('地点与备注').fill('站点 A <sample> & 数据\n地质采集')
			await dialog.locator('summary').filter({ hasText: '提醒' }).click()
			await dialog.getByLabel('准确提醒时间').fill(tomorrow + 'T10:15')
			await dialog.getByRole('button', { name: '添加相对提醒' }).click()
			await dialog.locator('summary').filter({ hasText: '重复' }).click()
			await dialog.getByLabel('重复方式').selectOption('regular')
			await dialog.getByLabel('重复单位').selectOption('week')
			await capture('daily')
			const response = page.waitForResponse(
				(r) => r.request().method() === 'POST' && r.url().endsWith('/projects/' + seed.id + '/tasks'),
			)
			await command('保存安排').click()
			const result = await response
			assert.equal(result.status(), 201)
			const task = await call('/tasks/' + (await result.json()).id)
			assert.ok(task.all_day && task.all_day_start === tomorrow && task.all_day_end === '2031-06-18')
			assert.equal(task.repeat_after, 604800)
			assert.equal(task.reminders.length, 2)
			assert.ok(task.description.includes('&lt;sample&gt;'))
			await page.waitForURL((u) => u.searchParams.has('task'))
			await page.goBack()
			await expect(dialog).toHaveCount(0)
			await open('day')
			await root.locator('[data-timeline-date]').waitFor()
			const slot = root.locator('[data-cell="0-8"]')
			const pos = await slot.boundingBox()
			await page.mouse.move(pos.x + 50, pos.y + 5)
			await page.mouse.down()
			await page.mouse.move(pos.x + 50, pos.y + 76, { steps: 8 })
			await page.mouse.up()
			await dialog.getByLabel('标题').waitFor()
			const start = await dialog.getByLabel('开始时间').inputValue()
			const end = await dialog.getByLabel('结束时间').inputValue()
			assert.ok(new Date(end) - new Date(start) > 30 * 60000)
			await command('取消').click()
		} else {
			await dialog.getByLabel('标题').fill('保留输入')
			await command('取消').click()
			await command('放弃').click()
		}
		await page.goto(base + '/tasks/by/upcoming?from=2031-06-15&to=2031-06-20&labels=' + seed.label)
		await root.locator('[data-upcoming]').first().waitFor()
		await capture('upcoming')
		await expect(root.locator('[data-upcoming]')).toHaveCount(1)
		await root.locator('[data-upcoming]').first().click()
		await dialog.waitFor()
		await page.goBack()
		await expect(dialog).toHaveCount(0)
		await button('选择起止日期').click()
		await capture('custom')
		await command('应用').click()
		await expect(root.locator('[data-upcoming]')).toHaveCount(1)
		if (width === 320 || width === 1366) {
			await page.evaluate(() => {
				localStorage.setItem('astering.ui.lang', 'en')
				localStorage.setItem('astering.ui.theme', 'stars')
			})
			await page.goto(base + calendar + '&view=month')
			await root.locator('[data-day]').first().waitFor()
			await capture('english')
			await page.evaluate(() => {
				localStorage.setItem('astering.ui.lang', 'zh-CN')
				localStorage.setItem('astering.ui.theme', 'light')
			})
		}
	} catch (e) {
		console.log('Errors', errors)
		await page.screenshot({ path: out + '/calendar-' + width + '-error.png' })
		throw e
	} finally {
		await page.close()
	}
}
try {
	console.log('Calendar evidence', out)
	const fixture = await fixtures()
	for (const [w, h] of [
		[1366, 720],
		[320, 640],
		[390, 844],
		[768, 915],
		[820, 900],
		[2048, 1070],
	])
		await check(w, h, fixture)
	assert.deepEqual(errors, [])
} finally {
	await browser.close()
	await server.close()
}
