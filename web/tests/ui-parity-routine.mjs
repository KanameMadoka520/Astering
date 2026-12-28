import {
	base,
	api,
	account,
	browser,
	project,
	errors,
	folder,
	engine,
	probe,
	previousRoutineTask,
} from './ui-parity-context.mjs'
import { expect } from '@playwright/test'
import assert from 'node:assert/strict'

const root = '/projects/' + project
const taskPath = '/tasks/' + previousRoutineTask
const routinePath = taskPath + '/routine'
const button = (p, name) => p.getByRole('button', { name, exact: true })
const row = (p) => p.locator('[data-row="' + previousRoutineTask + '"]')
const viewport = (p) => p.evaluate(() => document.documentElement.scrollWidth <= innerWidth)

async function request(actor, path, body, method = body ? 'POST' : 'GET', code) {
	const res = await actor.ctx.request.fetch(api + path, { headers: actor.headers, method, data: body })
	if (code) assert.equal(res.status(), code, method + ' ' + path)
	else assert.ok(res.ok(), method + ' ' + path + ' ' + res.status())
	return res.status() === 204 ? undefined : res.json()
}

async function reminder(actor, width) {
	const { p } = actor
	const task = await request(actor, root + '/tasks', { title: 'Undated reminder ' + width })
	const path = '/tasks/' + task.id
	await request(
		actor,
		path + '/routine',
		{
			enabled: true,
			timezone: 'UTC',
			period: 'weekly',
			week_start: (new Date().getUTCDay() + 2) % 7,
			reset_hour: 4,
			target: 3,
			revision: 0,
		},
		'PUT',
	)
	const schedule = await request(actor, path + '/routine')
	await request(
		actor,
		path,
		{ reminders: [{ relative_to: 'routine_period_end', relative_period: -300 }] },
		'PATCH',
	)
	const inspect = p.getByRole('dialog', { name: 'Edit task' })
	const open = () => button(p.locator('dialog.detail'), 'Edit task').click()
	const anchor = inspect.getByRole('combobox', { name: 'Reminder type 1', exact: true })
	const amount = inspect.getByRole('spinbutton', { name: 'Offset', exact: true })
	await p.goto(base + path)
	await open()
	await expect(anchor).toHaveValue('routine_period_end')
	await expect(amount).toHaveValue('5')
	await expect(inspect.getByRole('combobox', { name: 'Direction', exact: true })).toHaveValue('-1')
	await expect(inspect).toContainText('Reminds you only if the period target has not been reached.')
	await amount.fill('10')
	await button(inspect, 'Save').click()
	await expect(inspect).toBeHidden()
	const saved = await request(actor, path)
	assert.equal(saved.reminders.length, 1)
	assert.equal(saved.reminders[0].relative_to, 'routine_period_end')
	assert.equal(saved.reminders[0].relative_period, -600)
	for (const date of [saved.start_date, saved.end_date, saved.due_date])
		assert.ok(!date || +date.slice(0, 4) <= 1)
	const trigger = Date.parse(schedule.next_reset_at) - 600000
	assert.equal(Date.parse(saved.reminders[0].reminder), trigger)
	const upcoming = async () =>
		(await request(actor, '/client/notifications/snapshot')).reminders.find((x) => x.task_id === task.id)
	assert.equal(Date.parse((await upcoming()).trigger_at), trigger)
	await request(actor, path + '/routine/check-in', {
		date: schedule.date,
		revision: schedule.revision,
		completed: true,
	})
	assert.equal(await upcoming(), undefined)
	await p.reload()
	await open()
	await expect(anchor).toHaveValue('routine_period_end')
	await expect(amount).toHaveValue('10')
	assert.ok(await viewport(p))
	console.log(
		'PASS',
		engine,
		width,
		'period reminder survives undated task and is scheduled only below target',
	)
}

