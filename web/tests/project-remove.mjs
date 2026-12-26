import { expect } from '@playwright/test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { browser, out, url, ENGINE, LAB_LOGIN, request } from './lab.mjs'
let state
const errors = []
async function run(width, token) {
	const title = '观测站 · ' + randomUUID().slice(-7)
	const { id } = await request('/projects', { title }, token)
	const child = await request('/projects', { title: '夜间校准', parent_project_id: id }, token)
	await request('/projects/' + child.id + '/tasks', { title: '地平线' }, token)
	const page = await browser.newPage({
		locale: 'zh-CN',
		hasTouch: width < 500,
		storageState: state,
		viewport: { width, height: width > 500 ? 900 : 740 },
	})
	page.setDefaultTimeout(12000)
	page.on('pageerror', (e) => errors.push(e.message))
	const path = '/projects/' + id
	const btn = (name) => page.getByRole('button', { name, exact: true })
	const dialog = page.locator('dialog[open]').last()
	const field = dialog.getByLabel('确认项目名称')
	async function open() {
		await btn('项目操作').click()
		await dialog.getByRole('button', { name: /删除项目/ }).click()
		await expect(dialog).toContainText('夜间校准')
		await expect(btn('永久删除')).toBeDisabled()
	}
	try {
		await page.goto(url + path)
		if (!state) {
			await page.locator('input[autocomplete=username]').fill('mapper')
			await page.locator('#password').fill(LAB_LOGIN)
			await page.locator('button[type=submit]').click()
		}
		await open()
		await field.fill('夜间校准')
		await expect(btn('永久删除')).toBeDisabled()
		await btn('取消').click()
		await open()
		await field.fill(title)
		const added = await request('/projects', { title: '晨间检查', parent_project_id: id }, token)
		await btn('永久删除').click()
		await expect(dialog).toContainText('项目范围或内容已变化')
		await btn('重新核对').click()
		await expect(dialog).toContainText('晨间检查')
		await expect(field).toHaveValue('')
		await field.fill(title)
		await page.screenshot({ path: out + '/project-removal-' + width + '.png' })
		assert(await dialog.evaluate((el) => el.clientWidth + 1 >= el.scrollWidth))
		await btn('永久删除').click()
		await page.waitForURL(url + '/projects')
		await expect(page.getByText(title, { exact: true })).toHaveCount(0)
		for (const target of [id, child.id, added.id]) {
			const resp = await fetch(url + '/api/v2/projects/' + target, {
				headers: { Authorization: 'Bearer ' + token },
			})
			assert([403, 404].includes(resp.status))
		}
		console.log(
			ENGINE,
			width,
			'subtree, typed name, cancel, concurrent addition, stale preview and renewed confirmation passed',
		)
		// Full-page navigation rotates the HttpOnly refresh cookie. Capture it only after the final navigation.
		state = await page.context().storageState()
	} catch (e) {
		await page.screenshot({ path: out + '/project-removal-' + width + '-error.png' })
		console.log(errors)
		throw e
	} finally {
		await page.close()
	}
}
try {
	const { token } = await request('/login', { username: 'mapper', password: LAB_LOGIN })
	for (const width of [1440, 390, 320]) await run(width, token)
	assert.deepEqual(errors, [])
} finally {
	await browser.close()
}
