import { expect } from '@playwright/test'

// Encrypted .81 files, real Rust routes and synthetic, loopback-only gateway.
export async function recovery(p, base, shot, name, id) {
	const open = async (n) => {
		await p.goto(base + 'ai?chat=018cf7ac-cee6-798d-9888-' + String(n).padStart(12, '0'))
		await expect(p.locator('.ar-resume:visible')).toHaveCount(1)
	}
	await open(id)
	const footer = p.locator('.ar-waiting')
	// A terminal SSE frame updates the visible text before the authorized
	// GET rechecks the full record. Finish that read before replacing the
	// entire document in this test, just as a user would review the result.
	const committed = p.waitForResponse(
		(r) =>
			r.ok() &&
			r.url().endsWith('/api/v2/ai/conversations/018cf7ac-cee6-798d-9888-' + String(id).padStart(12, '0')),
	)
	await footer.locator('button').click()
	await expect(p.locator('.ar-content').last()).toContainText('模拟结果')
	expect(await (await committed).finished()).toBeNull()
	await expect(p.locator('.ar-resume:visible')).toHaveCount(0)

	await open(id + 1)
	await footer.locator('button.solid').click()
	const menu = p.locator('.ar-config[open]')
	await expect(menu.locator('pre').first()).toContainText('4')
	await expect(menu.locator('.ar-resume')).toContainText(/再次确认|again/)
	await expect(menu.locator('button.solid')).toContainText(/重新生成预览|Refresh preview/)
	await shot(p, name + '-legacy-review')
	await menu.locator('button.solid').click()
	await expect(menu).toHaveCount(0)
	await expect(p.locator('.ar-resume:visible')).toHaveCount(0)
	await footer.locator('button.solid').click()
	await expect(menu.locator('pre').first()).toContainText('6')
	await expect(menu.locator('button.solid')).toContainText(/批准执行|Approve/)
	await menu.locator('button.solid').click()
	await expect(p.locator('.ar-content').last()).toContainText('simulated')

	await open(id + 2)
	await expect(p.locator('.ar-resume:visible')).toContainText(/禁止重试|uncertain/)
	await expect(p.locator('.ar-byline > b')).toContainText(/仅供查阅|Read only/)
	await expect(footer.locator('button.solid')).toHaveCount(0)
	await expect(footer.locator('button')).toContainText(/结束本回合|End turn/)
	await shot(p, name + '-legacy-unknown')
	await footer.locator('button').click()
	await expect(p.locator('.ar-profile')).toBeVisible()
	console.log(
		'legacy review, regenerated plan, explicit second confirmation and read-only unknown state OK',
		name,
	)
}
