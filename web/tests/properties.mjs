import assert from 'node:assert/strict'
import { expect } from '@playwright/test'
import { browser, out, url, ENGINE, LAB_LOGIN, request } from './lab.mjs'
const errors = []
async function run(width, token, sea) {
	const task = await request(
		'/projects/' + sea + '/tasks',
		{ title: '夜间观测 · 云带记录', percent_done: 0.655, description: '<p>向北观测</p>' },
		token,
	)
	const path = '/tasks/' + task.id
	const p = await browser.newPage({
		locale: 'zh-CN',
		hasTouch: width < 500,
		viewport: { width, height: width > 500 ? 900 : 740 },
	})
	p.on('pageerror', (e) => errors.push(e.message))
	p.on('response', (r) => {
		if (r.status() >= 400 && new URL(r.url()).pathname !== '/api/v2/user/token/refresh')
			errors.push([width, r.status(), new URL(r.url()).pathname])
	})
	p.setDefaultTimeout(12000)
	const dialog = p.locator('dialog[open]').last()
	const button = (str) => dialog.getByRole('button', { name: str, exact: true })
	const edit = p.getByRole('button', { name: '编辑任务', exact: true })
	const label = (str) => dialog.getByLabel(str, { exact: true })
	async function shot(what) {
		await p.screenshot({ path: out + '/edit-' + width + '-' + what + '.png' })
		const overflowing = await dialog
			.locator('.inner,.layout,section,.summary,.triple')
			.evaluateAll((nodes) =>
				nodes
					.filter((el) => el.scrollWidth > el.clientWidth + 1)
					.map((el) => [el.className, el.scrollWidth, el.clientWidth]),
			)
		assert.deepEqual(overflowing, [])
		if (what !== 'saved') {
			const visible = await dialog.locator('footer').evaluate((f) => {
				const rect = f.getBoundingClientRect()
				return (
					f.clientHeight + 1 >= f.scrollHeight &&
					Array.from(f.querySelectorAll('button')).every(
						(b) => b.getBoundingClientRect().bottom <= rect.bottom + 1,
					)
				)
			})
			assert(visible, 'action footer clipped')
		}
	}
	async function save() {
		const res = p.waitForResponse(
			(r) => r.request().method() === 'PATCH' && r.url() === url + '/api/v2' + path,
		)
		await button('保存').click()
		const r = await res
		assert.equal(r.status(), 200)
		await expect(p.locator('dialog[open]')).toHaveCount(1)
		return await request(path, undefined, token)
	}
	try {
		await p.goto(url + path)
		await p.locator('input[autocomplete=username]').fill('mapper')
		await p.locator('#password').fill(LAB_LOGIN)
		await p.locator('button[type=submit]').click()
		await edit.click()
		await label('任务描述').click()
		await p.keyboard.press('End')
		await p.keyboard.type(' / A3')
		await dialog.getByRole('combobox', { name: '优先级' }).selectOption({ index: 4 })
		await button('收藏').click()
		await button('#0577c6').click()
		await shot('first')
		await label('全天，包含首尾两天').check()
		await label('开始').fill('2028-01-31')
		await label('结束').fill('2028-02-01')
		await dialog.getByRole('combobox', { name: '重复方式' }).selectOption({ index: 2 })
		await button('添加提醒').click()
		await expect(button('保存')).toBeDisabled()
		await label('截止').fill('2028-01-31T12:30')
		await expect(button('保存')).toBeEnabled()
		await shot('dates')
		const result = await save()
		assert.equal(result.priority, 4)
		assert.equal(result.percent_done, 0.655)
		assert.equal(result.is_favorite, true)
		assert.equal(result.hex_color, '0577c6')
		assert.equal(result.repeat_mode, 1)
		assert.equal(result.all_day_end, '2028-02-02')
		assert.equal(result.reminders[0].relative_period, -600)
		assert(result.description.includes('A3'))
		await edit.click()
		await button('清除').click()
		await button('取消').click()
		await button('继续编辑').click()
		await button('删除提醒 1').click()
		await label('全天，包含首尾两天').uncheck()
		await dialog.getByRole('combobox', { name: '重复方式' }).selectOption({ index: 0 })
		const second = await save()
		assert.equal(second.percent_done, 0)
		assert(!second.reminders?.length && !second.repeat_mode && !second.all_day && !second.all_day_end)
		assert.equal(second.description, result.description)
		await shot('saved')
		console.log(
			ENGINE,
			width,
			'editor, priority, color, favorite, all day, monthly, reminders, clear, cancel and original precision OK',
		)
	} catch (e) {
		await p.screenshot({ path: out + '/edit-' + width + '-error.png' })
		console.log(errors)
		throw e
	} finally {
		await p.close()
	}
}
try {
	const { token } = await request('/login', { username: 'mapper', password: LAB_LOGIN })
	const { items } = await request('/projects?per_page=50', null, token)
	const sea = items.find((p) => p.identifier === 'SEA').id
	for (const w of [1440, 390, 320]) await run(w, token, sea)
	assert.deepEqual(errors, [])
} finally {
	await browser.close()
}
