import { expect } from '@playwright/test'
import assert from 'node:assert/strict'
import { browser, out, url, ENGINE, LAB_LOGIN, request } from './lab.mjs'
let state
const errors = []
async function verify(width, token) {
	const p = await browser.newPage({
		locale: 'zh-CN',
		hasTouch: width < 500,
		storageState: state,
		viewport: { width, height: width > 500 ? 900 : 740 },
	})
	p.setDefaultTimeout(13000)
	const l = (attr) => p.locator('[data-' + attr + ']')
	const dialog = p.locator('dialog.drive-ui[open]').last()
	p.on('pageerror', (e) => errors.push([width, e.message]))
	p.on('response', (r) => {
		const path = new URL(r.url()).pathname
		if (r.status() >= 400 && path !== '/api/v2/user/token/refresh') errors.push([width, path, r.status()])
	})
	const title = '观测站值班交接 ' + width + ' · ' + ENGINE
	async function capture(label) {
		const box = await p.evaluate(() =>
			Array.from(
				document.querySelectorAll(
					'dialog[open],.dispatch,.dispatch .station,.dispatch .log,dialog[open] .inner',
				),
			)
				.filter((x) => x.offsetWidth > 0)
				.map((x) => [x.className, x.scrollWidth - x.clientWidth]),
		)
		assert(!box.some(([, n]) => n > 1), JSON.stringify(box))
		await p.screenshot({ path: out + '/automation-' + width + '-' + label + '.png' })
	}
	try {
		await p.goto(url + '/automations')
		if (!state) {
			await p.locator('input[autocomplete=username]').fill('mapper')
			await p.locator('#password').fill(LAB_LOGIN)
			await p.locator('button[type=submit]').click()
		}
		const template = (i) => p.locator('[data-template="' + i + '"]')
		await expect(template(2)).toBeVisible()
		await expect(p.locator('.directory,.dispatch aside .notice').first()).toBeVisible()
		await capture('index')
		await template(1).click()
		await expect(dialog.locator('textarea')).toHaveValue(/回顾/u)
		await dialog.getByRole('button', { name: '选择或调整场景模板' }).click()
		await expect(p.locator('[data-scenario]')).toBeVisible()
		await p.locator('dialog.ar-scenarios [data-module=notes]').selectOption('read')
		p.once('dialog', (d) => d.accept())
		await p.locator('dialog.ar-scenarios header button').click()
		await expect(p.locator('dialog.ar-scenarios')).toHaveCount(0)
		await dialog.getByRole('button', { name: '取消' }).click()
		await template(2).click()
		await l('title').fill(title)
		await l('prompt').fill('整理当日地表温度和风力记录，交给下一班。')
		await l('kind').selectOption('weekly')
		await l('zone').fill('Asia/Shanghai')
		await l('time').fill('16:30')
		await p.locator('[data-day="4"]').click()
		await capture('edit')
		const saving = p.waitForResponse(
			(r) => r.request().method() === 'POST' && r.url().endsWith('/automations'),
		)
		await l('save').click()
		const plan = await (await saving).json()
		assert.deepEqual(plan.schedule.weekdays, [1, 4])
		assert.equal(plan.kind, 'reminder')
		assert.ok(!plan.options && plan.next_run)
		const path = '/ai/automations/' + plan.id
		await expect(l('schedule')).toContainText(title)
		await l('toggle').click()
		await expect(l('toggle')).toContainText('恢复')
		await l('edit').click()
		await l('time').fill('16:45')
		await l('save').click()
		await expect(l('schedule')).toContainText('16:45')
		await l('toggle').click()
		await expect(l('toggle')).toContainText('暂停')
		const next = (await request(path, undefined, token)).next_run
		// Drop only the response after the server persisted this real request.
		const ids = []
		await p.route('**/ai/automations/*/run', async (r) => {
			ids.push(r.request().postDataJSON().request_id)
			if (ids.length === 1) {
				const res = await r.fetch()
				assert.equal(res.status(), 201)
				await r.abort('failed')
			} else await r.continue()
		})
		await l('run').click()
		await expect(l('run')).toContainText('重试同一次运行')
		await l('run').click()
		await expect(l('receipt')).toContainText('已存入站内通知', { timeout: 14000 })
		assert.equal(ids.length, 2)
		assert.equal(ids[0], ids[1])
		assert.equal((await request(path + '/runs', undefined, token)).total, 1)
		assert.equal((await request(path, undefined, token)).next_run, next)
		await capture('history')
		await p.reload()
		await expect(l('history')).toHaveCount(1)
		await l('history').click()
		await expect(l('receipt')).toContainText('已存入站内通知')
		await l('remove').click()
		await dialog.getByRole('button', { name: '取消' }).click()
		await expect(l('schedule')).toContainText(title)
		await l('remove').click()
		await l('confirm-remove').click()
		await expect(template(2)).toBeVisible()
		await expect(p.locator('.record').filter({ hasText: title })).toHaveCount(0)
		state = await p.context().storageState()
		console.log(
			ENGINE,
			width,
			'template, model controls, edit, pause, real reminder, lost response replay, reload, delete passed',
		)
	} catch (e) {
		await p.screenshot({ path: out + '/automation-' + width + '-error.png' })
		console.log(errors)
		throw e
	} finally {
		await p.close()
	}
}
try {
	const { token } = await request('/login', { username: 'mapper', password: LAB_LOGIN })
	for (const width of [1440, 390, 320]) await verify(width, token)
	assert.deepEqual(errors, [])
} finally {
	await browser.close()
}
