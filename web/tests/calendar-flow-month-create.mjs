import assert from 'node:assert/strict'

export async function calendarMonthCreate({
	actor,
	go,
	shot,
	newProject,
	make,
	taskRoute,
	expect,
	legacy,
	step,
}) {
	const date = '2026-11-03'
	const scenarios = [
		[1440, 'en', 'mapper'],
		[390, 'zh-CN', 'editor'],
		[320, 'en', 'reader'],
	].filter(
		([width]) => !process.env.CALENDAR_CIVIL_WIDTH || width === Number(process.env.CALENDAR_CIVIL_WIDTH),
	)
	const results = []
	for (const [width, language, account] of scenarios) {
		step(`${width} ${language} creates one timed entry from the month toolbar`)
		const owner = await actor(account, width, language)
		const { page, words } = owner
		await page.setViewportSize({ width, height: 844 })
		const zh = language === 'zh-CN'
		const project = await newProject(owner, zh ? '海站月计划' : 'Marine station monthly schedule')
		const existing = zh ? '原仪器检查' : 'Existing instrumentation check'
		const title = zh ? '按账户时区新建检查' : 'Created in the account time zone'
		const path = `/calendar?view=month&date=${date}&project=${project.id}`
		const endpoint = `/api/v2/projects/${project.id}/tasks`
		await make(owner, project.id, {
			title: existing,
			start_date: '2026-11-03T03:00:00Z',
			end_date: '2026-11-03T04:00:00Z',
		})
		const day = page.locator(`[data-agenda-date="${date}"]`)
		const actions = page.locator(
			legacy
				? width <= 768
					? '.calendar-mobile-actions'
					: '.calendar-heading-actions'
				: width <= 768
					? '.calendar-screen > footer.mobile'
					: '.calendar-screen .cal-controls',
		)
		const press = (element) => (width <= 768 ? element.tap() : element.click())
		const form = page.getByRole('dialog', { name: words.dialog, exact: true })
		await go(owner, path, () => expect(day).toContainText(existing))
		await press(
			actions.getByRole('button', {
				name: zh ? '新建安排' : legacy ? 'New schedule' : 'Schedule',
				exact: true,
			}),
		)
		await form.getByPlaceholder(words.title, { exact: true }).fill(title)
		await form.getByRole('combobox').first().selectOption(String(project.id))
		await form.getByLabel(words.start, { exact: true }).fill(date + 'T09:00')
		await form.getByLabel(words.end, { exact: true }).fill(date + 'T10:00')
		assert.deepEqual(owner.writes, [])
		await shot(page, `${width}-month-toolbar-timed-form`)
		const receipt = page.waitForResponse(
			(response) => response.request().method() === 'POST' && new URL(response.url()).pathname === endpoint,
		)
		await press(form.getByRole('button', { name: words.save, exact: true }))
		const saved = await receipt
		assert.equal(saved.status(), 201)
		const { id } = await saved.json()
		const task = await owner.api(taskRoute(id))
		assert.equal(task.title, title)
		assert.equal(task.project_id, project.id)
		assert.equal(Date.parse(task.start_date), Date.parse('2026-11-03T01:00Z'))
		assert.equal(Date.parse(task.end_date), Date.parse('2026-11-03T02:00Z'))
		const open = page.locator('dialog[open]')
		await expect(open.getByText(title, { exact: true }).first()).toBeVisible()
		await page.keyboard.press('Escape')
		await expect(open).toHaveCount(0)
		await expect(page).toHaveURL(/[?&]view=month(?:&|$)/)
		await expect(day).toContainText(title)
		await page.reload()
		await expect(day).toContainText(existing)
		const visible = day.getByText(title, { exact: true })
		await expect(visible).toHaveCount(1)
		await visible.scrollIntoViewIfNeeded()
		await expect(visible).toBeInViewport()
		await expect(page).toHaveURL(/[?&]view=month(?:&|$)/)
		await shot(page, `${width}-month-toolbar-timed-reloaded`)
		assert.deepEqual(owner.writes, [['POST', endpoint]])
		assert.deepEqual(owner.errors, [])
		await owner.context.close()
		results.push({ width, language, timed: '01:00/02:00Z', browserWrites: 1 })
	}
	return results
}
