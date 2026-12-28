import { base, api, account, browser, project, errors, folder, engine } from './ui-parity-context.mjs'
import { expect } from '@playwright/test'
import assert from 'node:assert/strict'

const root = '/projects/' + project
const year = new Date().getUTCFullYear()
const at = (date, y = year) => y + '-' + date + 'T12:00:00Z'
const history = '/projects/history'
const heading = 'Timeline parity'
const button = (p, name) => p.getByRole('button', { name, exact: true })
const day = (p, date) => p.locator('.history .chart [data-day="' + date + '"]')
const lane = (p, name) =>
	p.locator('.history article').filter({ has: p.getByRole('link', { name, exact: true }) })
const criteria = (p, key) => new URL(p.url()).searchParams.get(key)

async function request(actor, path, body, method = body ? 'POST' : 'GET') {
	const res = await actor.ctx.request.fetch(api + path, { headers: actor.headers, method, data: body })
	assert.ok(res.ok(), method + ' ' + path + ' ' + res.status())
	return res.status() === 204 ? undefined : res.json()
}

async function seed(writer) {
	await request(writer, '/user/settings/general', { timezone: 'UTC' }, 'PATCH')
	await request(writer, root, { title: heading + ' range' }, 'PATCH')
	const deadline = await request(writer, '/projects', { title: heading + ' deadline' })
	const past = await request(writer, '/projects', { title: heading + ' past' })
	const whole = await request(writer, root + '/tasks', {
		title: 'Range planned this year',
		start_date: at('01-01'),
		end_date: at('12-31'),
		percent_done: 0.5,
	})
	await request(writer, root + '/tasks', { title: 'Undated task excluded' })
	await request(writer, '/projects/' + deadline.id + '/tasks', {
		title: 'Submit on one day',
		due_date: at('02-05'),
	})
	await request(writer, '/projects/' + deadline.id, { is_archived: true }, 'PATCH')
	await request(writer, '/projects/' + past.id + '/tasks', {
		title: 'Last year only',
		start_date: at('03-01', year - 2),
		end_date: at('03-20', year - 2),
	})
	const result = await request(
		writer,
		'/projects/timeline?year=' + year + '&q=' + encodeURIComponent(heading) + '&timezone=UTC',
	)
	assert.equal(result.total, 2)
	assert.equal(result.undated_tasks, 1)
	const due = result.items.find((item) => item.id === deadline.id)
	assert.equal(due.scheduled_days, 0)
	assert.equal(due.elapsed_days, 0)
	assert.equal(due.deadline_only_tasks, 1)
	assert.deepEqual(due.scheduled_spans ?? [], [])
	assert.deepEqual(due.deadline_days, [{ date: year + '-02-05', count: 1, open: 1, done: 0 }])
	return { whole: whole.id, deadline: deadline.id }
}

