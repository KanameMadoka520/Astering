import assert from 'node:assert/strict'
import { expect } from '@playwright/test'
import { browser, out, url, ENGINE, LAB_LOGIN, request } from './lab.mjs'
const errors = []
const sessions = new Map()
async function run(width, token, sea) {
	const task = await request('/projects/' + sea + '/tasks', { title: '无线电 · 协作日志' }, token)
	const path = '/tasks/' + task.id
	async function enter(name) {
		const p = await browser.newPage({
			locale: 'zh-CN',
			storageState: sessions.get(name),
			hasTouch: width < 500,
			viewport: { width, height: width > 500 ? 900 : 740 },
		})
		p.setDefaultTimeout(7500)
		p.on('pageerror', (e) => errors.push(e.message))
		p.on('response', (r) => {
			if (r.status() >= 400 && new URL(r.url()).pathname !== '/api/v2/user/token/refresh')
				errors.push([width, r.status(), new URL(r.url()).pathname])
		})
		await p.goto(url + path)
		if (!sessions.has(name)) {
			await p.locator('input[autocomplete=username]').fill(name)
			await p.locator('#password').fill(LAB_LOGIN)
			await p.locator('button[type=submit]').click()
		}
		const area = p.locator('.discussion')
		const button = (name) => area.getByRole('button', { name, exact: true })
		const text = area.getByRole('textbox', { name: '评论正文' })
		try {
			await expect(area).toBeVisible({ timeout: 10000 })
		} catch (error) {
			await p.screenshot({ path: out + '/comments-' + width + '-' + name + '-enter.png' })
			throw error
		}
		sessions.set(name, await p.context().storageState())
		return { p, area, button, text }
	}
	const { p, area, button, text } = await enter('mapper')
	try {
		await button('写评论').click()
		await text.fill('北站已完成校准')
		await button('发布评论').click()
		const row = area.locator('article')
		await expect(row).toContainText('北站已完成校准')
		await button('回应任务').click()
		await button('⭐').click()
		await expect(button('⭐ 1')).toBeEnabled()
		await button('回应评论').click()
		await button('👍').click()
		await expect(button('👍 1')).toBeEnabled()
		await button('编辑评论').click()
		await text.fill('北站将在 18:20 复测')
		await button('保存评论').click()
		await expect(row).toContainText('18:20')
		await expect(button('删除评论')).toBeEnabled()
		await row.scrollIntoViewIfNeeded()
		await p.screenshot({ path: out + '/comments-' + width + '.png' })
		assert.equal(await area.evaluate((a) => a.scrollWidth > a.clientWidth + 1), false)
		for (const name of ['reader', 'editor']) {
			const other = await enter(name)
			await expect(other.area.locator('article')).toContainText('18:20')
			assert.equal(await other.button('编辑评论').count(), 0)
			assert.equal(await other.button('删除评论').count(), 0)
			assert.equal(await other.button('写评论').count(), Number(name === 'editor'))
			await other.p.close()
		}
		await button('删除评论').click()
		await button('取消').click()
		await expect(row).toContainText('18:20')
		await button('删除评论').click()
		await button('确认删除').click()
		await expect(row).toHaveCount(0)
		const posted = await request(path + '/comments', undefined, token)
		assert.equal(posted.total, 0)
		await button('写评论').click()
		await text.fill('尚未发送')
		let warned = false
		p.once('dialog', async (d) => {
			warned = true
			await d.dismiss()
		})
		await p.bringToFront()
		await p.locator('dialog.detail button[aria-label=关闭]').click()
		await expect.poll(() => warned).toBe(true)
		await expect(text).toContainText('尚未发送')
		await button('取消').click()
		console.log(
			ENGINE,
			width,
			'create, edit, task + comment reactions, read-only, second writer, delete, unsaved guard passed',
		)
	} catch (e) {
		await p.screenshot({ path: out + '/comments-' + width + '-error.png' })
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
