import assert from 'node:assert/strict'

export async function calendarWallTime({
	actor,
	go,
	shot,
	newProject,
	calendarRoute,
	taskRoute,
	expect,
	legacy,
	step,
}) {
	const owner = await actor('calendar-new-york', 320, 'en', 'America/New_York')
	const project = await newProject(owner, 'North pier gauge readings')
	const { page, words, writes } = owner
	await page.setViewportSize({ width: 320, height: 740 })
	const label = (name) => dialog.getByLabel(name, { exact: true })
	const dialog = page.getByRole('dialog', { name: words.dialog, exact: true })
	const title = dialog.getByPlaceholder(words.title, { exact: true })
	const submit = dialog.getByRole('button', { name: words.save, exact: true })
	const detail = page.locator('dialog[open]').filter({ hasNot: title })
	const open = async (date, at) => {
		await go(owner, calendarRoute(project.id, date, at), () =>
			expect(page.locator(`[data-timeline-date="${date}"]`)).toBeVisible(),
		)
		const actions = page.locator(legacy ? '.calendar-mobile-actions' : '.calendar-screen > footer.mobile')
		await actions.getByRole('button', { name: legacy ? 'New schedule' : 'Schedule', exact: true }).tap()
		await expect(dialog).toBeVisible()
	}
	const save = async (name, start, end) => {
		const receipt = page.waitForResponse(
			(response) =>
				response.request().method() === 'POST' &&
				new URL(response.url()).pathname === `/api/v2/projects/${project.id}/tasks`,
		)
		await submit.tap()
		const response = await receipt
		assert.equal(response.status(), 201)
		const { id } = await response.json()
		const stored = await owner.api(taskRoute(id))
		assert.equal(stored.title, name)
		assert.equal(new Date(stored.start_date).toISOString(), start)
		assert.equal(new Date(stored.end_date).toISOString(), end)
		await expect(detail).toContainText(name)
		await page.keyboard.press('Escape')
		await expect(detail).toHaveCount(0)
		return id
	}

	step('320 New York spring gap blocks creation then corrects local time')
	const spring = '2031-03-09'
	await open(spring, '03:00')
	const springTitle = 'Spring tide gauge inspection'
	await title.fill(springTitle)
	await label(words.start).fill(spring + 'T02:15')
	await label(words.end).fill(spring + 'T03:45')
	await submit.tap()
	await expect(
		dialog.getByText(legacy ? /A time skipped by a clock change/ : 'Skipped time', { exact: !legacy }),
	).toBeVisible()
	await expect(title).toHaveValue(springTitle)
	assert.deepEqual(writes, [])
	await shot(page, '320-spring-skipped-local-time')
	await label(words.start).fill(spring + 'T03:15')
	await save(springTitle, '2031-03-09T07:15:00.000Z', '2031-03-09T07:45:00.000Z')

	step('320 fall range starts in the first fold and ends in the second fold')
	const fall = '2031-11-02'
	await open(fall, '01:30')
	const fallTitle = 'Observe both readings of the repeated hour'
	await title.fill(fallTitle)
	await label(words.start).fill(fall + 'T01:45')
	await label(words.end).fill(fall + 'T01:15')
	const selectOffset = (instant) =>
		dialog.locator('select').filter({ has: page.locator(`option[value="${instant}"]`) })
	const start = '2031-11-02T05:45:00.000Z'
	const end = '2031-11-02T06:15:00.000Z'
	if (!legacy) {
		await expect(selectOffset(start)).toHaveAccessibleName('Starts · Select UTC offset')
		await expect(selectOffset(end)).toHaveAccessibleName('Ends · Select UTC offset')
	}
	await expect(selectOffset(start)).toHaveValue('')
	await expect(selectOffset(end)).toHaveValue('')
	await selectOffset(start).selectOption(start)
	await submit.tap()
	await expect(selectOffset(end)).toHaveValue('')
	assert.equal(writes.length, 1)
	await selectOffset(end).selectOption(end)
	await shot(page, '320-fall-two-distinct-offsets')
	const id = await save(fallTitle, start, end)

	step('320 cold read of the saved 30-minute fall interval')
	const interval = page.locator(
		legacy
			? `.calendar-time-body [data-task-id="${id}"][data-event-kind="range"]`
			: `[data-event^="${id}:range:"]`,
	)
	await go(owner, calendarRoute(project.id, fall, '01:30'), () => expect(interval).toBeVisible())
	await expect(interval).toContainText(/01:45\s+GMT[−-]4\s*[–-]\s*01:15\s+GMT[−-]5/)
	await interval.scrollIntoViewIfNeeded()
	await expect(interval).toBeInViewport()
	await shot(page, '320-fall-saved-real-duration')
	assert.equal(Date.parse(end) - Date.parse(start), 30 * 60_000)
	await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320)
	assert.deepEqual(
		writes,
		Array.from({ length: 2 }, () => ['POST', `/api/v2/projects/${project.id}/tasks`]),
	)
	assert.deepEqual(owner.errors, [])
	await owner.context.close()
	return {
		width: 320,
		deviceZone: 'Europe/Paris',
		accountZone: 'America/New_York',
		springBlocked: true,
		springCorrected: true,
		fallRequiresBothOffsets: true,
		start,
		end,
		fallElapsedMinutes: 30,
		writes: writes.length,
	}
}