async function daily(writer, editor, list, table, kanban) {
	const { p } = writer
	const url = (v) => base + root + '/' + v.id
	const swap = async (v) => {
		await p.getByRole('combobox', { name: 'Project view' }).first().selectOption(String(v.id))
		await expect(p).toHaveURL(url(v))
	}
	const state = (checked) => button(row(p), checked ? 'Undo check-in' : 'Check in for this period')
	const quickUndo = button(p, 'Undo')
	const stored = () => request(writer, taskPath)
	const record = () =>
		p.waitForResponse(
			(response) =>
				response.url() === api + routinePath + '/check-in' && response.request().method() === 'POST',
		)
	await p.goto(url(list))
	let receive = record()
	await state(false).click()
	assert.equal((await receive).status(), 200)
	await expect(state(true)).toBeVisible()
	let checked = await stored()
	assert.equal(checked.done, false)
	assert.equal(checked.routine.completed_period, true)
	if (!probe) {
		const at = checked.routine.completed_at
		receive = record()
		await quickUndo.click()
		const reversed = await receive
		assert.equal(reversed.status(), 200)
		const replay = reversed.request().postDataJSON()
		assert.equal(replay.expected_completed_at, at)
		assert.equal(replay.expected_current_amount, 1)
		await expect(state(false)).toBeVisible()
		await request(writer, routinePath + '/check-in', replay, 'POST', 409)

		receive = record()
		await state(false).click()
		const checkedResponse = await receive
		assert.equal(checkedResponse.request().postDataJSON().expected_current_amount, 0)
		assert.equal(checkedResponse.request().postDataJSON().expected_completed_at, '0001-01-01T00:00:00Z')
		await expect(quickUndo).toBeVisible()
		checked = await stored()
		const { date, revision, completed_at } = checked.routine
		await request(editor, routinePath + '/check-in', { date, revision, completed: false })
		const newer = await request(editor, routinePath + '/check-in', { date, revision, completed: true })
		assert.notEqual(newer.routine.completed_at, completed_at)
		receive = record()
		await quickUndo.click()
		assert.equal((await receive).status(), 409)
		await expect(
			p.getByText('This changed. Check the latest version before editing.', { exact: true }).first(),
		).toBeVisible()
		assert.equal((await stored()).routine.completed_at, newer.routine.completed_at)

		let replacement
		const checkEndpoint = api + routinePath + '/check-in'
		await p.route(
			checkEndpoint,
			async (route) => {
				const body = route.request().postDataJSON()
				assert.equal(body.completed, false)
				assert.equal(body.expected_current_amount, 1)
				assert.equal(body.expected_completed_at, newer.routine.completed_at)
				await request(editor, routinePath + '/check-in', { date, revision, completed: false })
				replacement = await request(editor, routinePath + '/check-in', { date, revision, completed: true })
				await route.continue()
			},
			{ times: 1 },
		)
		receive = record()
		await state(true).click()
		assert.equal((await receive).status(), 409)
		assert.notEqual(replacement.routine.completed_at, newer.routine.completed_at)
		assert.equal((await stored()).routine.completed_at, replacement.routine.completed_at)
		console.log('PASS', engine, 'guarded undo and replay, concurrent editor re-check preserved')
	}
	await swap(table)
	await expect(state(true)).toHaveAttribute('aria-pressed', 'true')
	await state(true).click()
	await expect(state(false)).toHaveAttribute('aria-pressed', 'false')
	await swap(kanban)
	const card = p.locator('[data-open="' + previousRoutineTask + '"]')
	const lane = await card.evaluate((el) => el.closest('[data-lane]').dataset.lane)
	await card.click({ modifiers: ['ControlOrMeta'] })
	await expect(p.getByRole('checkbox', { name: 'Undo check-in Daily field notes' })).toHaveAttribute(
		'aria-checked',
		'true',
	)
	assert.equal(await card.evaluate((el) => el.closest('[data-lane]').dataset.lane), lane)
	assert.equal((await stored()).done, false)
	const summary = await request(writer, routinePath)
	await request(writer, routinePath, { ...summary, paused: true }, 'PUT')
	await p.reload()
	await swap(list)
	await expect(row(p).locator('button.state')).toBeDisabled()
	await request(
		writer,
		routinePath + '/check-in',
		{ date: summary.date, revision: summary.revision + 1, completed: false },
		'POST',
		400,
	)
	console.log('PASS', engine, 'daily list, table, board Ctrl-click, open task, unchanged column, pause')
}

