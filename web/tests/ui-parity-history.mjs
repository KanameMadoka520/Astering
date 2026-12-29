import { base, api, account, browser, project, errors, folder, engine } from './ui-parity-context.mjs'
import { expect } from '@playwright/test'
import assert from 'node:assert/strict'

const root = '/projects/' + project
const history = '/projects/history'
const year = new Date().getUTCFullYear()
const page = (year, extra = '') =>
	base + history + '?tab=lifecycle&project=' + project + '&year=' + year + extra
const record = (p) => p.locator('.history ol > li')
const button = (p, name) => p.getByRole('button', { name, exact: true })

async function request(actor, path, body, method = body ? 'POST' : 'GET', code) {
	const res = await actor.ctx.request.fetch(api + path, { headers: actor.headers, method, data: body })
	if (code) assert.equal(res.status(), code, method + ' ' + path)
	else assert.ok(res.ok(), method + ' ' + path + ' ' + res.status())
	return res.status() === 204 ? undefined : res.json()
}

async function verifyLifecycle() {
	const writer = await account(1366, 'mapper', 910)
	const { p } = writer
	const send = (path, body, method, code) => request(writer, path, body, method, code)
	await send('/user/settings/general', { timezone: 'UTC' }, 'PATCH')
	const task = await send(root + '/tasks', { title: 'Leave the parent task open' })
	const branch = await send('/projects', { title: 'Unfinished child project', parent_project_id: project })
	await p.goto(base + '/projects')
	await button(p, 'Edit North ridge').click()
	const dialog = p.getByRole('dialog')
	await button(dialog, 'Complete project').click()
	await expect(dialog).toContainText('Tasks and subprojects keep their current status.')
	await button(dialog, 'Confirm').click()
	await expect(dialog).toBeHidden()
	assert.equal((await send(root)).is_completed, true)
	assert.equal((await send('/projects/' + branch.id)).is_completed, false)
	assert.equal((await send('/tasks/' + task.id)).done, false)
	await send(root + '/completion', { completed: true })
	const statuses = p.getByRole('group', { name: 'Project status' })
	await expect(statuses.getByRole('button', { name: /^Active\b/ })).toHaveAttribute('aria-pressed', 'true')
	await expect(button(p, 'Edit North ridge')).toHaveCount(0)
	const completed = statuses.getByRole('button', { name: /^Completed\b/ })
	await completed.click()
	await expect(completed).toHaveAttribute('aria-pressed', 'true')
	await button(p, 'Edit North ridge').click()
	await button(dialog, 'Archive project').click()
	await button(dialog, 'Confirm').click()
	await expect(dialog).toBeHidden()
	assert.equal((await send(root)).is_archived, true)
	await p.goto(page(year))
	const records = record(p)
	await expect(records).toHaveCount(2)
	await expect(records.filter({ has: p.getByText('Completed', { exact: true }) })).toHaveCount(1)
	await expect(records.filter({ hasText: /Now\s*·\s*Complete\s+Archived/ })).toHaveCount(2)
	const stats = await p.locator('.stats').innerText()
	const marked = p.locator('.history [data-day]:not(.shade-0)')
	await expect(marked).toHaveCount(1)
	const day = await marked.getAttribute('data-day')
	await marked.click()
	await expect.poll(() => new URL(p.url()).searchParams.get('day')).toBe(day)
	await expect(p.locator('.history .records h2')).toContainText(day)
	await expect(records).toHaveCount(2)
	await expect.poll(() => p.locator('.stats').innerText()).toBe(stats)
	await p.screenshot({ path: folder + '/history-day.png' })
	await send(root, { is_archived: false }, 'PATCH')
	await send(root + '/completion', { completed: false })
	await button(p, 'Whole year').click()
	const kinds = p.getByRole('combobox', { name: 'Event type' })
	await kinds.selectOption('all')
	await expect(records).toHaveCount(4)
	await expect(records.filter({ hasText: /Now\s*·\s*Active/ })).toHaveCount(4)
	const list = (await send(history + '?project=' + project + '&year=' + year + '&kind=all')).items
	assert.deepEqual(list.map(({ kind }) => kind).sort(), ['archived', 'completed', 'reopened', 'unarchived'])
	assert.equal((await send('/tasks/' + task.id)).done, false)
	await button(p, 'Previous year').click()
	await expect(p.getByText('No records in this range.', { exact: true })).toBeVisible()
	await send(history + '?year=' + year + '&timezone=No/SuchZone', undefined, 'GET', 422)
	await send(history + '?year=2024&day=2024-02-30', undefined, 'GET', 422)

	const own = await send('/projects', { title: 'Private history fixture' })
	await send('/projects/' + own.id + '/completion', { completed: true })
	await writer.ctx.close()
	console.log(
		'PASS',
		engine,
		1366,
		'completion idempotency, lifecycle versus current status, annual total and day filters',
	)
}

async function verifyCalendar() {
	const reader = await account(320, 'visitor', 790)
	const { p } = reader
	const send = (path, body, method) => request(reader, path, body, method)
	let historyQuery = history + '?project=' + project + '&year=2031&timezone=Asia/Shanghai'
	const chinese = await send(historyQuery)
	assert.deepEqual(chinese.days, { '2031-01-01': 1 })
	historyQuery = history + '?project=' + project + '&year=2030&timezone=America/New_York'
	const western = await send(historyQuery)
	assert.deepEqual(western.days, { '2030-12-31': 1 })
	assert.equal((await send(history + '?year=' + year + '&q=Private%20history%20fixture')).total, 0)
	await send(
		'/user/settings/general',
		{
			timezone: 'Asia/Shanghai',
			frontend_settings: { color_schema: 'auto' },
		},
		'PATCH',
	)
	await p.emulateMedia({ colorScheme: 'light' })
	await p.goto(page(2031, '&month=1'))
	const onlyDay = p.locator('[data-day="2031-01-01"]')
	await expect(onlyDay).toBeVisible()
	await expect(p.locator('.history [data-day]')).toHaveCount(31)
	await expect(p.locator('.history .months button')).toHaveCount(12)
	await expect(p.locator('html')).toHaveAttribute('data-tone', 'light')
	const background = () => onlyDay.evaluate((el) => getComputedStyle(el).backgroundColor)
	const light = await background()
	await p.emulateMedia({ colorScheme: 'dark' })
	await expect(p.locator('html')).toHaveAttribute('data-tone', 'dark')
	await expect.poll(background).not.toBe(light)
	await onlyDay.tap()
	await expect.poll(() => new URL(p.url()).searchParams.get('day')).toBe('2031-01-01')
	await expect(record(p)).toHaveCount(1)
	await button(p, '全年记录').tap()
	await button(p, '日期未知 · 1').tap()
	await expect(record(p).locator('time')).toHaveText('日期未知')
	await expect(record(p)).toContainText('归档')
	assert.ok(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
	await p.screenshot({ path: folder + '/history-dark-unknown.png' })
	await reader.ctx.close()
	console.log(
		'PASS',
		engine,
		320,
		'time-zone year boundary, unknown legacy date, private history and light/dark calendar',
	)
}

try {
	await verifyLifecycle()
	await verifyCalendar()
	assert.deepEqual(errors, [])
} finally {
	await browser.close()
}
