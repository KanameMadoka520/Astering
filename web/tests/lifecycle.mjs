import assert from 'node:assert/strict'
import { expect } from '@playwright/test'
import { browser, out, url, ENGINE, LAB_LOGIN, request } from './lab.mjs'
let state
const errors = []
async function run(width, token, sea) {
	const task = await request('/projects/' + sea + '/tasks', { title: '勘测记录 · 备份前复核' }, token)
	const path = '/tasks/' + task.id
	const p = await browser.newPage({
		locale: 'zh-CN',
		hasTouch: width < 500,
		storageState: state,
		viewport: { width, height: width > 500 ? 900 : 740 },
	})
	p.setDefaultTimeout(9500)
	p.on('pageerror', (e) => errors.push(e.message))
	const responses = []
	p.on('response', (r) => {
		const route = new URL(r.url()).pathname
		if (route === '/api/v2' + path && r.request().method() === 'DELETE') responses.push(r.status())
		else if (r.status() >= 400 && route !== '/api/v2/user/token/refresh')
			errors.push([width, route, r.status()])
	})
	const detail = p.locator('dialog.detail')
	const modal = p.locator('dialog.drive-ui[open]').last()
	const control = (name) => detail.getByRole('button', { name, exact: true })
	const button = (name) => modal.getByRole('button', { name, exact: true })
	try {
		await p.goto(url + path)
		if (!state) {
			await p.locator('input[autocomplete=username]').fill('mapper')
			await p.locator('#password').fill(LAB_LOGIN)
			await p.locator('button[type=submit]').click()
		}
		await control('写评论').click()
		state = await p.context().storageState()
		const text = detail.getByRole('textbox', { name: '评论正文' })
		await text.fill('待提交的说明')
		await control('删除任务').click()
		await expect(detail.locator('.remove')).toContainText('有未保存')
		await expect(text).toContainText('待提交')
		await detail.locator('.discussion').getByRole('button', { name: '取消', exact: true }).click()
		await control('删除任务').click()
		await expect(modal).toContainText(task.title)
		await button('取消').click()
		assert.deepEqual(responses, [])
		await control('删除任务').click()
		const update = await fetch(url + '/api/v2' + path, {
			method: 'PATCH',
			headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json-patch+json' },
			body: JSON.stringify([{ op: 'replace', path: '/title', value: '工作记录 · 原件已转存' }]),
		})
		assert.equal(update.status, 200)
		await button('确认删除').click()
		await expect(detail.locator('.remove')).toContainText('任务已被修改')
		await expect(detail.locator('h3').first()).toContainText('原件已转存')
		await control('删除任务').click()
		await expect(modal).toContainText('原件已转存')
		assert.equal(await modal.evaluate((e) => e.scrollWidth <= e.clientWidth + 1), true)
		await p.screenshot({ path: out + '/delete-' + width + '.png' })
		await button('确认删除').click()
		await expect(detail).toHaveCount(0)
		assert.equal(new URL(p.url()).searchParams.has('task'), false)
		assert.deepEqual(responses, [409, 204])
		assert.equal(
			(await fetch(url + '/api/v2' + path, { headers: { Authorization: 'Bearer ' + token } })).status,
			404,
		)
		console.log(
			ENGINE,
			width,
			'unsent draft protected, cancel, concurrent edit blocked, re-read and delete passed',
		)
	} catch (error) {
		await p.screenshot({ path: out + '/delete-' + width + '-error.png' })
		console.log(errors, responses)
		throw error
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
