import assert from 'node:assert/strict'
import { expect } from '@playwright/test'
import { browser, out, url, ENGINE, LAB_LOGIN, request } from './lab.mjs'
let state
const errors = []
async function run(width, token, project) {
	const path = '/projects/' + project.id
	const p = await browser.newPage({
		locale: 'zh-CN',
		hasTouch: width < 500,
		storageState: state,
		viewport: { width, height: width > 500 ? 900 : 740 },
	})
	p.setDefaultTimeout(17500)
	p.on('requestfailed', (r) => {
		if (r.resourceType() === 'script')
			console.log('JS error', new URL(r.url()).pathname, r.failure()?.errorText)
	})
	p.on('pageerror', (e) => errors.push(e.message))
	p.on('response', (r) => {
		const path = new URL(r.url()).pathname
		if (r.status() >= 400 && path !== '/api/v2/user/token/refresh') errors.push([width, r.status(), path])
	})
	const button = (name) => p.getByRole('button', { name, exact: true })
	const title = p.getByLabel('视图名称', { exact: true })
	const open = () => button('打开视图').click()
	const settings = () => p.getByRole('combobox', { name: '项目视图', exact: true }).selectOption('0')
	const snap = async (label) => {
		const clipped = await p
			.locator('.spread,fieldset,.pair,.rule,.modes,.row,form,footer')
			.evaluateAll((nodes) =>
				nodes.filter((n) => n.scrollWidth > n.clientWidth + 1).map((n) => n.className || n.tagName),
			)
		assert.deepEqual(clipped, [])
		await p.screenshot({ path: out + '/layouts-' + width + '-' + label + '.png' })
	}
	const save = async () => {
		await button('保存视图').click()
		await expect(p.getByText('已保存视图', { exact: true })).toBeVisible()
	}
	try {
		await p.goto(url + path)
		if (!state) {
			await p.locator('input[autocomplete=username]').fill('mapper')
			await p.locator('#password').fill(LAB_LOGIN)
			await p.locator('button[type=submit]').click()
		}
		const picker = p.getByRole('combobox', { name: '项目视图', exact: true })
		const retry = button('重试')
		await expect(picker.or(retry).first()).toBeVisible()
		if (await retry.isVisible()) {
			console.log(ENGINE, width, 'retrying initial project load')
			await retry.click()
		}
		await settings()
		state = await p.context().storageState()
		await button('新建视图').click()
		await title.fill('观测线路')
		await save()
		await snap('manual')
		await open()
		await p.getByRole('button', { name: /^编辑栏目 · 1 · To-Do(?: ·|$)/ }).click()
		await button('删除栏目').click()
		await expect(p.locator('dialog[open]')).toContainText('Doing')
		await button('确认删除栏目').click()
		await expect(p.locator('dialog[open]')).toHaveCount(0)
		await expect(p.locator('.lane .count').first()).toHaveText('2')
		await settings()
		await expect(title).toHaveValue('观测线路')
		await p.getByRole('combobox', { name: '分栏方式' }).selectOption('filter')
		for (const [index, name, expression] of [
			[1, '未完成', 'done = false'],
			[2, '全部安排', 'id > 0'],
		]) {
			await button('添加栏目规则').click()
			await p.getByLabel('栏目名称 ' + index).fill(name)
			await p.getByLabel('分栏条件 ' + index).fill(expression)
		}
		await save()
		await snap('auto')
		await open()
		await expect(p.locator('.lane')).toHaveCount(2)
		assert.deepEqual(
			(await p.locator('.lane .count').allTextContents()).map((s) => s.trim()),
			['2', '2'],
		)
		await expect(p.getByRole('button', { name: /^编辑栏目 · \d+ · 未完成(?: ·|$)/ })).toHaveCount(0)
		await settings()
		await button('删除视图').click()
		await button('确认删除视图').click()
		await expect(p.getByText('已删除视图，项目任务保留。')).toBeVisible()
		const result = await request(path, undefined, token)
		assert.equal(result.views.length, 4)
		assert.deepEqual(errors, [])
		console.log(ENGINE, width, 'create view, transfer, overlap, remove, no overflow passed')
	} catch (e) {
		await p.screenshot({ path: out + '/layouts-' + width + '-error.png' })
		console.log(errors)
		throw e
	} finally {
		await p.close()
	}
}
try {
	const { token } = await request('/login', { username: 'mapper', password: LAB_LOGIN })
	const preference = await fetch(url + '/api/v2/user/settings/general', {
		method: 'PATCH',
		redirect: 'error',
		headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/merge-patch+json' },
		body: JSON.stringify({ frontend_settings: { always_show_bucket_task_count: true } }),
	})
	assert(preference.ok || preference.status === 304)
	const project = await request('/projects', { title: '试验站 · 视图巡检' }, token)
	for (const title of ['采集风向', '复核海岸观测记录'])
		await request('/projects/' + project.id + '/tasks', { title }, token)
	for (const width of [1440, 390, 320]) await run(width, token, project)
} finally {
	await browser.close()
}
