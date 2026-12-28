import { base, api, account, browser, project, errors, folder, probe, engine } from './ui-parity-context.mjs'
import { expect } from '@playwright/test'
import assert from 'node:assert/strict'

async function run(width) {
	const { ctx, p, headers } = await account(width, 'mapper')
	const tap = (el, options) => (width < 500 ? el.tap(options) : el.click(options))
	const one = 'Pine' + width,
		many = 'Work To Do ' + width
	const made = await ctx.request.post(api + '/projects', { headers, data: { title: one } })
	assert.equal(made.status(), 201)
	const single = (await made.json()).id
	const other = await ctx.request.post(api + '/projects', { headers, data: { title: many } })
	assert.equal(other.status(), 201)
	const multi = (await other.json()).id
	for (const id of [project, single, multi]) {
		const res = await ctx.request.post(api + '/projects/' + id + '/tasks', {
			headers,
			data: { title: 'North cabin ' + id + ' / ' + width },
		})
		assert.equal(res.status(), 201)
	}
	await p.goto(base + '/filters/new')
	const rule = p.locator('textarea[name=rule]')
	const name = p.locator('input[name=name]')
	const popup = p.locator('.filter-paper [role=listbox]')
	const date = p.locator('.filter-paper input[type=date]')
	const sample = p.locator('.filter-sample')
	const save = p.locator('.filter-paper button[type=submit]')
	const shot = async (label) => {
		await p.screenshot({ path: folder + '/' + width + '-' + label + '.png', animations: 'disabled' })
		assert.equal(
			await p
				.locator('.filter-paper,.filter-grid,fieldset,.composer')
				.evaluateAll((nodes) => nodes.some((n) => n.scrollWidth > n.clientWidth + 1)),
			false,
		)
	}
	await name.fill('Ridge filter ' + width)
	await rule.fill('project = Pi')
	if (probe) {
		console.log('OBSERVED', engine, width, 'project suggestions', await popup.count())
		return
	}
	await expect(popup).toBeVisible()
	await p.keyboard.press('Escape')
	await expect(popup).toHaveCount(0)
	await expect(name).toHaveValue('Ridge filter ' + width)
	await expect(rule).toHaveValue('project = Pi')
	await rule.fill('project = ' + one.slice(0, -1))
	await rule.press('Enter')
	await expect(rule).toHaveValue('project = ' + one)
	await expect(sample.first()).toContainText('North cabin ' + single)
	await rule.fill('done = false && project = North')
	await tap(popup.getByRole('option').filter({ hasText: 'North ridge' }))
	await expect(rule).toHaveValue('done = false && project = North ridge')
	await rule.fill('project in Work')
	await expect(popup).toBeVisible()
	await shot('project')
	await tap(popup.getByRole('option').filter({ hasText: many }))
	await expect(rule).toHaveValue('project in ' + many)
	await expect(rule).toBeFocused()
	await p.keyboard.type(', ' + one.slice(0, -1))
	await tap(popup.getByRole('option').filter({ hasText: one }))
	const display = 'project in ' + many + ', ' + one
	await expect(rule).toHaveValue(display)
	await expect(sample).toHaveCount(2)
	await expect(sample.filter({ hasText: 'North cabin ' + single })).toHaveCount(1)
	await expect(sample.filter({ hasText: 'North cabin ' + multi })).toHaveCount(1)
	const post = p.waitForResponse((r) => r.request().method() === 'POST' && r.url().endsWith('/filters'))
	await tap(save)
	const created = await post
	assert.equal(created.status(), 201)
	const saved = await created.json()
	const canonical = 'project in ' + multi + ', ' + single
	assert.equal(saved.filters.filter, canonical)
	const path = '/projects/' + (-saved.id - 1) + '/settings/edit'
	await p.waitForURL(/\/projects\/-\d+/)
	await p.goto(base + path)
	await expect(rule).toHaveValue(display, { timeout: 15000 })
	await tap(rule)
	await rule.press('Control+End')
	await rule.press('Space')
	await expect(rule).toHaveValue(display + ' ')
	await expect(save).toBeDisabled()
	const dates = 'dueDate=2024-01-01\n&&startDate=2024-02-02'
	await rule.fill(dates)
	await expect(date).toHaveCount(0)
	async function at(index) {
		const position = await rule.evaluate((field, index) => {
			const style = getComputedStyle(field)
			const context = document.createElement('canvas').getContext('2d')
			context.font = style.fontSize + ' ' + style.fontFamily
			const line = field.value.split('\n')[index]
			return {
				x: parseFloat(style.paddingLeft) + context.measureText(line.slice(0, line.indexOf('2024') + 2)).width,
				y:
					parseFloat(style.paddingTop) +
					(parseFloat(style.lineHeight) || parseFloat(style.fontSize) * 1.2) * (index + 0.55),
			}
		}, index)
		assert.ok(Number.isFinite(position.x) && Number.isFinite(position.y))
		await tap(rule, { position })
	}
	await at(0)
	await expect(date).toHaveValue('2024-01-01')
	await at(1)
	await expect(date).toHaveValue('2024-02-02')
	await shot('date')
	await tap(name)
	await expect(date).toHaveCount(0)
	await at(0)
	await rule.press('Escape')
	await expect(date).toHaveCount(0)
	await rule.press('Alt+ArrowDown')
	await expect(date).toBeFocused()
	await date.fill('2025-03-16')
	await tap(p.locator('.composer .date button'))
	await expect(rule).toHaveValue(dates.replace('2024-01-01', '2025-03-16'))
	const patch = p.waitForResponse(
		(r) => r.request().method() === 'PATCH' && r.url().endsWith('/filters/' + saved.id),
	)
	await tap(save)
	const response = await patch
	assert.equal(response.status(), 200)
	assert.equal((await response.json()).filters.filter, 'due_date=2025-03-16\n&&start_date=2024-02-02')
	await p.waitForURL(/\/projects\/-\d+\/?(?:\d+)?$/)
	await p.goto(base + path)
	await expect(rule).toHaveValue('due_date=2025-03-16\n&&start_date=2024-02-02', { timeout: 15000 })
	console.log(
		'PASS',
		engine,
		width,
		'project names to IDs, live preview, list, keyboard, touch, Escape, create, reload, date anchors, patch',
	)
	await ctx.close()
}

try {
	for (const width of [320, 390, 1366]) await run(width)
	assert.deepEqual(errors, [])
} finally {
	await browser.close()
}