async function desktop(writer, tasks) {
	const { p } = writer
	const schedule = base + history + '?year=' + year + '&q=' + encodeURIComponent(heading)
	const range = lane(p, heading + ' range')
	const due = lane(p, heading + ' deadline')
	const rows = p.locator('.history article')
	await p.goto(schedule)
	await expect(p.getByRole('link', { name: 'Schedules' })).toHaveAttribute('aria-current', 'page')
	await expect(rows).toHaveCount(2)
	await expect(range.getByRole('progressbar')).toHaveAttribute('value', '50')
	await expect(range.locator('.bar.scheduled')).toHaveCount(1)
	await expect(range.locator('.bar.elapsed')).toHaveCount(1)
	await expect(due).toContainText('Archived')
	await expect(due).toContainText('Due dates only this year')
	await expect(due.locator('i.mark')).toHaveCount(1)
	await expect(due.locator('.bar')).toHaveCount(0)
	await expect(p.getByText('1 undated task excluded')).toBeVisible()
	const filter = p.getByRole('combobox', { name: 'Project status' })
	await filter.selectOption('archived')
	await expect(rows).toHaveCount(1)
	await expect(due).toBeVisible()
	await filter.selectOption('active')
	await expect(range).toBeVisible()
	await expect(due).toHaveCount(0)
	await filter.selectOption('all')
	await expect(rows).toHaveCount(2)
	const picked = day(p, year + '-02-05')
	await expect(picked).toHaveAttribute(
		'aria-label',
		/1 project scheduled · \d+ elapsed · 1 due across 1 project$/,
	)
	await picked.click()
	await expect.poll(() => criteria(p, 'day')).toBe(year + '-02-05')
	await expect(picked).toHaveAttribute('aria-pressed', 'true')
	await expect(rows).toHaveCount(2)
	await picked.press('ArrowRight')
	const next = day(p, year + '-02-12')
	await expect(next).toBeFocused()
	await next.press('Enter')
	await expect.poll(() => criteria(p, 'day')).toBe(year + '-02-12')
	await expect(rows).toHaveCount(1)
	await button(p, 'Whole year').click()
	await expect(rows).toHaveCount(2)
	await button(p, 'Mar').click()
	await expect.poll(() => criteria(p, 'month')).toBe('3')
	await expect(due).toContainText('No dates in this month')
	await p.getByRole('combobox', { name: 'Year', exact: true }).selectOption(String(year - 2))
	await expect.poll(() => criteria(p, 'month')).toBe(null)
	await expect(lane(p, heading + ' past')).toContainText('Elapsed / scheduled 20/20 days')
	await p.getByRole('combobox', { name: 'Year', exact: true }).selectOption(String(year - 5))
	await expect(p.getByText('No records in this range.')).toBeVisible()
	await button(p, String(year - 2)).click()
	await expect(lane(p, heading + ' past')).toBeVisible()

	await p.goto(schedule)
	await expect(range).toBeVisible()
	await p.evaluate(() => (window.timelineParity = true))
	await range.getByRole('link', { name: heading + ' range', exact: true }).click()
	await p
		.locator('[data-open="' + tasks.whole + '"]')
		.first()
		.click()
	await button(p.locator('dialog.detail'), 'Mark complete').click()
	await expect.poll(async () => (await request(writer, '/tasks/' + tasks.whole)).done).toBe(true)
	await p.goBack()
	await p.goBack()
	await expect(p).toHaveURL(/\/projects\/history\?/)
	await expect(range.getByRole('progressbar')).toHaveAttribute('value', '100')
	await expect(range).toContainText('Tasks done 1/1')
	assert.equal(await p.evaluate(() => window.timelineParity), true)
	await button(due, 'Only ' + heading + ' deadline').click()
	await expect.poll(() => criteria(p, 'project')).toBe(String(tasks.deadline))
	await expect(rows).toHaveCount(1)
	await expect(due.locator('.bar')).toHaveCount(0)
	await p.getByRole('link', { name: 'Milestones', exact: true }).click()
	await expect.poll(() => criteria(p, 'tab')).toBe('lifecycle')
	await expect(p.getByRole('link', { name: 'Milestones', exact: true })).toHaveAttribute(
		'aria-current',
		'page',
	)
	await expect(rows).toHaveCount(0)
	console.log('PASS', engine, 'timeline scope, keyboard, range versus deadline, completion and SPA return')
}

async function mobile() {
	for (const width of [390, 320]) {
		const { p, ctx } = await account(width, 'mapper', 844)
		const zh = width === 320
		await p.goto(base + history + '?year=' + year + '&month=2&q=' + encodeURIComponent(heading))
		await expect(day(p, year + '-01-01')).toHaveCount(0)
		await day(p, year + '-02-05').tap()
		await expect.poll(() => criteria(p, 'day')).toBe(year + '-02-05')
		await expect(p.locator('.history article')).toHaveCount(2)
		const target = await button(
			lane(p, heading + ' deadline'),
			(zh ? '只看 ' : 'Only ') + heading + ' deadline',
		).boundingBox()
		assert.ok(target?.width >= 43.5 && target?.height >= 43.5)
		assert.ok(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
		await button(p, zh ? '下月' : 'Next month').tap()
		await expect.poll(() => criteria(p, 'month')).toBe('3')
		await expect.poll(() => criteria(p, 'day')).toBe(null)
		await p.screenshot({ path: folder + '/timeline-' + width + '.png', animations: 'disabled' })
		await ctx.close()
		console.log(
			'PASS',
			engine,
			width,
			'touch month and day selection, reachable lane controls and no overflow',
		)
	}
}

try {
	const writer = await account(1366, 'mapper', 910)
	const tasks = await seed(writer)
	await desktop(writer, tasks)
	await mobile()
	assert.deepEqual(errors, [])
} finally {
	await browser.close()
}
