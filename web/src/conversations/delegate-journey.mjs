import { expect } from '@playwright/test'
import assert from 'node:assert/strict'

// This helper runs only inside the isolated Rust test router. Unapproved
// Web and MCP calls are rejected by the simulator itself.
export async function grants(p, base, shot, name, short) {
	await p.goto(base + 'user/settings/ai')
	const panel = p.locator('.ar-settings')
	const box = panel.locator('dialog[open]')
	await panel.locator('[data-arona-connection=only] [data-edit]').click()
	await box.locator('[data-model-input]').selectOption('image')
	await box.locator('[data-connection-save]').click()
	await expect(box).toHaveCount(0)
	await panel.locator('[data-mcp-tab]').click()
	const label = 'Research ' + name
	await p.locator('[data-mcp-add]').click()
	await box.locator('[data-mcp-name]').fill(label)
	await box.locator('[data-mcp-url]').fill('https://remote.invalid/mcp')
	await box.locator('[data-mcp-key]').fill('test-only')
	await box.locator('[data-mcp-reads]').fill('inspect')
	await box.locator('input[type=checkbox]').first().check()
	await box.locator('[data-mcp-test]').click()
	await expect(box.locator('[data-mcp-evidence]')).toContainText('inspect')
	await box.locator('[data-mcp-save]').click()
	await panel.locator('article').filter({ hasText: label }).waitFor()

	await p.goto(base + 'ai?chat=' + short)
	const profile = p.locator('.ar-profile')
	const menu = p.locator('.ar-config[open]')
	await profile.click()
	await menu.locator('[data-mcp-pick]').click()
	await menu.locator('.ar-remote label').filter({ hasText: label }).locator('input').check()
	await menu.locator('[data-delegate]').check()
	const area = menu.locator('[data-child-access]')
	const mcp = area.locator('[data-child-server]')
	const image = area.locator('[data-child-image]')
	await expect(mcp).toHaveCount(1)
	await expect(mcp).not.toBeChecked()
	await expect(image).toHaveCount(1)
	await expect(image).not.toBeChecked()
	await expect(area).toContainText('prior.png')
	await expect(area).not.toContainText('missing.png')
	await mcp.check()
	await image.check()
	await expect(area).toContainText('MCP × 1')
	await area.locator('[data-child-reset]').click()
	await expect(mcp).not.toBeChecked()
	await expect(image).not.toBeChecked()
	await mcp.check()
	await image.check()
	await menu.locator('[data-mcp-pick]').click()
	await area.locator('[data-child-reset]').scrollIntoViewIfNeeded()
	const metrics = await area.evaluate((el) => {
		const dialog = el.closest('dialog')
		return [
			dialog.scrollWidth - dialog.clientWidth,
			el.scrollWidth - el.clientWidth,
			...[...el.querySelectorAll('label')].map((x) => x.offsetHeight),
		]
	})
	assert.ok(
		metrics[0] <= 1 && metrics[1] <= 1 && metrics.slice(2).every((h) => h >= 40),
		JSON.stringify(metrics),
	)
	await shot(p, name + '-delegation')
	await menu.locator('button.solid').click()
	await expect(p.locator('[data-child-indicator]')).toContainText('MCP × 1')
	await p.locator('.ar-composer textarea').fill('simulate_group')
	const submitted = p.waitForResponse((r) => r.request().method() === 'POST' && r.url().endsWith('/messages'))
	await p.locator('.ar-send').click()
	const accepted = await submitted
	assert.equal(accepted.status(), 201)
	const request = accepted.request().postDataJSON()
	assert.equal(request.subagent_access.image_ids.length, 1)
	assert.deepEqual(request.attachment_ids, request.subagent_access.image_ids)
	assert.equal(request.subagent_access.mcp_server_ids.length, 1)
	assert.deepEqual(request.mcp_server_ids, request.subagent_access.mcp_server_ids)
	const index = (await accepted.json()).turns.length - 1
	const article = p.locator('.ar-viewport article[data-index="' + index + '"]')
	await expect(article.locator('.ar-content')).toContainText('已汇总')
	const group = article.locator('[data-group]')
	await expect(group.locator('summary').first()).toContainText('2 / 2')
	await group.locator('summary').first().click()
	const receipt = group.locator('[data-child-receipt]')
	await expect(receipt).toContainText('MCP × 1')
	await expect(receipt).toContainText(request.attachment_ids[0].slice(0, 8))
	await expect(receipt).toContainText('prior.png')
	await expect(receipt).toContainText(request.subagent_access.mcp_server_ids[0].slice(0, 8))
	await expect(receipt).toContainText(label)
	await receipt.evaluate((el) => el.scrollIntoView({ block: 'center', behavior: 'instant' }))
	await expect(receipt).toBeInViewport({ ratio: 0.99 })
	assert.equal(
		await receipt.evaluate((el) => el.parentElement.scrollWidth > el.parentElement.clientWidth + 1),
		false,
	)
	await expect(p.locator('[data-child-indicator]')).toHaveCount(0)
	await shot(p, name + '-investigations')
	await profile.click()
	await expect(menu.locator('[data-delegate]')).not.toBeChecked()
	await menu.locator('[data-delegate]').check()
	await expect(image).not.toBeChecked()
	await expect(mcp).not.toBeChecked()
	await mcp.check()
	await menu.locator('[data-mcp-pick]').click()
	await menu.locator('.ar-remote label').filter({ hasText: label }).locator('input').uncheck()
	await expect(area.locator('[role=alert]')).toBeVisible()
	await area.locator('[data-child-reset]').click()
	await expect(area.locator('[role=alert]')).toHaveCount(0)
	await menu.locator('button.solid').click()
	console.log('delegation scope, sent-image references, clear, stale access and receipt OK', name)
}
