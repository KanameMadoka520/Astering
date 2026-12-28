import assert from 'node:assert/strict'
import {
	actor,
	button,
	expect,
	legacy,
	report,
	response,
	shot,
	step,
	visit,
	witness,
} from './history-journey-fixture.mjs'

const title = 'History connection fixture'
const journey = '/projects/history'
const year = new Date().getUTCFullYear()

await witness(async () => {
	step('create-synthetic-project')
	const writer = await actor('mapper')
	const project = await writer.json('/projects', { title })
	const root = `/projects/${project.id}`
	await writer.json(root + '/tasks', {
		title: 'Recorded time interval',
		start_date: `${year}-06-01T09:00:00Z`,
		end_date: `${year}-06-02T10:00:00Z`,
	})
	await writer.json(root + '/completion', { completed: true })
	const scope = await writer.json(`${journey}?project=${project.id}&year=${year}&timezone=UTC`)
	assert.equal(scope.total, 1)
	await writer.context.close()

	for (const width of [390, 1366]) {
		const { page, context } = await actor('mapper', { width })
		for (const tab of ['timeline', 'lifecycle']) {
			const label = `${tab}-${width}`
			step(`online-${label}`)
			const params = new URLSearchParams({ tab, year, project: project.id })
			const records = page.locator(
				legacy
					? tab === 'timeline'
						? '.lane'
						: '.history-records li'
					: tab === 'timeline'
						? '.history article'
						: '.history ol > li',
			)
			await visit(page, `${journey}?${params}`, records.first())
			await expect(records).toHaveCount(1)
			await expect(records.first()).toContainText(title)
			await page.evaluate(() => (window.historyJourneyDocument = true))

			step(`offline-${label}`)
			try {
				await context.setOffline(true)
				await expect.poll(() => page.evaluate(() => navigator.onLine)).toBe(false)
				await button(page, 'Next year').click()
				await expect(page).toHaveURL(new RegExp(`year=${year + 1}`))
				await expect(records).toHaveCount(1)
				await expect(records.first()).toContainText(title)
				await shot(page, `offline-${label}`, legacy ? '.project-history' : '.history')
				const status = page.locator(legacy ? '.history-connection-status' : '.history .notice')
				await expect(status).toContainText('Waiting for a connection')
				await expect(status).toContainText(String(year))
				if (!legacy) await expect(records.first().locator('xpath=ancestor::div[@inert]')).toHaveCount(1)

				step(`reconnect-${label}`)
				const resumed = response(page, tab === 'timeline' ? '/projects/timeline' : journey, 'GET', {
					year: year + 1,
				})
				await context.setOffline(false)
				assert.equal((await resumed).status(), 200)
				await expect(status).toHaveCount(0)
				await expect(records).toHaveCount(0)
				await expect(page.getByRole('combobox', { name: 'Year', exact: true })).toHaveValue(String(year + 1))
				assert.equal(await page.evaluate(() => window.historyJourneyDocument), true)
				report(
					`${label} keeps year ${year} labelled offline and loads ${year + 1} after reconnect without reloading`,
				)
			} finally {
				await context.setOffline(false)
			}
		}
		await context.close()
	}
})
