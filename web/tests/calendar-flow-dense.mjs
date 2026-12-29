import assert from 'node:assert/strict'

export async function calendarDense({ actor, go, shot, newProject, expect, legacy, step }) {
	const owner = await actor('calendar-dense-desktop', 1440, 'en', 'UTC')
	const { page, context } = owner
	const project = await newProject(owner, 'Instrument booking')
	const day = '2026-11-02'
	const title = (index) => 'Dense fixture ' + (index + 1)
	const fixtures = Array.from({ length: 500 }, (_, index) => {
		const start = Date.UTC(2026, 10, 2 + Math.floor(index / 80), 6, (index % 80) * 10)
		return {
			title: title(index),
			start_date: new Date(start).toISOString(),
			end_date: new Date(start + 30 * 60_000).toISOString(),
		}
	})
	for (let index = 0; index < fixtures.length; index += 100)
		await owner.request(
			`/projects/${project.id}/tasks/bulk`,
			{ tasks: fixtures.slice(index, index + 100) },
			'POST',
			[201],
		)
	await context.addInitScript(() => {
		const work = { count: 0, duration: 0, max: 0 }
		window.calendarDenseWork = work
		new PerformanceObserver((list) => {
			for (const { duration } of list.getEntries()) {
				work.count++
				work.duration += duration
				work.max = Math.max(work.max, duration)
			}
		}).observe({ type: 'longtask', buffered: true })
	})
	const requests = []
	page.on('request', (request) => {
		const path = new URL(request.url()).pathname
		if (request.method() === 'GET' && path === '/api/v2/tasks/calendar') requests.push(path)
	})
	const axis = page.locator(legacy ? '.calendar-time-scroll' : '.calendar-screen .viewport')
	const track = axis.locator('[data-timeline-date]')
	const event = legacy ? '.calendar-event' : '.event'
	const overflow = legacy ? '.calendar-time-overflow' : '.overflow'
	const dayTrack = axis.locator(`[data-timeline-date="${day}"]`)
	const totals = (loc) =>
		loc.evaluateAll(
			(columns, { event, overflow }) => {
				let cards = 0
				let groups = 0
				let represented = 0
				for (const column of columns) {
					cards += column.querySelectorAll(event).length
					for (const group of column.querySelectorAll(overflow)) {
						groups++
						represented += Number(
							group.dataset.overflowCount ?? group.getAttribute('aria-label')?.match(/\d+$/)?.[0],
						)
					}
				}
				return { cards, groups, represented: represented + cards }
			},
			{ event, overflow },
		)
	const scroll = (height) =>
		axis.evaluate(
			(node, { height, legacy }) => {
				const heading = node.querySelector('.heads')?.clientHeight ?? 0
				const middle = legacy ? 0 : (node.clientHeight - heading) / 2
				return { top: node.scrollTop, anchorHour: (node.scrollTop + middle) / height }
			},
			{ height, legacy },
		)

	step('500 fixed events represented on a 1440 px weekly timeline')
	await go(
		owner,
		'/calendar?' + new URLSearchParams({ view: 'week', date: day, project: String(project.id) }),
	)
	await expect(track).toHaveCount(7)
	await expect.poll(async () => (await totals(track)).represented).toBe(500)
	const initial = await totals(track)
	assert.ok(initial.cards + initial.groups < 500)
	assert.equal((await totals(dayTrack)).represented, 80)

	step('local zoom from 100% to 250% preserves the reading anchor and all 500 events')
	if (legacy) await page.getByRole('button', { name: 'Display options', exact: true }).click()
	const scale = page.getByRole('slider', { name: 'Time scale', exact: true })
	await axis.evaluate((node) => (node.scrollTop = 640))
	const before = await scroll(64)
	const beforeZoom = requests.length
	await scale.press('End')
	await expect(page).toHaveURL(/[?&]zoom=250(?:&|$)/)
	if (legacy) {
		await page.keyboard.press('Escape')
		await expect(scale).not.toBeVisible()
	}
	await expect
		.poll(async () => Math.abs((await scroll(160)).anchorHour - before.anchorHour))
		.toBeLessThan(0.12)
	await expect.poll(async () => (await totals(track)).represented).toBe(500)
	const zoomed = await totals(track)
	const after = await scroll(160)
	assert.equal(requests.length, beforeZoom)
	assert.equal((await totals(dayTrack)).represented, 80)
	await shot(page, '1440-dense-week')

	step('crowded Monday opens all 80 titles in chronological order without another read')
	const collapsed = dayTrack.locator(overflow)
	await expect(collapsed.first()).toBeVisible()
	if (legacy) await collapsed.first().click()
	else {
		const shown = collapsed.first().locator('.group-label')
		await expect(shown).toBeInViewport()
		const box = await axis.boundingBox()
		const column = await dayTrack.boundingBox()
		assert.ok(box && column)
		const target = { x: column.x + column.width / 2, y: box.y + box.height / 2 }
		assert.equal(
			await page.evaluate(({ x, y }) => !!document.elementFromPoint(x, y)?.closest('.overflow'), target),
			true,
			'The displayed portion of the occupied interval can open its group',
		)
		await page.mouse.click(target.x, target.y)
	}
	const selected = legacy
		? page.locator(`#calendar-selected-day [data-agenda-date="${day}"]`)
		: page.locator('dialog[open]').locator(`[data-agenda-date="${day}"]`)
	if (!legacy) {
		await page.getByRole('button', { name: 'Show full day', exact: true }).click()
		await expect(selected.locator('.event')).toHaveCount(40)
		await selected.getByRole('button', { name: 'Show more · 40', exact: true }).press('Enter')
	}
	await expect(selected.locator(legacy ? '.calendar-event-title' : '.event strong')).toHaveText(
		fixtures.slice(0, 80).map((_, index) => title(index)),
	)
	assert.equal(requests.length, beforeZoom)
	await shot(page, '1440-dense-crowded-day')
	if (!legacy) await page.keyboard.press('Escape')

	step('month preserves 42 dates and the agenda can show all 500 original records')
	const view = async (label) => {
		if (legacy)
			await page
				.getByRole('combobox', { name: 'Calendar view', exact: true })
				.selectOption(label.toLowerCase())
		else await page.getByRole('button', { name: label, exact: true }).click()
	}
	await view('Month')
	await expect(page.locator(legacy ? '.calendar-month-cell' : '[data-day]')).toHaveCount(42)
	await view('Agenda')
	const agenda = page.locator(legacy ? '.calendar-agenda' : '.agenda-list')
	const titles = agenda.locator(legacy ? '.calendar-event-title' : '.event strong')
	await expect(titles).toHaveCount(legacy ? 500 : 260)
	const firstPaint = await titles.count()
	const more = agenda.getByRole('button', { name: 'Show more · 40', exact: true })
	if (!legacy) {
		await expect(more).toHaveCount(6)
		const beforeExpand = requests.length
		for (let remaining = 6; remaining > 0; remaining--) {
			await more.first().press('Enter')
			await expect(more).toHaveCount(remaining - 1)
		}
		assert.equal(requests.length, beforeExpand)
	}
	await expect(titles).toHaveText(fixtures.map((_, index) => title(index)))
	assert.deepEqual(owner.writes, [])
	assert.deepEqual(owner.errors, [])
	assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true)
	await shot(page, '1440-dense-agenda')
	const longTasks = await page.evaluate(() => window.calendarDenseWork)
	await context.close()
	return {
		fixtures: fixtures.length,
		rangeRequests: requests.length,
		localZoomAndExpansionRequests: 0,
		initial,
		zoomed,
		readingAnchorHours: [before.anchorHour, after.anchorHour],
		agendaInitially: firstPaint,
		agendaExpanded: 500,
		firstDay: 80,
		writes: 0,
		longTasks,
	}
}
