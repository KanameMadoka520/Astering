import { base, api, account, browser, project, errors, folder, engine, legacyTask, legacyPartialTask } from './ui-parity-context.mjs'
import { expect } from '@playwright/test'
import assert from 'node:assert/strict'

for (const width of [1366, 320]) {
	const zh = width === 320
	const actor = await account(width, 'mapper', 780)
	const { p } = actor
	const press = (node) => (zh ? node.tap() : node.click())
	const request = async (path, data, method = data ? 'POST' : 'GET') => {
		const res = await actor.ctx.request.fetch(api + path, { headers: actor.headers, method, data })
		assert.ok(res.ok(), path + ' ' + res.status())
		return res.json()
	}
	try {
		await request('/user/settings/general', { week_start: zh ? 0 : 1, timezone: 'Asia/Shanghai' }, 'PATCH')
		const path = '/projects/' + project
		const { views } = await request(path)
		const view = views.find((v) => v.view_kind === 'gantt')
		const start = await request(path + '/tasks', {
			title: 'Begins on opening day ' + width,
			start_date: '2030-01-06T16:00:00Z',
			end_date: '2030-01-08T19:00:00Z',
		})
		const end = await request(path + '/tasks', {
			title: 'Begins after final day ' + width,
			start_date: '2030-01-28T16:00:00Z',
			end_date: '2030-01-29T04:30:00Z',
		})
		const plain = await request(path + '/tasks', { title: 'Unscheduled ' + width })
		const spanning = await request(path + '/tasks', {
			title: 'Spans the entire range ' + width,
			start_date: '2030-01-02T10:00:00Z',
			end_date: '2030-02-02T10:00:00Z',
		})
		const allDay = await request(path + '/tasks', {
			title: 'All-day after range ' + width,
			all_day: true,
			all_day_start: '2030-01-29',
			all_day_end: '2030-02-01',
		})
		assert.ok(Number.isSafeInteger(legacyTask) && legacyTask > 0)
		assert.ok(Number.isSafeInteger(legacyPartialTask) && legacyPartialTask > 0)
		const legacy = { id: legacyTask }
		const legacyPartial = { id: legacyPartialTask }
		await p.goto(base + path + '/' + view.id + '?dateFrom=2030-01-01&dateTo=2030-01-31')
		const row = ({ id }) => p.locator('[data-open="' + id + '"]')
		const range = p.getByRole('button', { name: zh ? '时间范围' : 'Date range', exact: true })
		const modal = p.getByRole('dialog', { name: zh ? '时间范围' : 'Date range' })
		const calendar = modal.getByRole('region', { name: zh ? '日期范围日历' : 'Date range calendar' })
		await expect(row(start)).toBeVisible()
		await expect(row(end)).toBeVisible()
		await expect(row(plain)).toHaveCount(0)
		await expect(row(legacy)).toHaveCount(0)
		await expect(row(legacyPartial)).toHaveCount(0)
		await press(range)
		await expect(calendar.locator('.weekday').first()).toHaveText(zh ? '周日' : 'Mon')
		await press(calendar.getByRole('button', { name: '2030-01-07', exact: true }))
		await expect(modal.getByLabel(zh ? '开始日期' : 'From', { exact: true })).toHaveValue('2030-01-07')
		await expect(calendar.getByRole('button', { name: zh ? '选择结束日期' : 'Choose end date' }))
			.toHaveAttribute('aria-pressed', 'true')
		const final = calendar.getByRole('button', { name: '2030-01-28', exact: true })
		await final.focus()
		await final.press('ArrowLeft')
		await expect(calendar.getByRole('button', { name: '2030-01-27', exact: true })).toBeFocused()
		await p.keyboard.press('ArrowRight')
		await expect(final).toBeFocused()
		await p.keyboard.press('Enter')
		await expect(modal.getByLabel(zh ? '结束日期' : 'To', { exact: true })).toHaveValue('2030-01-28')
		await modal.getByRole('checkbox', { name: zh ? '也显示未安排日期的任务' : 'Include undated tasks' }).check()
		await p.screenshot({ path: folder + '/range-' + width + '.png' })
		await press(modal.getByRole('button', { name: zh ? '确定' : 'Confirm', exact: true }))
		await expect.poll(() => new URL(p.url()).searchParams.get('dateFrom')).toBe('2030-01-07')
		assert.equal(new URL(p.url()).searchParams.get('dateTo'), '2030-01-28')
		await expect(row(start)).toBeVisible()
		await expect(row(spanning)).toBeVisible()
		await expect(row(plain)).toBeVisible()
		await expect(row(end)).toHaveCount(0)
		await expect(row(allDay)).toHaveCount(0)
		await expect(row(legacy)).toBeVisible()
		await expect(row(legacyPartial)).toHaveCount(0)
		await press(row(start))
		const detail = p.getByRole('dialog', { name: zh ? '任务详情' : 'Task details' })
		await expect(detail).toBeVisible()
		await press(detail.getByRole('button', { name: zh ? '关闭' : 'Close', exact: true }).first())
		await p.reload()
		await expect(range).toContainText('2030-01-07 – 2030-01-28')
		await expect(row(plain)).toBeVisible()
		await expect(row(end)).toHaveCount(0)
		await expect(row(allDay)).toHaveCount(0)
		await expect(row(legacy)).toBeVisible()
		await expect(row(legacyPartial)).toHaveCount(0)
		assert.ok(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
		console.log('PASS', engine, width, 'configured week start, keyboard calendar, local range boundary, undated option, detail and reload preserve range')
	} finally {
		await actor.ctx.close()
	}
}
assert.deepEqual(errors, [])
await browser.close()
