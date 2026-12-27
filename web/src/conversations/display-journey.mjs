import assert from 'node:assert/strict'
import { expect } from '@playwright/test'

export async function displays(p, base, shot, name) {
	await p.goto(base + 'ai?chat=018cf7ac-cee6-798d-9888-000000000043')
	const history = p.locator('.ar-phases')
	const publicStep = p.locator('[data-intermediate]')
	const roundOne = history.locator('.phase').first()
	await expect(publicStep).toHaveCount(1)
	await expect(publicStep).toContainText('正在核对近岸工作记录')
	await expect(roundOne).toContainText('list_projects')
	await expect(roundOne).not.toContainText('蓝岸试验')
	await expect(p.locator('.ar-content').filter({ hasText: '潮位勘测安排已确认' })).toHaveCount(1)
	const modal = p.locator('.ar-scenarios[open]')
	const open = async () => {
		await p.locator('.ar-profile').click()
		await p.locator('.ar-config[open] [data-scenarios]').click()
		await modal.locator('[data-display] summary').click()
	}
	const close = async () => {
		await p.keyboard.press('Escape')
		await expect(modal).toHaveCount(0)
	}
	await open()
	const field = (name) => modal.locator('[data-display-field=' + name + ']')
	await field('showIntermediate').uncheck()
	await field('expandReasoning').check()
	await field('expandToolDetails').check()
	await shot(p, name + '-display')
	await close()
	await expect(publicStep).toHaveCount(0)
	await expect(roundOne).toContainText('蓝岸试验')
	await expect(roundOne).toContainText('412')
	await expect(roundOne).toContainText('51')
	await expect(p.locator('body')).not.toContainText('non-display-sentinel')
	await p.reload()
	await expect(publicStep).toHaveCount(0)
	await expect(roundOne).toContainText('蓝岸试验')
	await expect(roundOne).toContainText('412')
	await expect(p.locator('body')).not.toContainText('non-display-sentinel')
	assert.ok(await history.evaluate((el) => el.scrollWidth <= el.clientWidth))
	await shot(p, name + '-phases')
	await open()
	await modal.locator('[data-display] button').click()
	await close()
	await expect(publicStep).toHaveCount(1)
	await expect(roundOne).not.toContainText('蓝岸试验')
	console.log('verified .81 display settings and public phases', name)
}
