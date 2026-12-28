import assert from 'node:assert/strict'

export async function connection({ actor, go, shot, newProject, make, calendarRoute, expect, legacy, step }) {
	const owner = await actor('calendar-connection-owner', 390, 'en', 'Asia/Shanghai')
	const project = await newProject(owner, 'Connection retry calendar')
	const previous = await make(owner, project.id, {
		title: 'The day currently loaded',
		due_date: '2026-11-03T02:00:00Z',
	})
	const next = await make(owner, project.id, {
		title: 'The next day after reconnecting',
		due_date: '2026-11-04T02:00:00Z',
	})
	await make(owner, project.id, { title: 'Undated task not requested by calendar' })
	const { page, context } = owner
	const calendarQuery = (url) => new URL(url).pathname === '/api/v2/tasks/calendar'
	const entry = (task) =>
		page.locator(legacy ? '.calendar-time-body' : '.calendar-content').getByText(task.title, { exact: true })
	const waits = page.getByText('Waiting for a connection…', { exact: true })
	const status = legacy ? page.locator('.calendar-connection-status') : waits
	const requests = []
	page.on('request', (request) => {
		const url = new URL(request.url())
		if (url.pathname === '/api/v2/tasks' || calendarQuery(url)) requests.push(url.pathname)
	})
	await go(owner, calendarRoute(project.id, '2026-11-03', '10:00'))
	await expect(entry(previous)).toBeVisible()
	requests.length = 0

	step('calendar moves to an uncached date while disconnected')
	await context.setOffline(true)
	try {
		await page.getByRole('button', { name: legacy ? 'Next date range' : 'Next period', exact: true }).tap()
		await expect(page).toHaveURL(/date=2026-11-04/)
		await expect(status).toContainText('Waiting for a connection')
		await expect(page.locator('.calendar-content')).toBeVisible()
		await expect(entry(previous)).toHaveCount(0)
		await expect(entry(next)).toHaveCount(0)
		await expect(page.getByText(/0 scheduled tasks|No tasks scheduled/i)).toHaveCount(0)
		await shot(page, '390-calendar-waiting-for-connection')
		assert.deepEqual(requests, [], 'an uncached date waits for connectivity before making its first request')
	} finally {
		await context.setOffline(false)
	}
	await expect(entry(next)).toBeVisible()
	await expect(status).toHaveCount(0)
	assert.equal(requests.filter((path) => path === '/api/v2/tasks/calendar').length, 1)
	await shot(page, '390-calendar-after-reconnect')

	step('range 503 keeps calendar data distinct from an empty or undated view')
	let failing = true
	let served503 = 0
	await page.route(calendarQuery, async (route) => {
		if (!failing) return route.continue()
		served503++
		await route.fulfill({ status: 503, json: { detail: 'Synthetic calendar range is unavailable' } })
	})
	await page.getByRole('button', { name: legacy ? 'Next date range' : 'Next period', exact: true }).tap()
	await expect(page).toHaveURL(/date=2026-11-05/)
	const retry = page.getByRole('button', { name: 'Retry', exact: true })
	await expect(retry).toBeVisible()
	await expect(page.getByText(/0 scheduled tasks|No tasks scheduled/i)).toHaveCount(0)
	await shot(page, '390-calendar-range-read-error')
	const after = await make(owner, project.id, {
		title: 'Real task after a range read error',
		due_date: '2026-11-05T02:00:00Z',
	})
	failing = false
	await retry.tap()
	await expect(entry(after)).toBeVisible()
	await expect(retry).toHaveCount(0)
	await expect(page.getByText('Undated task not requested by calendar', { exact: true })).toHaveCount(0)
	assert.equal(requests.filter((path) => path === '/api/v2/tasks').length, 0)
	assert.equal(owner.writes.length, 0)
	assert.deepEqual(owner.errors, [])
	await shot(page, '390-calendar-range-retried')
	await owner.context.close()
	return { width: 390, reconnectReads: 1, deferredWhileOffline: true, staged503: served503, browserWrites: 0 }
}
