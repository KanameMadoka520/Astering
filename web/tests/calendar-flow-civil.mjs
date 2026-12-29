import assert from 'node:assert/strict'

export async function civil(
	{ actor, go, shot, newProject, make, grant, calendarRoute, taskRoute, expect, legacy, step },
	{
		user = 'calendar-civil-owner',
		visitor = 'calendar-civil-reader',
		width = 390,
		language = 'en',
		fromMonth = false,
	} = {},
) {
	const zh = language === 'zh-CN'
	const owner = await actor(user, width, language, 'Asia/Shanghai')
	const reader = fromMonth ? undefined : await actor(visitor, width, language, 'America/Los_Angeles')
	const project = await newProject(owner, 'Civil date laboratory')
	if (reader) await grant(owner, project.id, visitor, 0)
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
	const languageNames = {
		edit: zh ? (legacy ? '编辑日程' : '编辑任务') : legacy ? 'Edit schedule' : 'Edit task',
		start: zh ? (legacy ? '开始日期' : '开始') : legacy ? 'Start date' : 'Start',
		end: zh ? (legacy ? '最后一天（含当天）' : '结束') : legacy ? 'Last day (inclusive)' : 'End',
		timedStart: zh ? (legacy ? '开始日期' : '开始') : legacy ? 'Start Date' : 'Start',
		timedEnd: zh ? (legacy ? '结束日期' : '结束') : legacy ? 'End Date' : 'End',
		save: zh ? '保存' : 'Save',
		clear: zh ? '清除日程' : 'Clear schedule',
	}
	const pill = (p, task) =>
		legacy
			? p.locator(`.calendar-all-day-strip [data-task-id="${task.id}"]`)
			: btn(p.locator('.all-day'), task.title)
	const timed = (p, task) =>
		legacy
			? p.locator(`.calendar-time-body [data-task-id="${task.id}"][data-event-kind="range"]`)
			: p.locator('.event').filter({ hasText: task.title })
	const open = async (person, task, day, month = false) => {
		const p = person.page
		const press = (locator) => (width < 600 ? locator.tap() : locator.click())
		if (month) {
			const monthPath = '/calendar?' + new URLSearchParams({ view: 'month', date: day, project: project.id })
			const cells = p.locator(legacy ? '.calendar-month-cell' : '.calendar-content.month [data-day]')
			await go(person, monthPath, () => expect(cells).toHaveCount(42))
			await press(p.locator((legacy ? '[data-calendar-date="' : '[data-day="') + day + '"]'))
			const scoped = p.locator(legacy ? '#calendar-selected-day' : '.calendar-content.month aside')
			await press(
				legacy
					? scoped.locator(`[data-task-id="${task.id}"][data-event-kind="all_day"]`)
					: scoped.getByText(task.title, { exact: true }),
			)
		} else {
			await go(person, calendar(day), () => expect(pill(p, task)).toBeVisible())
			await press(pill(p, task))
		}
	}
	const fields = legacy
		? page.locator('.task-all-day form')
		: page.getByRole('dialog', { name: languageNames.edit, exact: true })
	const start = () => fields.getByLabel(languageNames.start, { exact: true })
	const end = () => fields.getByLabel(languageNames.end, { exact: true })
	const toggle = () =>
		fields.getByRole('checkbox', {
			name: zh ? '全天，包含首尾两天' : 'All day, including both dates',
			exact: true,
		})
	const timedStart = () => fields.getByLabel(languageNames.timedStart, { exact: true })
	const timedEnd = () => fields.getByLabel(languageNames.timedEnd, { exact: true })
	const edit = async () => {
		await btn(page, languageNames.edit).click()
		await expect(fields).toBeVisible()
	}
	const save = async (task, action = languageNames.save) => {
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

	step(width + ' owner changes the two civil dates')
	await open(owner, event, '2026-11-03', fromMonth)
	await edit()
	await expect(start()).toHaveValue('2026-11-03')
	await expect(end()).toHaveValue('2026-11-05')
	await start().fill('2026-11-04')
	await end().fill('2026-11-06')
	await end().scrollIntoViewIfNeeded()
	await shot(page, width + '-calendar-edit-civil')
	assertDates(await save(event), '2026-11-04', '2026-11-07')

	if (reader) {
		step('read-only other account sees the same first date in a different timezone')
		await go(reader, calendar('2026-11-03'), () =>
			expect(reader.page.locator('[data-timeline-date="2026-11-03"]')).toBeVisible(),
		)
		await expect(pill(reader.page, event)).toHaveCount(0)
		await open(reader, event, '2026-11-04')
		await expect(btn(reader.page, languageNames.edit)).toHaveCount(0)
		assertDates(await reader.api(taskRoute(event.id)), '2026-11-04', '2026-11-07')
		await shot(reader.page, width + '-calendar-readonly-civil')
	}

	step(width + ' owner converts to a timed range and reopens it')
	if (!fromMonth) await owner.settings({ language, timezone: 'America/Los_Angeles', week_start: 1 })
	await open(owner, event, '2026-11-04', fromMonth)
	await edit()
	await expect(start()).toHaveValue('2026-11-04')
	await expect(end()).toHaveValue('2026-11-06')
	if (legacy) await btn(fields, zh ? '改为指定时间' : 'Switch to timed schedule').click()
	else await toggle().uncheck()
	await expect(timedStart()).toHaveValue('')
	await expect(timedEnd()).toHaveValue('')
	await timedStart().fill('2026-11-04T09:15')
	await timedEnd().fill('2026-11-04T10:45')
	const converted = await save(event)
	assertDates(converted, '', '')
	const timedUtc = fromMonth ? ['01:15', '02:45'] : ['17:15', '18:45']
	assert.equal(Date.parse(converted.start_date), Date.parse('2026-11-04T' + timedUtc[0] + ':00Z'))
	assert.equal(Date.parse(converted.end_date), Date.parse('2026-11-04T' + timedUtc[1] + ':00Z'))
	if (fromMonth) {
		await page.reload()
		await expect(page.locator('dialog[open]').filter({ hasText: event.title })).toBeVisible()
		const reopened = await owner.api(taskRoute(event.id))
		assert.equal(Date.parse(reopened.start_date), Date.parse(converted.start_date))
		assert.equal(Date.parse(reopened.end_date), Date.parse(converted.end_date))
	}
	await go(owner, calendar('2026-11-04'), () => expect(timed(page, event)).toBeVisible())
	await expect(pill(page, event)).toHaveCount(0)
	await timed(page, event).scrollIntoViewIfNeeded()
	await shot(page, width + '-calendar-converted-timed')

	step('owner clears the second schedule while preserving its deadline')
	await open(owner, clear, '2026-11-07')
	await edit()
	if (!legacy) await toggle().uncheck()
	const cleared = await save(clear, legacy ? languageNames.clear : languageNames.save)
	assertDates(cleared, '', '')
	for (const date of [cleared.start_date, cleared.end_date]) assert.ok(!date || Date.parse(date) < 0)
	await go(owner, calendar('2026-11-07'), () =>
		expect(page.locator('[data-timeline-date="2026-11-07"]')).toBeVisible(),
	)
	await expect(pill(page, clear)).toHaveCount(0)
	const deadline = legacy
		? page.locator(`.calendar-time-body [data-task-id="${clear.id}"][data-event-kind="due"]`)
		: page.getByRole('button', { name: /Clear the schedule only/ })
	await go(
		owner,
		fromMonth
			? calendarRoute(project.id, '2026-11-10', '12:00')
			: calendarRoute(project.id, '2026-11-09', '20:00'),
		() => expect(deadline).toBeVisible(),
	)
	await deadline.scrollIntoViewIfNeeded()
	await shot(page, width + '-calendar-retained-deadline')
	assert.equal(owner.writes.length, 3)
	assert.deepEqual(owner.errors, [])
	if (reader) {
		assert.deepEqual(reader.errors, [])
		assert.equal(reader.writes.length, 0)
		await reader.context.close()
	}
	await owner.context.close()
	return {
		width,
		language,
		civilMutation: '2026-11-04/07',
		timed: timedUtc.join('/') + 'Z',
		deadline: due,
		writes: 3,
		readerWrites: reader?.writes.length,
	}
}
