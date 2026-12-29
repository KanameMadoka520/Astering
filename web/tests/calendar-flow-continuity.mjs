import assert from 'node:assert/strict'

async function continuity({ actor, go, shot, newProject, make, expect, legacy, step }, width, language) {
	const mobile = width <= 768
	const zh = language === 'zh-CN'
	const owner = await actor({ 1440: 'mapper', 390: 'editor', 320: 'reader' }[width], width, language)
	const { page, context } = owner
	await page.setViewportSize({ width, height: 844 })
	const project = await newProject(owner, 'Observatory scheduling')
	const date = '2026-11-03'
	const meeting = await make(owner, project.id, {
		title: 'Morning equipment briefing',
		description: '<p>Compare the pressure readings before opening the station.</p>',
		start_date: date + 'T02:00:00Z',
		end_date: date + 'T03:00:00Z',
	})
	const earlier = await make(owner, project.id, {
		title: 'Review the antenna positions',
		start_date: date + 'T00:00:00Z',
		end_date: date + 'T01:00:00Z',
	})
	const overlapping = await make(owner, project.id, {
		title: 'Overlapping radio check',
		start_date: date + 'T00:30:00Z',
		end_date: date + 'T01:30:00Z',
	})
	const unscheduled = await make(owner, project.id, { title: 'Unscheduled supply issue' })
	const midnight = await make(owner, project.id, {
		title: 'High priority overnight observations',
		start_date: '2026-11-02T15:30:00Z',
		end_date: '2026-11-02T16:30:00Z',
		due_date: '2026-11-02T17:00:00Z',
		priority: 3,
	})
	const deadline = await make(owner, project.id, {
		title: 'Deadline without an invented duration',
		due_date: date + 'T04:30:00Z',
	})
	const done = await make(owner, project.id, {
		title: 'Completed maintenance sweep',
		start_date: date + 'T05:00:00Z',
		end_date: date + 'T06:00:00Z',
		done: true,
	})
	const windows = []
	page.on('request', (request) => {
		const url = new URL(request.url())
		if (url.pathname === '/api/v2/tasks/calendar') windows.push(url.searchParams)
	})
	const column = (day) => page.locator(`[data-timeline-date="${day}"]`)
	const event = (scope, row, kind) =>
		scope.locator(
			legacy ? `[data-task-id="${row.id}"][data-event-kind="${kind}"]` : `[data-event^="${row.id}:${kind}:"]`,
		)
	const eventButton = column(date).getByRole(legacy ? 'link' : 'button', { name: new RegExp(meeting.title) })
	const axis = page.locator(legacy ? '.calendar-time-scroll' : '.calendar-screen .viewport')
	const modal = page.locator('dialog[open]').filter({ hasText: meeting.title })
	const description = modal.getByText('Compare the pressure readings before opening the station.', {
		exact: true,
	})
	const label = (name) => page.getByLabel(name, { exact: true })
	const hideDone = label(zh ? '隐藏已完成' : legacy ? 'Hide completed' : 'Hide done')
	const settingsName = zh ? '显示设置' : legacy ? 'Display options' : 'Display settings'
	const showFilters = async () => {
		if (mobile && !(await hideDone.isVisible())) {
			const control = legacy
				? page.locator('.calendar-filter-toggle')
				: page.getByRole('button', { name: zh ? '筛选' : 'Filters', exact: true })
			await control.tap()
		}
	}
	const route =
		'/calendar?' + new URLSearchParams({ view: 'week', date, project: String(project.id), at: '09:00' })
	step(`${width} calendar week scope and separate deadline markers`)
	await go(owner, route, () => expect(eventButton).toBeVisible())
	await expect(page.locator('[data-timeline-date]')).toHaveCount(7)
	await expect(eventButton).toBeVisible()
	if (legacy) {
		await expect(event(column(date), earlier, 'range')).toBeVisible()
		await expect(event(column(date), overlapping, 'range')).toBeVisible()
	} else {
		const group = column(date).getByRole('button', {
			name: (zh ? '展开同时段安排' : 'View overlapping events') + ' · 2',
			exact: true,
		})
		await expect(group).toBeVisible()
		await (mobile ? group.tap() : group.click())
		const agenda = page.locator('dialog[open]')
		await expect(agenda.getByText(earlier.title, { exact: true })).toBeVisible()
		await expect(agenda.getByText(overlapping.title, { exact: true })).toBeVisible()
		await page.keyboard.press('Escape')
		await expect(agenda).toHaveCount(0)
	}
	await expect(event(column('2026-11-02'), midnight, 'range')).toHaveCount(1)
	await expect(event(column(date), midnight, 'range')).toHaveCount(1)
	await expect(event(column(date), midnight, 'due')).toHaveCount(1)
	await expect(event(column(date), deadline, 'due')).toHaveCount(1)
	await expect(event(column(date), deadline, 'range')).toHaveCount(0)
	await expect(event(column(date), done, 'range')).toHaveCount(0)
	await expect(event(column(date), unscheduled, 'range')).toHaveCount(0)
	assert.equal(windows[0]?.get('timezone'), 'Asia/Shanghai')
	assert.equal(windows[0]?.get('from'), '2026-11-02')
	assert.equal(windows[0]?.get('to'), '2026-11-09')

	step(`${width} same document and scroll position after closing a weekly task`)
	const windowCount = windows.length
	if (legacy) await showFilters()
	if (legacy || mobile) await page.getByRole('button', { name: settingsName, exact: true }).click()
	const scale = page.getByRole('slider', { name: zh ? /^时间轴缩放/ : /^Time scale/ })
	await scale.focus()
	await scale.press('End')
	await expect(page).toHaveURL(/[?&]zoom=250(?:&|$)/)
	if (legacy || mobile) await page.keyboard.press('Escape')
	await eventButton.scrollIntoViewIfNeeded()
	const scroll = () => axis.evaluate(({ scrollTop, scrollLeft }) => ({ scrollTop, scrollLeft }))
	const before = await scroll()
	assert.ok(before.scrollTop > 0)
	const href = new URL(page.url())
	const marker = await page.evaluateHandle(() => document.documentElement)
	const open = () => (mobile ? eventButton.tap() : eventButton.press('Enter'))
	await open()
	await expect(modal).toBeVisible()
	await expect(description).toBeVisible()
	await shot(page, `${width}-task-opened-on-zoomed-week`)
	await page.keyboard.press('Escape')
	await expect(modal).toHaveCount(0)
	await expect.poll(scroll).toEqual(before)
	assert.equal(await marker.evaluate((element) => element === document.documentElement), true)
	assert.equal(windows.length, windowCount)
	assert.equal(new URL(page.url()).searchParams.get('zoom'), '250')
	assert.equal(new URL(page.url()).searchParams.get('date'), href.searchParams.get('date'))

	step(`${width} reload an open task and return to week and saved filters`)
	await open()
	await expect(modal).toBeVisible()
	await page.reload()
	await expect(modal).toBeVisible()
	await expect(description).toBeVisible()
	await page.keyboard.press('Escape')
	await expect(modal).toHaveCount(0)
	await expect(page).toHaveURL(/[?&]zoom=250(?:&|$)/)
	await expect(page).toHaveURL(/[?&]view=week(?:&|$)/)
	await expect(eventButton).toBeVisible()
	if (legacy) await showFilters()
	if (legacy || mobile) await page.getByRole('button', { name: settingsName, exact: true }).click()
	await expect(scale).toHaveValue('250')
	if (legacy || mobile) await page.keyboard.press('Escape')
	if (legacy)
		await page
			.getByRole('combobox', { name: zh ? '日历视图' : 'Calendar view', exact: true })
			.selectOption('month')
	else if (mobile)
		await page.getByRole('combobox', { name: zh ? '视图' : 'View', exact: true }).selectOption('month')
	else await page.getByRole('button', { name: 'Month', exact: true }).click()
	const selected = legacy
		? page.locator(`[data-calendar-date="${date}"]`)
		: page.locator(`[data-day="${date}"]`)
	await selected.click()
	const agenda = page.locator(`[data-agenda-date="${date}"]`)
	await expect(agenda).toContainText(meeting.title)
	const important = label(
		zh ? (legacy ? '只看高优先级' : '高优先级') : legacy ? 'High priority only' : 'High priority',
	)
	await showFilters()
	await important.check()
	await expect(agenda).not.toContainText(meeting.title)
	await expect(agenda).toContainText(midnight.title)
	await important.uncheck()
	await hideDone.uncheck()
	await expect(agenda).toContainText(done.title)
	await page.reload()
	await showFilters()
	await expect(hideDone).not.toBeChecked()
	await expect(agenda).toContainText(done.title)
	await expect(page).toHaveURL(/[?&]view=month(?:&|$)/)
	assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true)
	await shot(page, `${width}-task-closed-and-month-filters-kept`)
	assert.deepEqual(owner.writes, [])
	assert.deepEqual(owner.errors, [])
	await context.close()
	return { width, language, zoom: 250, requestsWhileOpeningAndClosing: 0, scroll: before, wrote: false }
}

export async function calendarContinuity(dependencies) {
	return [
		await continuity(dependencies, 1440, 'en'),
		await continuity(dependencies, 390, 'zh-CN'),
		await continuity(dependencies, 320, 'en'),
	]
}
