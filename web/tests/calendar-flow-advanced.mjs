import assert from 'node:assert/strict'

export async function advancedCalendar({
	actor,
	go,
	shot,
	newProject,
	grant,
	calendarRoute,
	taskRoute,
	expect,
	legacy,
	step,
}) {
	const person = await actor('mapper', 390, 'zh-CN', 'Asia/Shanghai')
	const reader = await actor('editor', 390, 'en', 'America/Los_Angeles')
	const { page } = person
	const date = '2040-06-01'
	const title = '观测准备与每日复核'
	const location = '地点：<studio> & 合作空间'
	const note = '记录：带上 <方案> & 纸笔'
	const escaped = '<p>地点：&lt;studio&gt; &amp; 合作空间</p><p>记录：带上 &lt;方案&gt; &amp; 纸笔</p>'
	const project = await newProject(person, 'Laboratory · shared viewing')
	await grant(person, project.id, 'editor', 0)
	const path = calendarRoute(project.id, date, '09:00')

	step('advanced calendar form on a synthetic 390px Chinese phone')
	await go(person, path)
	const launch = legacy ? page.getByRole('navigation', { name: '日历快捷操作', exact: true }) : page
	await launch.getByRole('button', { name: '新建安排', exact: true }).tap()
	const form = page.getByRole('dialog', { name: person.words.dialog, exact: true })
	await expect(form).toContainText('Asia/Shanghai')
	const first = form.getByLabel(person.words.start, { exact: true })
	const last = form.getByLabel(person.words.end, { exact: true })
	const save = form.getByRole('button', { name: person.words.save, exact: true })
	await form.getByPlaceholder(person.words.title, { exact: true }).fill(title)
	await first.fill(date + 'T09:00')
	await last.fill(date + 'T10:00')
	await form
		.locator('summary')
		.filter({ hasText: /截止时间与(优先级|备注)/ })
		.tap()
	await form.getByLabel(legacy ? '截止时间' : '独立截止时间', { exact: true }).fill(date + 'T12:00')
	await form.getByRole('combobox', { name: /^优先级/ }).selectOption('3')
	if (legacy)
		await form
			.locator('summary')
			.filter({ hasText: /^\s*地点与备注\s*$/ })
			.tap()
	await form.getByRole('textbox', { name: '地点与备注', exact: true }).fill(location + '\n' + note)

	const exactName = legacy ? '准确提醒日期和时间' : '准确提醒时间'
	const exact = form.getByLabel(exactName, { exact: true })
	await expect(exact).toBeHidden()
	await form
		.locator('summary')
		.filter({ hasText: /^\s*提醒(\s*·\s*0)?\s*$/ })
		.tap()
	await exact.fill(date + 'T08:45')
	await form
		.locator('summary')
		.filter({ hasText: /^\s*重复\s*$/ })
		.tap()
	if (legacy) await form.getByRole('button', { name: '每天', exact: true }).tap()
	else {
		await form.getByLabel('重复方式', { exact: true }).selectOption('regular')
		await expect(form.getByLabel('重复间隔', { exact: true })).toHaveValue('1')
		await form.getByLabel('重复单位', { exact: true }).selectOption('day')
	}
	assert.deepEqual(person.writes, [])
	await shot(page, '390-calendar-reminder-repeat-before-save')

	const requestPath = '/api/v2/projects/' + project.id + '/tasks'
	const created = page.waitForResponse(
		(response) => response.request().method() === 'POST' && new URL(response.url()).pathname === requestPath,
	)
	await save.tap()
	const receipt = await created
	assert.equal(receipt.status(), 201)
	const { id } = await receipt.json()
	assert.deepEqual(person.writes, [['POST', requestPath]])
	const verify = (task) => {
		assert.equal(task.title, title)
		assert.equal(task.priority, 3)
		assert.equal(task.repeat_after, 86400)
		assert.equal(task.repeat_mode, 0)
		assert.equal(task.description, escaped)
		for (const [field, instant] of [
			['start_date', date + 'T01:00:00Z'],
			['end_date', date + 'T02:00:00Z'],
			['due_date', date + 'T04:00:00Z'],
		])
			assert.equal(Date.parse(task[field]), Date.parse(instant), field)
		assert.equal(task.reminders.length, 1)
		assert.equal(task.reminders[0].relative_to, '')
		assert.equal(task.reminders[0].relative_period, 0)
		assert.equal(Date.parse(task.reminders[0].reminder), Date.parse(date + 'T00:45:00Z'))
	}
	verify(await person.api(taskRoute(id)))
	const browserNote = page.getByText(note, { exact: true })
	await expect(browserNote).toBeVisible()
	await browserNote.scrollIntoViewIfNeeded()
	await shot(page, '390-calendar-created-notes')
	await page.reload()
	await expect(browserNote).toBeVisible()
	assert.deepEqual(person.writes, [['POST', requestPath]])
	verify(await person.api(taskRoute(id)))

	step('independent read-only actor checks the same saved schedule in another time zone')
	verify(await reader.api(taskRoute(id)))
	const readerDay = '2040-05-31'
	await go(reader, legacy ? taskRoute(id) : calendarRoute(project.id, readerDay, '18:00') + '&task=' + id)
	await expect(reader.page.getByText(note, { exact: true })).toBeVisible()
	await shot(reader.page, '390-calendar-reminder-readonly-different-zone')
	assert.deepEqual(reader.writes, [])
	assert.deepEqual(person.errors, [])
	assert.deepEqual(reader.errors, [])
	await reader.context.close()
	await person.context.close()
	return {
		creates: 1,
		exactReminders: 1,
		repeatSeconds: 86400,
		ownerZone: 'Asia/Shanghai',
		readerZone: 'America/Los_Angeles',
	}
}
