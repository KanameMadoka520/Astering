import { base, api, account, browser, project, errors, folder, probe, engine } from './ui-parity-context.mjs'
import { expect } from '@playwright/test'
import assert from 'node:assert/strict'

async function run(width, height, index) {
	const { ctx, p, headers } = await account(width, 'mapper', height)
	const text = 'Repeat <strong>alpha</strong> gamma'
	const repeated = index !== 5
	const lines = Array.from(
		{ length: 20 },
		(_, i) => '<p>' + (repeated ? text : 'paragraph' + i + ' alpha beta gamma delta') + '</p>',
	)
	const res = await ctx.request.post(api + '/projects/' + project + '/tasks', {
		headers,
		data: { title: 'North trail ' + width, description: lines.join('') },
	})
	assert.equal(res.status(), 201)
	const path = '/tasks/' + (await res.json()).id
	await p.goto(base + path)
	const description = p.locator('dialog[open] .description')
	const read = description.locator('.task-body p').nth(index)
	await expect(read).toBeVisible({ timeout: 20000 })
	await p.evaluate(() => document.fonts.ready)
	await read.scrollIntoViewIfNeeded()
	await expect(description.locator('.editor')).toHaveCount(0)
	const selected = repeated ? read.locator('strong') : read
	await selected.click({ position: { x: 5, y: 5 } })
	await expect(description.locator('.editor')).toHaveCount(0)
	const top = (await read.boundingBox()).y
	await selected.dblclick({ position: { x: 5, y: 5 } })
	const area = description.locator('.tiptap')
	if (probe) {
		await p.waitForTimeout(1000)
		console.log('OBSERVED', engine, width, 'editable areas after double click', await area.count())
		return
	}
	await expect(area).toBeFocused({ timeout: 15000 })
	await expect(description.getByRole('toolbar')).toBeVisible()
	const target = area.locator('p').nth(index)
	await p.screenshot({ path: folder + '/' + width + '-caret.png', animations: 'disabled' })
	const delta = (await target.boundingBox()).y - top
	console.log('POSITION', engine, width, index, { top, delta })
	assert.ok(Math.abs(delta) < 2)
	await p.keyboard.type('X')
	await expect(repeated ? target.locator('strong') : target).toContainText('X')
	await expect(area.locator('p').filter({ hasText: 'X' })).toHaveCount(1)
	await expect(area.locator('p').first()).not.toContainText('X')
	await p.keyboard.press('Control+s')
	await expect(description.getByRole('button', { name: 'Done', exact: true })).toBeVisible({ timeout: 12000 })
	await description.getByRole('button', { name: 'Done', exact: true }).click()
	await expect(read).toContainText('X')
	await p.reload()
	await expect(read).toContainText('X', { timeout: 15000 })
	const reader = await account(width, 'visitor', height)
	await reader.p.goto(base + path)
	const shared = reader.p.locator('dialog[open] .description')
	const sharedP = shared.locator('.task-body p').nth(index)
	await expect(sharedP).toContainText('X', { timeout: 20000 })
	await sharedP.dblclick({ position: { x: 5, y: 5 } })
	await expect(shared.getByRole('button', { name: 'Edit description' })).toHaveCount(0)
	await expect(shared.locator('.editor')).toHaveCount(0)
	console.log('PASS', engine, width, 'single click preserved, double click, caret, saved, shared read only')
	await reader.ctx.close()
	await ctx.close()
}

try {
	await run(1280, 600, 5)
	await run(390, 844, 16)
	assert.deepEqual(errors, [])
} finally {
	await browser.close()
}
