import assert from 'node:assert/strict'

export async function calendarCivilCreate({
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
	const first = '2026-11-03'
	const final = '2026-11-05'
	const exclusive = '2026-11-06'
	const results = []
	for (const [width, language] of [
		[1440, 'en'],
		[390, 'zh-CN'],
	]) {
		const zh = language === 'zh-CN'
		const owner = await actor(`calendar-civil-create-${width}`, width, language)
		const { page, words } = owner
		const project = await newProject(owner, zh ? '海站仪器校正' : 'Marine station instrumentation')
		const path = `/calendar?view=week&date=${first}&project=${project.id}`
		const title = zh ? '连续三日校正设备' : 'Three civil days of calibration'
		const overnightTitle = zh ? '午夜仪器检查' : 'Midnight instrumentation check'
		const timed = await make(owner, project.id, {
			title: overnightTitle,
			start_date: '2026-11-02T16:00:00Z',
			end_date: '2026-11-02T17:00:00Z',
		})
		const add = (day) =>
			page.getByRole('button', {
				name: legacy
					? `${zh ? '新建安排' : 'New schedule'} · ${day} · ${zh ? '全天' : 'All day'}`
					: `${zh ? '新建全天安排' : 'Add all-day event'} · ${day}`,
				exact: true,
			})
		const pill = (eventTitle) =>
			page
				.locator(legacy ? '.calendar-all-day-strip [data-event-kind="all_day"]' : '.all-day .pill')
				.filter({ hasText: eventTitle })
		const range = (id) =>
			page.locator(
				legacy
					? `.calendar-time-body [data-task-id="${id}"][data-event-kind="range"]`
					: `[data-event^="${id}:range:"]`,
			)
		const click = (element) => (width < 600 ? element.tap() : element.click())
		const form = page.getByRole('dialog', { name: words.dialog, exact: true })
		const endpoint = `/api/v2/projects/${project.id}/tasks`
		async function save(name) {
			const response = page.waitForResponse(
				(response) => response.request().method() === 'POST' && new URL(response.url()).pathname === endpoint,
			)
			await click(form.getByRole('button', { name: words.save, exact: true }))
			const receipt = await response
			assert.equal(receipt.status(), 201)
			const { id } = await receipt.json()
			const task = await owner.api(taskRoute(id))
			await expect(page.locator('dialog[open]').getByText(name, { exact: true }).first()).toBeVisible()
			await page.keyboard.press('Escape')
			await expect(page.locator('dialog[open]')).toHaveCount(0)
			return task
		}
		step(`${width} ${language} creates three inclusive civil days from the all-day lane`)
		await go(owner, path, () => expect(add(first)).toBeVisible())
		await click(add(first))
		const dates = form.locator('input[type="date"]')
		await expect(form.getByRole('switch', { name: zh ? '全天' : 'All day', exact: true })).toBeChecked()
		await expect(dates).toHaveCount(2)
		await expect(dates.first()).toHaveValue(first)
		await dates.last().fill(final)
		await form.getByPlaceholder(words.title, { exact: true }).fill(title)
		await shot(page, `${width}-create-all-day`)
		const read = await save(title)
		const { id } = read
		assert.equal(read.all_day, true)
		assert.equal(read.all_day_start, first)
		assert.equal(read.all_day_end, exclusive)
		assert.ok(!read.start_date || Date.parse(read.start_date) < 0)
		assert.ok(!read.end_date || Date.parse(read.end_date) < 0)
		await expect(pill(title)).toHaveCount(3)
		await expect(pill(overnightTitle)).toHaveCount(0)
		await expect(range(id)).toHaveCount(0)
		await expect(range(timed.id)).toHaveCount(1)

		step(`${width} ${language} real account timezone changes from Shanghai to Apia`)
		await owner.settings({ timezone: 'Pacific/Apia' })
		const responseInApia = page.waitForResponse((response) => {
			const url = new URL(response.url())
			return (
				response.ok() &&
				url.pathname === '/api/v2/tasks/calendar' &&
				url.searchParams.get('timezone') === 'Pacific/Apia'
			)
		})
		await go(owner, path, () => expect(pill(title)).toHaveCount(3))
		const window = await (await responseInApia).json()
		const row = window.items.find((task) => task.id === id)
		assert.equal(row.all_day_start, first)
		assert.equal(row.all_day_end, exclusive)
		await expect(range(timed.id)).toHaveCount(1)
		await expect(range(id)).toHaveCount(0)
		await shot(page, `${width}-three-civil-days-in-apia`)
		if (zh) {
			step('390 zh-CN creates a timed entry in a monthly calendar and reloads the same scope')
			const month = path.replace('view=week', 'view=month')
			const day = page.locator(`[data-agenda-date="${first}"]`)
			await go(owner, month, () => expect(day).toContainText(title))
			const actions = page.locator(legacy ? '.calendar-mobile-actions' : '.calendar-screen > footer.mobile')
			await actions.getByRole('button', { name: '新建安排', exact: true }).tap()
			const monthly = '月视图记录计划'
			await form.getByPlaceholder(words.title, { exact: true }).fill(monthly)
			await form.getByLabel(words.start, { exact: true }).fill(first + 'T09:00')
			await form.getByLabel(words.end, { exact: true }).fill(first + 'T10:00')
			const stored = await save(monthly)
			assert.equal(stored.title, monthly)
			assert.equal(new Date(stored.start_date).toISOString(), '2026-11-02T20:00:00.000Z')
			assert.equal(new Date(stored.end_date).toISOString(), '2026-11-02T21:00:00.000Z')
			await expect(day).toContainText(monthly)
			await page.reload()
			await expect(day).toContainText(monthly)
			await expect(page).toHaveURL(/[?&]view=month(?:&|$)/)
			const event = day.getByText(monthly, { exact: true })
			await event.scrollIntoViewIfNeeded()
			await expect(event).toBeInViewport()
			await shot(page, '390-timed-creation-in-month')
		}
		const browserWrites = zh ? 2 : 1
		assert.deepEqual(
			owner.writes,
			Array.from({ length: browserWrites }, () => ['POST', endpoint]),
		)
		assert.deepEqual(owner.errors, [])
		await owner.context.close()
		results.push({ width, language, days: 3, first, exclusive, timezone: 'Pacific/Apia', browserWrites })
	}
	return results
}
