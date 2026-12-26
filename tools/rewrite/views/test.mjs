import { createServer } from 'vite'
import { chromium, expect } from '@playwright/test'
import { mkdirSync, mkdtempSync } from 'node:fs'
import assert from 'node:assert/strict'
const { LAB_LOGIN } = process.env
assert.ok(LAB_LOGIN && process.env.DATABASE_URL?.endsWith('/candidate'))
const out = process.env.VIEWS_EVIDENCE ?? mkdtempSync('/tmp/astering-views-')
mkdirSync(out, { recursive: true })
console.log('Saving views in', out)
const server = await createServer({
	logLevel: 'error',
	server: { port: 13984, host: '127.0.0.1', strictPort: true, hmr: false },
})
await server.listen()
const browser = await chromium.launch()
const base = 'http://127.0.0.1:13457'
async function fixture() {
	let session
	const call = async (path, body) => {
		const response = await fetch(base + '/api/v2' + path, {
			method: body ? 'POST' : 'GET',
			redirect: 'error',
			headers: {
				'content-type': 'application/json',
				...(session ? { Authorization: 'Bearer ' + session } : {}),
			},
			body: body ? JSON.stringify(body) : undefined,
		})
		assert.ok(response.ok, path + ' ' + response.status)
		return response.json()
	}
	session = (await call('/login', { username: 'mapper', password: LAB_LOGIN })).token
	const projects = (await call('/projects')).items
	const atlas = projects.find((p) => p.identifier === 'ATLAS')
	const common = projects.find((p) => p.identifier === 'SEA')
	assert.ok(atlas && common)
	const project = await call('/projects', {
		title: '回声峡谷研究站 · 第六次测量',
		parent_project_id: common.id,
	})
	const names = [
		'观测窗口与数据复核',
		'布设溪流温度传感器',
		'比对河谷两岸高程',
		'标记站点的原始坐标',
		'归档遥感底图',
		'上传年度研究报告',
		'公示测绘材料',
		'保留野外记录',
	]
	const ids = []
	for (const [i, title] of names.entries()) {
		const date = (n) => '2026-03-' + String(n).padStart(2, '0') + 'T13:00:00Z'
		const from = [3, 5, 12, 17, 19, 23, 27, 30][i]
		const schedule =
			i < 6
				? {
						start_date: date(from),
						end_date: date(i === 0 ? 18 : from + 4),
						due_date: date(i === 0 ? 20 : from + 5),
					}
				: i === 6
					? { due_date: date(31) }
					: {}
		const item = await call('/projects/' + project.id + '/tasks', {
			title,
			...schedule,
			priority: i % 4,
			percent_done: i / 10,
			done: i === 4,
		})
		ids.push(item.id)
	}
	await call('/projects/' + project.id + '/tasks', {
		title: '保养观测设备',
		done: true,
		all_day: true,
		all_day_start: '2026-03-05',
		all_day_end: '2026-03-08',
	})
	for (const i of [1, 2, 3])
		await call('/tasks/' + ids[0] + '/relations', { other_task_id: ids[i], relation_kind: 'subtask' })
	await call('/tasks/' + ids[2] + '/relations', { other_task_id: ids[5], relation_kind: 'blocking' })
	return { atlas, project, ids }
}
const { atlas, project, ids } = await fixture()
const viewId = (p, kind) => p.views.find((v) => v.view_kind === kind).id
const link = (p, kind) => '/projects/' + p.id + '/' + viewId(p, kind)
const errors = []
async function check(width, height) {
	const page = await browser.newPage({
		locale: 'zh-CN',
		timezoneId: 'Asia/Shanghai',
		viewport: { width, height },
		hasTouch: width < 580,
		isMobile: width < 580,
	})
	page.setDefaultTimeout(8500)
	// Serve the current Svelte source from a separate Vite port. Calls to the
	// isolated API keep their same-origin headers and exercise real CSRF checks.
	await page.route('**/*', async (route) => {
		const url = new URL(route.request().url())
		if (url.origin !== base) return route.abort()
		if (url.pathname.startsWith('/api/')) return route.continue()
		const response = await route.fetch({ url: 'http://127.0.0.1:13984' + url.pathname + url.search })
		return route.fulfill({ response })
	})
	page.on('pageerror', (err) => errors.push(err.message))
	page.on('response', (response) => {
		if (response.status() >= 400 && !response.url().endsWith('/token/refresh'))
			console.log('HTTP', response.status(), new URL(response.url()).pathname)
	})
	async function capture(name) {
		await page.evaluate(() => document.fonts.ready)
		await page.waitForTimeout(170)
		await page.screenshot({ path: out + '/views-' + width + '-' + name + '.png' })
		const size = await page.evaluate(() => {
			const root = document.querySelector('.ba-header')
			return [
				root ? root.scrollWidth - root.clientWidth : 0,
				document.querySelectorAll('[data-open]').length,
				document.querySelectorAll('[data-row]').length,
			]
		})
		console.log(width, name, 'overflow,titles,rows', size)
		assert.equal(size[0], 0)
	}
	try {
		await page.goto(base + link(atlas, 'list'))
		await page.locator('input[autocomplete=username]').fill(width === 1440 ? 'mapper' : 'reader')
		await page.locator('#password').fill(LAB_LOGIN)

		const mode = (kind) => page.locator('[data-view=' + kind + ']')
		const button = (name) => page.getByRole('button', { name, exact: true })
		const pick = (kind) =>
			page
				.getByRole('combobox', { name: '项目视图', exact: true })
				.selectOption(String(viewId(project, kind)))
		const stable = async () => {
			await page.locator('.body[inert]').waitFor({ state: 'detached' })
		}
		await page.locator('button[type=submit]').click()
		await mode('list').locator('[data-row]').first().waitFor()
		await capture('index')
		const first = await page.locator('[data-row]').first().getAttribute('data-row')
		await button('下一页').click()
		await page.waitForURL((u) => u.searchParams.get('page') === '2')
		await stable()
		assert.notEqual(await page.locator('[data-row]').first().getAttribute('data-row'), first)
		await page.locator('[data-open]').first().click()
		const dialog = page.locator('dialog[open]')
		await dialog.waitFor()
		await page.goBack()
		await expect(dialog).toHaveCount(0)
		await page.goto(base + link(project, 'list'))
		await mode('list').locator('[data-row]').first().waitFor()
		await capture('list')
		await button('按上级分组').click()
		await button('收起').first().click()
		await capture('grouped')
		await button('按上级分组').click()
		const search = page.getByRole('searchbox', { name: '搜索任务' })
		await search.fill('温度')
		await expect(page.locator('[data-open]')).toHaveCount(1)
		await button('清除筛选').click()
		await expect(page.locator('[data-open]')).toHaveCount(width === 1440 ? 7 : 8)
		if (width === 1440) {
			await button('调整顺序').first().click()
			const adjust = page.waitForResponse((r) => r.url().endsWith('/position'))
			await button('下移').click()
			assert.equal((await adjust).status(), 200)
			await expect(dialog).toHaveCount(0)
			await expect(page.locator('[data-row]').nth(1)).toHaveAttribute('data-row', String(ids[7]))
			const grip = page.locator('.handle').first(),
				row = page.locator('[data-row]').nth(2)
			const a = await grip.boundingBox(),
				b = await row.boundingBox()
			await page.mouse.move(a.x + 10, a.y + 10)
			await page.mouse.down()
			await page.mouse.move(a.x + 10, b.y + b.height - 6, { steps: 10 })
			await page.locator('.marker').waitFor()
			const response = page.waitForResponse((r) => r.url().endsWith('/position'))
			await page.mouse.up()
			assert.equal((await response).status(), 200)
			await expect(page.locator('[data-row]').nth(2)).toHaveAttribute('data-row', String(ids[6]))
		} else await expect(button('新建任务')).toHaveCount(0)
		await pick('table')
		await mode('table').locator('[data-row]').first().waitFor()
		await capture('table')
		await button('显示列').click()
		await dialog.getByLabel('进度').check()
		await dialog.getByLabel('开始').check()
		await button('关闭').click()
		await page.getByRole('columnheader', { name: '进度' }).locator('button').click()
		await page.waitForURL((u) => u.searchParams.get('sort_by') === 'percent_done')
		await stable()
		await capture('table-sort')
		await button('截图脱敏').click()
		await expect(page.locator('table')).not.toContainText('温度')
		await button('退出脱敏').click()
		await pick('kanban')
		await page.locator('[data-lane]').first().waitFor()
		await capture('board')
		await pick('gantt')
		await mode('gantt').waitFor()
		await button('时间范围').first().click()
		const date = dialog.locator('input[type=date]')
		await date.first().fill('2026-03-01')
		await date.nth(1).fill('2026-03-31')
		await button('确定').click()
		await mode('gantt').locator('.bar').first().waitFor()
		await stable()
		await expect(page.locator('.point.due')).toHaveCount(7)
		await expect(page.locator('.bar .move').filter({ hasText: '保养观测设备' })).toHaveCount(1)
		await expect(page.locator('.grid path')).toHaveCount(1)
		await capture('gantt')
		await button('放大').click()
		await capture('zoom')
		await button('缩小').click()
		if (width === 1440) {
			await page.locator('[data-row="' + ids[2] + '"] .clock').click()
			await dialog.locator('input[type=datetime-local]').first().fill('2026-03-13T10:00')
			const update = page.waitForResponse(
				(r) => r.request().method() === 'PATCH' && r.url().endsWith('/tasks/' + ids[2]),
			)
			await button('保存').click()
			const updated = await update
			assert.equal(updated.status(), 200)
			assert.ok((await updated.json()).start_date.startsWith('2026-03-13'))
			await expect(dialog).toHaveCount(0)
			await page.locator('.line[data-row]').filter({ hasText: '保养观测设备' }).locator('.clock').click()
			await expect(dialog.locator('input[type=date]').last()).toHaveValue('2026-03-07')
			await dialog.locator('input[type=date]').last().fill('2026-03-09')
			const savedDay = page.waitForResponse(
				(r) => r.request().method() === 'PATCH' && r.url().includes('/tasks/'),
			)
			await button('保存').click()
			const fullDay = await savedDay
			assert.equal(fullDay.status(), 200)
			assert.equal((await fullDay.json()).all_day_end, '2026-03-10')
			await expect(dialog).toHaveCount(0)
			const bar = page.locator('[data-row="' + ids[1] + '"] .move')
			const bounds = await bar.boundingBox()
			await page.mouse.move(bounds.x + 40, bounds.y + 10)
			await page.mouse.down()
			const step = (await page.locator('.scale').boundingBox()).width / 31
			await page.mouse.move(bounds.x + 40 + step * 2, bounds.y + 10, { steps: 12 })
			const moved = page.waitForResponse(
				(r) => r.request().method() === 'PATCH' && r.url().endsWith('/tasks/' + ids[1]),
			)
			await page.mouse.up()
			const change = await moved
			assert.equal(change.status(), 200)
			const shifted = await change.json()
			assert.ok(shifted.start_date.startsWith('2026-03-07') && shifted.due_date.startsWith('2026-03-10'))
		} else await expect(button('安排时间')).toHaveCount(0)
		await page.goto(base + '/projects/history?year=2026&month=3&project=' + project.id)
		await page.locator('.history article .bar').first().waitFor()
		await page.locator('.history article').first().scrollIntoViewIfNeeded()
		await capture('ranged')
		if (width === 1440) {
			await page.goto(base + link(project, 'gantt') + '?dateFrom=2026-03-01&dateTo=2026-03-31')
			await mode('gantt').locator('.bar').first().waitFor()
			await button('新建任务').click()
			await dialog.getByLabel('任务标题').fill('新增项目时间段')
			await dialog.locator('input[type=date]').nth(0).fill('2026-03-21')
			await dialog.locator('input[type=date]').nth(1).fill('2026-03-28')
			const created = page.waitForResponse(
				(r) => r.request().method() === 'POST' && r.url().endsWith('/projects/' + project.id + '/tasks'),
			)
			await dialog.getByRole('button', { name: '新建任务' }).click()
			assert.equal((await created).status(), 201)
			await expect(page.locator('.bar .move').filter({ hasText: '新增项目时间段' })).toHaveCount(1)
			await capture('created')
		}
	} catch (error) {
		await capture('failure')
		console.log('Page errors', errors)
		throw error
	} finally {
		if (await page.locator('.identity').count()) {
			await page.keyboard.press('Escape')
			await page.locator('.identity').click()
			await page.getByText('退出登录').click()
			await page.locator('#password').waitFor()
		}
		await page.close()
	}
}
try {
	for (const [w, h] of [
		[1440, 900],
		[390, 844],
		[320, 640],
		[768, 960],
	])
		await check(w, h)
	assert.deepEqual(errors, [])
} finally {
	await browser.close()
	await server.close()
}
