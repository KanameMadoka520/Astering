import assert from 'node:assert/strict'

export async function civil({
	actor,
	go,
	shot,
	newProject,
	make,
	grant,
	calendarRoute,
	taskRoute,
	expect,
	legacy,
	step,
}) {
	const owner = await actor('calendar-civil-owner', 390, 'en', 'Asia/Shanghai')
	const reader = await actor('calendar-civil-reader', 390, 'en', 'America/Los_Angeles')
	const project = await newProject(owner, 'Civil date laboratory')
	await grant(owner, project.id, 'calendar-civil-reader', 0)
	const due = '2026-11-10T04:00:00Z'
	const allDay = { all_day: true, all_day_start: '2026-11-03', all_day_end: '2026-11-06', due_date: due }
	const event = await make(owner, project.id, { ...allDay, title: 'Three civil dates' })
	const clear = await make(owner, project.id, {
		...allDay,
		all_day_start: '2026-11-07',
		all_day_end: '2026-11-08',
		title: 'Clear the schedule only',
	})
	const { page } = owner
	const calendar = (day) => calendarRoute(project.id, day, '09:00')
	const btn = (root, name) => root.getByRole('button', { name, exact: true })
	const pill = (p, task) =>
		legacy
			? p.locator(`.calendar-all-day-strip [data-task-id="${task.id}"]`)
			: btn(p.locator('.all-day'), task.title)
	const timed = (p, task) =>
		legacy
			? p.locator(`.calendar-time-body [data-task-id="${task.id}"][data-event-kind="range"]`)
			: p.locator('.event').filter({ hasText: task.title })
	const open = async (person, task, day) => {
		await go(person, calendar(day))
		await expect(pill(person.page, task)).toBeVisible()
		await pill(person.page, task).click()
	}
	const fields = legacy
		? page.locator('.task-all-day form')
		: page.getByRole('dialog', { name: 'Edit task', exact: true })
	const start = () => fields.getByLabel(legacy ? 'Start date' : 'Start', { exact: true })
	const end = () => fields.getByLabel(legacy ? 'Last day (inclusive)' : 'End', { exact: true })
	const toggle = () => fields.getByRole('checkbox', { name: 'All day, including both dates', exact: true })
	const timedStart = () => fields.getByLabel(legacy ? 'Start Date' : 'Start', { exact: true })
	const timedEnd = () => fields.getByLabel(legacy ? 'End Date' : 'End', { exact: true })
	const edit = async () => {
		await btn(page, legacy ? 'Edit schedule' : 'Edit task').click()
		await expect(fields).toBeVisible()
	}
	const save = async (task, action = 'Save') => {
		const url = '/api/v2/tasks/' + task.id
		const before = owner.writes.length
		const ack = page.waitForResponse(
			(response) => response.request().method() === 'PATCH' && new URL(response.url()).pathname === url,
		)
		await btn(fields, action).click()
		assert.equal((await ack).status(), 200)
		await expect(fields).toHaveCount(0)
		assert.deepEqual(owner.writes.slice(before), [['PATCH', url]])
		const saved = await owner.api(taskRoute(task.id))
		assert.equal(Date.parse(saved.due_date), Date.parse(due))
		return saved
	}
	const assertDates = (task, first, exclusive) => {
		assert.equal(task.all_day, Boolean(first))
		assert.equal(task.all_day_start ?? '', first)
		assert.equal(task.all_day_end ?? '', exclusive)
	}

	step('owner changes the two civil dates at 390 pixels')
	await open(owner, event, '2026-11-03')
	await edit()
	await expect(start()).toHaveValue('2026-11-03')
	await expect(end()).toHaveValue('2026-11-05')
	await start().fill('2026-11-04')
	await end().fill('2026-11-06')
	await end().scrollIntoViewIfNeeded()
	await shot(page, '390-calendar-edit-civil')
	assertDates(await save(event), '2026-11-04', '2026-11-07')

	step('read-only other account sees the same first date in a different timezone')
	await go(reader, calendar('2026-11-03'))
	await expect(reader.page.getByRole('button', { name: /Nov.*3|3.*Nov/ }).first()).toBeVisible()
	await expect(pill(reader.page, event)).toHaveCount(0)
	await open(reader, event, '2026-11-04')
	await expect(btn(reader.page, legacy ? 'Edit schedule' : 'Edit task')).toHaveCount(0)
	assertDates(await reader.api(taskRoute(event.id)), '2026-11-04', '2026-11-07')
	await shot(reader.page, '390-calendar-readonly-civil')

	step('owner switches to Los Angeles time, converts to a timed range and reopens it')
	await owner.settings({ language: 'en', timezone: 'America/Los_Angeles', week_start: 1 })
	await open(owner, event, '2026-11-04')
	await edit()
	await expect(start()).toHaveValue('2026-11-04')
	await expect(end()).toHaveValue('2026-11-06')
	if (legacy) await btn(fields, 'Switch to timed schedule').click()
	else await toggle().uncheck()
	await expect(timedStart()).toHaveValue('')
	await expect(timedEnd()).toHaveValue('')
	await timedStart().fill('2026-11-04T09:15')
	await timedEnd().fill('2026-11-04T10:45')
	const converted = await save(event)
	assertDates(converted, '', '')
	assert.equal(Date.parse(converted.start_date), Date.parse('2026-11-04T17:15:00Z'))
	assert.equal(Date.parse(converted.end_date), Date.parse('2026-11-04T18:45:00Z'))
	await go(owner, calendar('2026-11-04'))
	await expect(timed(page, event)).toBeVisible()
	await expect(pill(page, event)).toHaveCount(0)
	await timed(page, event).scrollIntoViewIfNeeded()
	await shot(page, '390-calendar-converted-timed')

	step('owner clears the second schedule while preserving its deadline')
	await open(owner, clear, '2026-11-07')
	await edit()
	if (!legacy) await toggle().uncheck()
	const cleared = await save(clear, legacy ? 'Clear schedule' : 'Save')
	assertDates(cleared, '', '')
	for (const date of [cleared.start_date, cleared.end_date]) assert.ok(!date || Date.parse(date) < 0)
	await go(owner, calendar('2026-11-07'))
	await expect(pill(page, clear)).toHaveCount(0)
	await go(owner, calendarRoute(project.id, '2026-11-09', '20:00'))
	const deadline = legacy
		? page.locator(`.calendar-time-body [data-task-id="${clear.id}"][data-event-kind="due"]`)
		: page.getByRole('button', { name: /Clear the schedule only/ })
	await expect(deadline).toBeVisible()
	await deadline.scrollIntoViewIfNeeded()
	await shot(page, '390-calendar-retained-deadline')
	assert.equal(reader.writes.length, 0)
	assert.equal(owner.writes.length, 3)
	assert.deepEqual([...owner.errors, ...reader.errors], [])
	await reader.context.close()
	await owner.context.close()
	return {
		width: 390,
		civilMutation: '2026-11-04/07',
		timed: '17:15/18:45Z',
		deadline: due,
		writes: 3,
		readerWrites: 0,
	}
}
