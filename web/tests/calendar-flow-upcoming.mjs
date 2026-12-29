import assert from 'node:assert/strict'

export async function upcomingPage({
	actor,
	go,
	shot,
	newProject,
	make,
	grant,
	taskRoute,
	expect,
	legacy,
	step,
	lostReceipt = false,
}) {
	const owner = await actor('calendar-upcoming-owner', 390, 'en', 'Asia/Shanghai')
	const member = await actor('calendar-upcoming-member', 390, 'en', 'Asia/Shanghai')
	const shared = await newProject(owner, 'Shared observatory queue')
	const personal = await newProject(member, 'Personal observatory queue')
	await grant(owner, shared.id, 'calendar-upcoming-member', 0)
	const early = await make(owner, shared.id, {
		title: 'First reference deadline',
		due_date: '2032-04-04T00:00:00Z',
	})
	const fixtures = Array.from({ length: 49 }, (_, i) => ({
		title: `Reference sequence ${String(i + 1).padStart(2, '0')}`,
		due_date: new Date(Date.parse('2032-04-04T03:00:00Z') + i * 36e5).toISOString(),
	}))
	await owner.request(`/projects/${shared.id}/tasks/bulk`, { tasks: fixtures }, 'POST', [201])
	const last = await make(member, personal.id, {
		title: 'Last deadline needs action',
		due_date: '2032-04-08T03:00:00Z',
	})
	const undated = await make(member, personal.id, { title: 'Undated stays outside the range' })
	const { page } = member
	const first = page.getByText(early.title, { exact: true })
	const final = page.getByText(last.title, { exact: true })
	const list = legacy ? 'section.task-group ul > li' : 'section.group ul > li'
	const row = (task) => page.locator(list).filter({ hasText: task.title })
	const next = page.getByRole('button', { name: legacy ? 'Next' : 'Next page', exact: true })
	const from = '2032-04-03T00:00:00Z'
	const to = '2032-04-10T00:00:00Z'

	step('50 sorted rows, read-only action and range at 390 pixels')
	await go(member, '/tasks/by/upcoming?' + new URLSearchParams({ from, to }))
	await expect(first).toBeVisible()
	await expect(page.locator(list)).toHaveCount(50)
	await expect(page.locator(list).first()).toContainText(early.title)
	await expect(page.locator(list).last()).toContainText(fixtures.at(-1).title)
	await expect(final).toHaveCount(0)
	await expect(page.getByText(undated.title, { exact: true })).toHaveCount(0)
	if (legacy) await expect(row(early).getByRole('checkbox')).toBeDisabled()
	else await expect(row(early).getByRole('button', { name: /^Mark done/ })).toHaveCount(0)
	const forbidden = await member.request(taskRoute(early.id), { done: true }, 'PATCH', [403, 404])
	assert.equal((await owner.api(taskRoute(early.id))).done, false)

	step('complete last page task and return to the real preceding page')
	await next.click()
	await expect(final).toBeVisible()
	await expect(page.locator(list)).toHaveCount(1)
	const complete = legacy
		? row(last).getByRole('checkbox')
		: row(last).getByRole('button', { name: /^Mark done/ })
	await expect(complete).toBeEnabled()
	await shot(page, '390-upcoming-last-page-before')
	const endpoint = '/api/v2/tasks/' + last.id
	const touchTarget = legacy ? row(last).locator('.base-checkbox__label') : complete
	let saved = 0
	let rangeReads = 0
	let rejectNextRead = lostReceipt
	if (lostReceipt) {
		step('a committed completion loses its PATCH receipt and the first verification read returns 503')
		await page.route('**/api/v2/tasks?**', async (route) => {
			if (saved && route.request().method() === 'GET') {
				rangeReads++
				if (rejectNextRead) {
					rejectNextRead = false
					await route.fulfill({ status: 503, json: { detail: 'Lab verification read unavailable' } })
					return
				}
			}
			await route.continue()
		})
		await page.route('**' + endpoint, async (route) => {
			if (route.request().method() !== 'PATCH') return route.continue()
			const upstream = await route.fetch({ maxRedirects: 0, maxRetries: 0 })
			saved = upstream.status()
			await route.fulfill({
				status: 408,
				contentType: 'text/html',
				body: '<p>Lab gateway lost the receipt</p>',
			})
		})
	}
	const [ack] = await Promise.all([
		page.waitForResponse(
			(response) => response.request().method() === 'PATCH' && new URL(response.url()).pathname === endpoint,
		),
		touchTarget.tap(),
	])
	assert.equal(ack.status(), lostReceipt ? 408 : 200)
	assert.equal((await member.api(taskRoute(last.id))).done, true)
	if (lostReceipt) {
		assert.equal(saved, 200)
		const retry = page.getByRole('button', { name: 'Retry', exact: true })
		if (legacy) {
			await expect(final).toBeVisible()
			await expect(complete).toBeEnabled()
			assert.equal(rangeReads, 0)
			await shot(page, '390-upcoming-receipt-stale-after-408')
			await page.reload({ waitUntil: 'domcontentloaded' })
		} else {
			await expect(retry).toBeVisible()
			await expect(complete).toHaveCount(0)
			assert.deepEqual(member.writes, [['PATCH', endpoint]])
			assert.equal(rangeReads, 1)
			await shot(page, '390-upcoming-receipt-verification-failed')
			step('retry the list only, remove the completed entry and return to page one')
			await retry.tap()
		}
	}
	await expect(first).toBeVisible()
	await expect(page.locator(list)).toHaveCount(50)
	await expect(final).toHaveCount(0)
	await expect(next).toHaveCount(0)
	assert.deepEqual(member.writes, [['PATCH', endpoint]])
	assert.deepEqual([...owner.errors, ...member.errors], [])
	assert.equal(new URL(page.url()).searchParams.get('from'), from)
	assert.equal(new URL(page.url()).searchParams.get('to'), to)
	assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true)
	if (lostReceipt) {
		assert.equal(rejectNextRead, false)
		assert.ok(rangeReads <= 3, 'one failed list read, retry and page-one recovery')
	}
	await shot(page, '390-upcoming-last-page-after')
	await member.context.close()
	await owner.context.close()
	return {
		width: 390,
		firstPage: 50,
		completed: 1,
		writes: 1,
		readonlyStatus: forbidden.status(),
		...(lostReceipt && { saved, clientStatus: ack.status(), verificationFailures: 1, rangeReads }),
	}
}
