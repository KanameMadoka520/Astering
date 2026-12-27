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
	const execution = p.locator('.ar-execution')
	await execution.locator(':scope > summary').click()
	await execution.locator('[data-run-prompt] summary').click()
	await expect(execution.locator('[data-run-prompt] pre')).toContainText('synthetic-hidden-symbol')
	await execution.locator('[data-report]').click()
	const diagnostics = p.locator('dialog.ar-report[open]')
	const content = await diagnostics.locator('textarea').inputValue()
	assert.doesNotMatch(
		content,
		/synthetic-hidden-symbol|non-display-sentinel|蓝岸实验|蓝岸试验|核对近岸|潮位勘测|list_projects/,
	)
	const document = JSON.parse(content)
	assert.equal(document.entry.metadata.status, 'completed')
	assert.equal(document.entry.metadata.steps[0].usage.reasoning_tokens, 51)
	assert.equal(document.entry.metadata.steps[0].usage.input, 412)
	assert.equal(document.entry.metadata.actions[0].success, true)
	assert.equal(document.includes_private_details, false)
	assert.ok(await diagnostics.evaluate((node) => node.scrollWidth <= node.clientWidth))
	await shot(p, name + '-report')
	const [download] = await Promise.all([
		p.waitForEvent('download'),
		diagnostics.locator('[data-report-download]').click(),
	])
	assert.match(download.suggestedFilename(), /^astering-diagnostic-\d+\.json$/)
	const bytes = []
	for await (const chunk of await download.createReadStream()) bytes.push(chunk)
	assert.equal(Buffer.concat(bytes).toString('utf8'), content)
	await download.delete()
	await p.keyboard.press('Escape')
	await expect(diagnostics).toHaveCount(0)
	console.log('verified .81 display settings, public phases and filtered diagnostic export', name)
}
