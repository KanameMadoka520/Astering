import assert from 'node:assert/strict'
import { expect } from '@playwright/test'
import { browser, out, url, ENGINE, LAB_LOGIN, request } from './lab.mjs'
let state
const errors = []
async function run(width, token, sea) {
	const task = await request('/projects/' + sea + '/tasks', { title: '夜间观测 · 巡查记录' }, token)
	const path = '/tasks/' + task.id
	const p = await browser.newPage({
		locale: 'zh-CN',
		hasTouch: width < 500,
		storageState: state,
		viewport: { width, height: width > 500 ? 900 : 740 },
	})
	p.setDefaultTimeout(9500)
	p.on('pageerror', (e) => errors.push(e.message))
	p.on('response', (r) => {
		const name = new URL(r.url()).pathname
		if (r.status() >= 400 && name !== '/api/v2/user/token/refresh') errors.push([width, r.status(), name])
	})
	const container = p.locator('dialog.detail')
	const control = (name) => container.getByRole('button', { name, exact: true })
	const modal = p.locator('dialog.drive-ui[open]').last()
	const button = (name) => modal.getByRole('button', { name, exact: true })
	const label = (name) => modal.getByLabel(name, { exact: true })
	const inspect = () => request(path, undefined, token)
	async function shot(what) {
		const issues = await modal
			.locator('.fields,.meter,.inner,.stats,form,footer')
			.evaluateAll((nodes) => nodes.filter((n) => n.scrollWidth > n.clientWidth + 1).map((n) => n.className))
		assert.deepEqual(issues, [])
		await p.screenshot({ path: out + '/routine-' + width + '-' + what + '.png' })
	}
	try {
		await p.goto(url + path)
		if (!state) {
			await p.locator('input[autocomplete=username]').fill('mapper')
			await p.locator('#password').fill(LAB_LOGIN)
			await p.locator('button[type=submit]').click()
		}
		await control('指派成员').click()
		state = await p.context().storageState()
		const assignee = container.locator('.assignment .person').filter({ hasText: 'reader' })
		await assignee.click()
		await expect(control('取消指派 reader')).toBeEnabled()
		assert.equal((await inspect()).assignees[0].username, 'reader')
		await control('取消指派 reader').click()
		await expect(assignee).toBeEnabled()
		assert.equal((await inspect()).assignees?.length ?? 0, 0)
		await container.locator('.assignment').getByRole('button', { name: '收起' }).click()
		await control('周期打卡').click()
		await button('设置周期').click()
		await modal.getByRole('combobox', { name: '周期', exact: true }).selectOption({ value: 'weekly' })
		await modal.getByRole('combobox', { name: '每周起始日', exact: true }).selectOption('1')
		await label('打卡时区').fill('Asia/Shanghai')
		await label('每期目标').fill('3')
		await label('单位').fill('次')
		await shot('configure')
		await button('保存打卡').click()
		await expect(modal.locator('.meter')).toContainText('0 / 3')
		await label('本期累计量').fill('2')
		await button('保存打卡').click()
		await expect(modal.locator('.meter')).toContainText('2 / 3')
		await shot('progress')
		await button('关闭面板').click()
		await control('本期打卡').click()
		await expect(control('撤销本期打卡')).toBeEnabled()
		const result = await inspect()
		assert.equal(result.done, false)
		assert.equal(result.routine.current_amount, 3)
		await control('记录与设置').click()
		await button('历史').click()
		await expect(modal.locator('.line')).toContainText('3 / 3')
		await shot('history')
		await button('上个月').click()
		await expect(modal).toContainText('没有打卡记录')
		await button('下个月').click()
		await expect(modal.locator('.line')).toContainText('3 / 3')
		await button('关闭面板').click()
		await control('撤销本期打卡').click()
		await expect(control('本期打卡')).toBeEnabled()
		assert.equal((await inspect()).routine.current_amount, 0)
		console.log(ENGINE, width, 'assignment, weekly, quantity, check, history, undo passed')
	} catch (e) {
		await p.screenshot({ path: out + '/routine-' + width + '-error.png' })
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
	for (const width of [1440, 390, 320]) await run(width, token, sea)
	assert.deepEqual(errors, [])
} finally {
	await browser.close()
}
