import { chromium, webkit, firefox, expect } from '@playwright/test'
import { mkdirSync } from 'node:fs'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'

const { LAB_LOGIN, ASTERING_LAB_DIR, ENGINE = 'chromium' } = process.env
assert.ok(LAB_LOGIN && ASTERING_LAB_DIR && process.env.DATABASE_URL?.endsWith('/candidate'))
const url = 'http://127.0.0.1:13457/projects'
const out = ASTERING_LAB_DIR + '/journey/' + ENGINE
mkdirSync(out, { recursive: true })
const browser = await { chromium, webkit, firefox }[ENGINE].launch({
	executablePath: process.env.BROWSER_PATH,
})
const errors = []
try {
	for (const width of [1440, 390, 320]) {
		const p = await browser.newPage({
			locale: 'zh-CN',
			viewport: { width, height: width > 500 ? 900 : 748 },
			hasTouch: width < 500,
		})
		p.setDefaultTimeout(7500)
		p.on('pageerror', (e) => errors.push(e.message))
		const shot = async (label) => {
			await p.screenshot({ path: out + '/project-' + width + '-' + label + '.png' })
			await expect(p.locator('dialog[open],html')).not.toHaveCount(0)
			assert(
				await p
					.locator('dialog[open],html')
					.evaluateAll((nodes) => nodes.every((el) => el.scrollWidth <= el.clientWidth + 1)),
				label,
			)
		}
		const dialog = p.locator('dialog[open]')
		const title = '近岸航迹 · ' + randomUUID().slice(-6)
		const button = (name) => p.getByRole('button', { name, exact: true })
		try {
			await p.goto(url)
			await p.locator('input[autocomplete=username]').fill('mapper')
			await p.locator('#password').fill(LAB_LOGIN)
			await p.locator('button[type=submit]').click()
			await button('新建项目').click()
			await dialog.locator('[name=title]').fill(title)
			await dialog.locator('[name=identifier]').fill('LINE')
			await button('收藏项目').click()
			await button('#05858c').click()
			await shot('create')
			await button('创建并打开').click()
			await expect(dialog.getByRole('alert')).toContainText('编号')
			await dialog.locator('[name=identifier]').fill('S' + title.slice(-6))
			await button('创建并打开').click()
			await p.locator('[data-lane]').first().waitFor()
			await shot('new-board')
			await p.goBack()
			await p.getByRole('searchbox').fill(title)
			await button('编辑 ' + title).click()
			await dialog.locator('[name=title]').fill(title + ' · 完成')
			await button('保存').click()
			await button('编辑 ' + title + ' · 完成').click()
			await button('标记项目完成').click()
			await shot('confirm')
			await button('确认').click()
			await expect(p.locator('.record')).toContainText('已完成')
			await shot('index')
			const code = await p.locator('.record .digits').boundingBox()
			const state = await p.locator('.record .milestone').boundingBox()
			assert.ok(
				code.x + code.width <= state.x || code.y + code.height <= state.y,
				'project state overlaps code',
			)
			await p.reload()
			await button('编辑 ' + title + ' · 完成').click()
			await button('重新打开').click()
			await button('确认').click()
			await expect(p.locator('.record').filter({ hasText: title })).not.toContainText('已完成')
			await button('编辑 ' + title + ' · 完成').click()
			await dialog.locator('select').selectOption({ label: '海岸测绘计划' })
			await button('保存').click()
			await expect(dialog).toContainText('继承权限')
			await button('确认').click()
			await expect(dialog).toHaveCount(0)
			await button('编辑 ' + title + ' · 完成').click()
			await expect(dialog.locator('select option:checked')).toHaveText('海岸测绘计划')
			await button('归档项目').click()
			await button('确认').click()
			await expect(p.locator('.record').filter({ hasText: title })).toHaveCount(0)
			await button('已归档').click()
			await button('恢复 ' + title + ' · 完成').click()
			await button('确认').click()
			await expect(dialog).toHaveCount(0)
			await button('已归档').click()
			await expect(p.locator('.record').filter({ hasText: title })).toHaveCount(1)
			console.log(
				ENGINE,
				width,
				'create, duplicate, empty board, edit, complete, reload, reopen, move, archive and restore passed',
			)
		} catch (e) {
			await p.screenshot({ path: out + '/project-' + width + '-error.png' })
			throw e
		} finally {
			await p.close()
		}
	}
	assert.deepEqual(errors, [])
} finally {
	await browser.close()
}