async function layout(writer, readers, list) {
	await request(
		writer,
		root + '/announcement',
		{ title: 'Studio notes', content: '<p>Finish today’s field notes.</p>', revision: 0 },
		'PUT',
	)
	for (const [actor, width] of readers) {
		const { p } = actor
		const zh = width === 320
		const press = (locator) => (width < 500 ? locator.tap() : locator.click())
		const notice = p.getByRole('dialog', { name: zh ? '项目公告' : 'Announcement' })
		const preferences = p.getByRole('dialog', { name: zh ? '账户与显示' : 'Account and display' })
		const routine = p.getByRole('dialog', { name: zh ? '周期打卡' : 'Periodic check-ins' })
		for (const tone of ['light', 'dark', 'stars']) {
			await p.goto(base + root + '/' + list.id)
			await press(button(p, zh ? '账户与显示' : 'Account and display'))
			await preferences.getByRole('combobox', { name: zh ? '外观' : 'Theme', exact: true }).selectOption(tone)
			await press(button(preferences, zh ? '关闭' : 'Close'))
			await expect(p.locator('html')).toHaveAttribute('data-tone', tone)
			await expect(row(p).locator('button.state')).toHaveAttribute('aria-pressed', 'true')
			await press(button(p, zh ? '项目公告' : 'Announcement'))
			await expect(notice.getByRole('heading', { name: 'Studio notes' })).toBeVisible()
			assert.ok(await viewport(p))
			await press(button(notice, zh ? '关闭' : 'Close'))
			await press(row(p).locator('[data-open="' + previousRoutineTask + '"]'))
			await press(button(p.locator('dialog.detail'), zh ? '记录与设置' : 'History & settings'))
			await press(button(routine, zh ? '历史' : 'History'))
			await expect(routine.locator('.line')).toHaveCount(2)
			assert.ok(await viewport(p))
			assert.ok(await routine.evaluate((el) => el.scrollWidth <= el.clientWidth + 1))
			if (width === 320) await p.screenshot({ path: folder + '/routine-history-' + tone + '.png' })
		}
		console.log(
			'PASS',
			engine,
			width,
			'view and announcement, two retained check-ins, light/dark/starlight layout',
		)
	}
}

async function legacySite(writer, list) {
	const summary = await request(writer, routinePath)
	await request(writer, routinePath, { ...summary, paused: false }, 'PUT')
	await request(writer, routinePath + '/check-in', {
		date: summary.date,
		revision: summary.revision + 1,
		completed: false,
	})
	const legacy = await account(1280, 'mapper', 910)
	const { p } = legacy
	await p.route(api + '/info', async (route) => {
		const response = await route.fetch()
		const { routine_check_in_guards, ...body } = await response.json()
		assert.equal(routine_check_in_guards, true)
		await route.fulfill({ response, json: body })
	})
	await p.goto(base + root + '/' + list.id)
	const receive = p.waitForResponse((response) => response.url() === api + routinePath + '/check-in')
	await button(row(p), 'Check in for this period').click()
	const checked = await receive
	assert.equal(checked.status(), 200)
	assert.deepEqual(Object.keys(checked.request().postDataJSON()).sort(), ['completed', 'date', 'revision'])
	await expect(button(row(p), 'Undo check-in')).toBeVisible()
	await expect(button(p, 'Undo')).toHaveCount(0)
	await legacy.ctx.close()
	console.log(
		'PASS',
		engine,
		'without the advertised guard the original request body and row toggle are used',
	)
}

try {
	const writer = await account(1280, 'mapper', 910)
	const phone = await account(390, 'mapper', 910)
	const compact = await account(320, 'visitor', 774)
	const editor = await account(1280, 'reader', 910)
	await request(writer, root + '/users', { username: 'reader', permission: 1 })
	const { views } = await request(writer, root)
	const [list, table, kanban] = ['list', 'table', 'kanban'].map((kind) =>
		views.find((v) => v.view_kind === kind),
	)
	await reminder(writer, 1280)
	await reminder(phone, 390)
	await daily(writer, editor, list, table, kanban)
	await layout(
		writer,
		[
			[writer, 1280],
			[phone, 390],
			[compact, 320],
		],
		list,
	)
	if (!probe) await legacySite(writer, list)
	assert.deepEqual(errors, [])
} finally {
	await browser.close()
}
