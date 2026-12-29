import assert from 'node:assert/strict'

const calendar = (value) => new URL(value).pathname === '/api/v2/tasks/calendar'

export async function calendarWeek({ actor, go, shot, newProject, expect, legacy, step }) {
	step('mixed-duration New York week retains local time on both sides of the clock change')
	const desktop = await actor('mapper', 1440, 'en', 'America/New_York')
	await desktop.settings({ week_start: 0 })
	const clock = await newProject(desktop, 'Laboratory · repeated local hour')
	const desktopPath =
		'/calendar?' +
		new URLSearchParams({ view: 'week', date: '2026-11-01', at: '01:00', project: clock.id, zoom: 100 })
	const [fall, normal] = ['2026-11-01', '2026-11-02']
	const day = (date) => desktop.page.locator('[data-timeline-date="' + date + '"]')
	const slot = (date, hour) =>
		legacy
			? day(date).locator('[data-slot-minute="' + hour * 60 + '"] .calendar-variable-tick')
			: day(date).locator('[data-cell$="-' + hour + '"] small')
	const schedule = desktop.page.waitForResponse((response) => response.ok() && calendar(response.url()))
	await go(desktop, desktopPath)
	const real = await (await schedule).json()
	assert.equal(real.timezone, 'America/New_York')
	assert.deepEqual(
		real.days
			.slice(0, 2)
			.map((range) => [range.date, (Date.parse(range.end_at) - Date.parse(range.start_at)) / 3600000]),
		[
			[fall, 25],
			[normal, 24],
		],
	)
	await expect(day(fall).locator(legacy ? '.calendar-time-slot' : '[data-cell]')).toHaveCount(25)
	await expect(day(normal).locator(legacy ? '.calendar-time-slot' : '[data-cell]')).toHaveCount(24)
	await desktop.page
		.locator(legacy ? '.calendar-time-scroll' : '.calendar-content .viewport')
		.evaluate((node) => (node.scrollTop = 0))
	await shot(desktop.page, '1440-new-york-variable-week')
	await expect(slot(fall, 1)).toHaveText(/01:00 GMT(?:-|−)4/)
	await expect(slot(fall, 2)).toHaveText(/01:00 GMT(?:-|−)5/)
	await expect(slot(normal, 1)).toHaveText('01:00')
	await expect(slot(normal, 2)).toHaveText('02:00')
	await expect(desktop.page.locator(legacy ? '.calendar-ruler-tick' : '.hours > span.digits')).toHaveCount(0)
	assert.ok(await desktop.page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1))
	assert.deepEqual(desktop.writes, [])
	assert.deepEqual(desktop.errors, [])
	await desktop.context.close()
	return { fallHours: 25, regularHours: 24, writes: 0 }
}

export async function calendarMonth(
	{ actor, go, shot, newProject, make, expect, legacy, step },
	{ user = 'calendar-keyboard-account', width = 390, language = 'zh-CN' } = {},
) {
	step(width + ' month selection does not reload, and PageDown moves focus and real data to the next month')
	const phone = await actor(user, width, language)
	const project = await newProject(phone, '月份键盘实验')
	const anchor = '2026-11-03'
	const rows = [
		['第一周旧安排', '2026-11-04'],
		['十一月当天安排', '2026-11-20'],
		['十二月当天安排', '2026-12-20'],
		['一月当天安排', '2027-01-20'],
	]
	for (const [title, date] of rows) await make(phone, project.id, { title, due_date: date + 'T01:00:00Z' })
	const { page } = phone
	await page.setViewportSize({ width, height: 900 })
	const monthCell = (date) =>
		page.locator(legacy ? '[data-calendar-date="' + date + '"]' : '[data-day="' + date + '"]')
	const cells = page.locator(legacy ? '.calendar-month-cell' : '.calendar-content.month [data-day]')
	const selected = page.locator(legacy ? '#calendar-selected-day' : '.calendar-content.month aside')
	const dateInput = legacy
		? page.locator('.calendar-date-input')
		: page.getByLabel(language === 'zh-CN' ? '跳转日期' : 'Go to date', { exact: true })
	const ranges = []
	page.on('request', (request) => {
		if (calendar(request.url())) ranges.push(new URL(request.url()).searchParams)
	})
	await go(
		phone,
		'/calendar?' + new URLSearchParams({ view: 'month', date: anchor, project: project.id }),
		() => expect(cells).toHaveCount(42),
	)
	await expect(
		page.locator(legacy ? '.calendar-month-view' : '.calendar-content.month .chart'),
	).toContainText(rows[0][0])
	const beforeSelection = ranges.length
	const target = monthCell(rows[1][1])
	await (width < 600 ? target.tap() : target.click())
	await expect(page).toHaveURL(/selected=2026-11-20/)
	assert.equal(new URL(page.url()).searchParams.get('date'), anchor)
	await expect(dateInput).toHaveValue(rows[1][1])
	await expect(selected).toContainText(rows[1][0])
	await expect(selected).not.toContainText(rows[0][0])
	assert.equal(ranges.length, beforeSelection)
	await page.reload()
	await expect(dateInput).toHaveValue(rows[1][1])
	await expect(selected).toContainText(rows[1][0])
	assert.equal(new URL(page.url()).searchParams.get('date'), anchor)
	await monthCell(rows[1][1]).focus()
	await page.keyboard.press('PageDown')
	await expect(dateInput).toHaveValue(rows[2][1])
	await expect(selected).toContainText(rows[2][0])
	await expect(selected).not.toContainText(rows[1][0])
	assert.equal(ranges.at(-1)?.get('from'), '2026-11-30')
	assert.equal(ranges.at(-1)?.get('to'), '2027-01-11')
	assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1))
	await shot(page, width + '-month-keyboard-next-selection')
	await expect(monthCell(rows[2][1])).toBeFocused()
	if (!legacy && width === 390) {
		step('a delayed month response respects a user who has moved focus')
		let release
		const loading = new Promise((resolve) => (release = resolve))
		let waiting = false
		await page.route('**/api/v2/tasks/calendar?*', async (route) => {
			const url = new URL(route.request().url())
			if (url.searchParams.get('from') !== '2026-12-28') return route.continue()
			waiting = true
			await loading
			return route.continue()
		})
		const nextPeriod = page.getByRole('button', { name: '下一段', exact: true })
		try {
			await page.keyboard.press('PageDown')
			await expect.poll(() => waiting).toBe(true)
			await nextPeriod.focus()
			await expect(nextPeriod).toBeFocused()
		} finally {
			release()
		}
		await expect(selected).toContainText(rows[3][0])
		await expect(nextPeriod).toBeFocused()
	}
	assert.deepEqual(phone.writes, [])
	assert.deepEqual(phone.errors, [])
	await phone.context.close()
	return { monthDates: 42, requestsWhenSelecting: 0, writes: 0 }
}
