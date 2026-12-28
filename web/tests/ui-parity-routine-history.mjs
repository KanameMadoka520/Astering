import { base, api, account, browser, project, errors, folder, engine } from './ui-parity-context.mjs'
import { expect } from '@playwright/test'
import assert from 'node:assert/strict'

const root = '/projects/' + project
const button = (p, name) => p.getByRole('button', { name, exact: true })

async function request(actor, path, body, method = body ? 'POST' : 'GET', code) {
	const res = await actor.ctx.request.fetch(api + path, { headers: actor.headers, method, data: body })
	if (code) assert.equal(res.status(), code, method + ' ' + path)
	else assert.ok(res.ok(), method + ' ' + path + ' ' + res.status())
	return res.status() === 204 ? undefined : res.json()
}

function routinePanel(p, zh) {
	const details = p.locator('dialog.detail')
	return {
		details,
		open: button(details, zh ? '记录与设置' : 'History & settings'),
		modal: p.getByRole('dialog', { name: zh ? '周期打卡' : 'Periodic check-ins', exact: true }),
	}
}

async function checkDaily(writer, member) {
	const { id } = await request(writer, root + '/tasks', { title: 'Evening field record' })
	const path = '/tasks/' + id
	const routine = path + '/routine'
	const timezone = 'America/Los_Angeles'
	await request(writer, root + '/users', { username: 'reader', permission: 1 })
	const user = await request(member, '/user')
	await request(writer, routine, { enabled: true, timezone, revision: 0 }, 'PUT')
	const config = await request(writer, routine)
	await request(member, routine + '/check-in', {
		date: config.date,
		revision: config.revision,
		completed: true,
	})
	const stored = await request(
		writer,
		routine + '/history?year=' + config.date.slice(0, 4) + '&month=' + config.date.slice(5, 7),
	)
	const record =
		stored.items.find((row) => row.date === config.date) ??
		stored.periods.find((row) => row.date === config.date)
	assert.equal(record.completed_by_id, user.id)
	assert.equal(record.timezone, timezone)
	const time = new Intl.DateTimeFormat('en', {
		timeZone: timezone,
		hour: '2-digit',
		minute: '2-digit',
		hourCycle: 'h23',
	}).format(new Date(record.completed_at))
	await request(writer, root + '/users/reader', { permission: 0 }, 'PUT')
	const browser = routinePanel(member.p, false)
	await member.p.goto(base + path)
	await browser.open.click()
	await button(browser.modal, 'History').click()
	await expect(browser.modal.locator('.line')).toHaveCount(1)
	const detail = browser.modal.locator('.line .recorded')
	await expect(detail.getByText(time, { exact: true })).toHaveAttribute('datetime', record.completed_at)
	await expect(detail).toContainText(timezone + ' · By you')
	await expect(button(browser.modal, 'Settings')).toHaveCount(0)
	await expect(button(browser.modal, 'Save changes')).toHaveCount(0)
	await request(writer, root + '/users/reader', undefined, 'DELETE', 204)
	const denied = await member.ctx.request.get(
		api + routine + '/history?year=' + config.date.slice(0, 4) + '&month=' + config.date.slice(5, 7),
		{ headers: member.headers },
	)
	assert.ok([403, 404].includes(denied.status()))
	await member.ctx.close()
	const owner = routinePanel(writer.p, false)
	await writer.p.goto(base + path)
	await owner.open.click()
	await button(owner.modal, 'History').click()
	await expect(owner.modal.locator('.line .recorded')).toContainText('By account #' + user.id)
	await expect(owner.modal.locator('.line .recorded')).not.toContainText('reader')
	await button(owner.modal, 'Previous month').click()
	await expect(owner.modal.getByText('No check-ins this month', { exact: true })).toBeVisible()
	await button(owner.modal, 'Next month').click()
	await expect(owner.modal.locator('.line .recorded')).toContainText(timezone + ' · By account #' + user.id)
	console.log('PASS', engine, 'stored time and zone, self and former member, read only and denied access')
}

async function checkQuota(writer) {
	const { id } = await request(writer, root + '/tasks', { title: 'Reading practice' })
	const path = '/tasks/' + id
	const routine = path + '/routine'
	await request(
		writer,
		routine,
		{
			enabled: true,
			timezone: 'Asia/Shanghai',
			revision: 0,
			target: 5,
			period: 'weekly',
			week_start: 1,
			unit: 'sessions',
		},
		'PUT',
	)
	const weekly = await request(writer, routine)
	const { p } = writer
	const ui = routinePanel(p, true)
	await p.goto(base + path)
	await ui.open.tap()
	await ui.modal.getByLabel('本期累计量', { exact: true }).fill('2')
	await button(ui.modal, '保存打卡').tap()
	await expect(ui.modal.locator('.meter')).toContainText('2 / 5 sessions')
	await button(ui.modal, '设置').tap()
	await ui.modal.getByRole('combobox', { name: '周期', exact: true }).selectOption('monthly')
	await ui.modal.getByLabel('每月起始日', { exact: true }).fill('31')
	await ui.modal.getByLabel('每期目标', { exact: true }).fill('10')
	await ui.modal.getByLabel('单位', { exact: true }).fill('pages')
	await button(ui.modal, '保存打卡').tap()
	await expect(ui.modal.locator('.meter')).toContainText('0 / 10 pages')
	const monthly = await request(writer, routine)
	assert.deepEqual(
		[monthly.period, monthly.month_day, monthly.target, monthly.current_amount],
		['monthly', 31, 10, 0],
	)
	assert.notEqual(monthly.schedule_key, weekly.schedule_key)
	const history = await request(
		writer,
		routine + '/history?year=' + weekly.date.slice(0, 4) + '&month=' + weekly.date.slice(5, 7),
	)
	const previous = history.periods.find((row) => row.schedule_key === weekly.schedule_key)
	assert.deepEqual(
		[previous.amount, previous.target, previous.unit, previous.completed_at],
		[2, 5, 'sessions', null],
	)
	await button(ui.modal, '历史').tap()
	const originalMonth = weekly.date.slice(0, 7)
	const shownMonth = monthly.date.slice(0, 7)
	if (originalMonth !== shownMonth)
		await button(ui.modal, originalMonth > shownMonth ? '下个月' : '上个月').tap()
	await expect(ui.modal.locator('.line')).toContainText('2 / 5 sessions')
	await expect(ui.modal.locator('.line')).toContainText('未达标')
	await expect(ui.modal.locator('.line .recorded time')).toHaveCount(0)
	assert.ok(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
	assert.ok(await ui.modal.evaluate((dialog) => dialog.scrollWidth <= dialog.clientWidth + 1))
	await p.screenshot({ path: folder + '/routine-history-320.png', animations: 'disabled' })
	console.log(
		'PASS',
		engine,
		'320 weekly progress preserved after monthly transition, no invented completion or overflow',
	)
}

try {
	const writer = await account(1366, 'mapper', 910)
	const member = await account(1366, 'reader', 910)
	const compact = await account(320, 'mapper', 800)
	await checkDaily(writer, member)
	await checkQuota(compact)
	assert.deepEqual(errors, [])
} finally {
	await browser.close()
}
