import { expect } from '@playwright/test'
import assert from 'node:assert/strict'
import { browser, out, url, ENGINE, LAB_LOGIN, request } from './lab.mjs'
let state
const errors = []
async function verify(width, token) {
	const name = '实验档案 · ' + ENGINE + ' ' + width
	const src = await request('/projects', { title: name }, token)
	const path = '/projects/' + src.id
	await request(path + '/tasks', { title: '试验台交接' }, token)
	const page = await browser.newPage({
		locale: 'zh-CN',
		hasTouch: width < 500,
		storageState: state,
		viewport: { width, height: width > 500 ? 900 : 740 },
	})
	page.setDefaultTimeout(15000)
	page.on('pageerror', (e) => errors.push(e.message))
	try {
		await page.goto(url + path)
		if (!state) {
			await page.locator('input[autocomplete=username]').fill('mapper')
			await page.locator('#password').fill(LAB_LOGIN)
			await page.locator('button[type=submit]').click()
		}
		await page.getByRole('button', { name: '项目操作', exact: true }).click()
		await page.locator('[data-copy-project]').click()
		const dialog = page.locator('dialog[open]').last()
		const place = dialog.locator('select')
		const share = dialog.locator('input[type=checkbox]')
		await expect(share).not.toBeChecked()
		await expect(dialog).toContainText('仅你可见')
		await share.check()
		await expect(dialog).toContainText('新地址')
		await share.uncheck()
		await place.selectOption('9')
		await expect(dialog).toContainText('继承权限')
		const overflow = await dialog.evaluate((root) =>
			[root, ...root.querySelectorAll('.copy-panel,.inner')].some((x) => x.scrollWidth > x.clientWidth + 1),
		)
		assert(!overflow)
		await page.screenshot({ path: out + '/copy-' + width + '-review.png' })
		const created = page.waitForResponse(
			(r) => r.request().method() === 'POST' && r.url().endsWith(path + '/duplicate'),
		)
		await dialog.getByRole('button', { name: '创建副本' }).click()
		const res = await created
		assert.equal(res.status(), 201)
		const copy = (await res.json()).duplicated_project
		assert.equal(copy.parent_project_id, 9)
		await page.waitForURL(new RegExp('/projects/' + copy.id + '(?:/|$)'))
		await expect(page.getByText('试验台交接', { exact: true }).first()).toBeVisible()
		state = await page.context().storageState()
		console.log(ENGINE, width, 'copy location, audience, destination and child task passed')
	} catch (e) {
		await page.screenshot({ path: out + '/copy-' + width + '-error.png' })
		throw e
	} finally {
		await page.close()
	}
}
try {
	const { token } = await request('/login', { username: 'mapper', password: LAB_LOGIN })
	for (const width of [1440, 390, 320]) await verify(width, token)
	assert.deepEqual(errors, [])
} finally {
	await browser.close()
}
