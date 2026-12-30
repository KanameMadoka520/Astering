import assert from 'node:assert/strict'
import { actor, expect, legacy, report, shot, step, visit, witness } from './history-journey-fixture.mjs'

const journey = '/projects/history'
const prefix = 'History year boundary'
const dated = prefix + ' delivery'
const undated = prefix + ' brainstorming'
const utcDeadline = '2040-01-01T04:30:00Z'
const row = (page) => page.locator(legacy ? '.lane' : '.history article')
const cell = (page, day, mobile) =>
	page.locator(
		legacy
			? `[data-grid="${mobile ? 'month' : 'year'}"] [data-date="${day}"]`
			: `.history .chart [data-day="${day}"]`,
	)

async function motion(page) {
	const issues = await page.locator(legacy ? '.project-history' : '.history').evaluate((root) =>
		[...root.querySelectorAll('*')].flatMap((element) => {
			const style = getComputedStyle(element)
			const durations = style.transitionDuration
				.split(',')
				.map((raw) => parseFloat(raw) * (raw.trim().endsWith('ms') ? 1 : 1000))
			const unstable = style.transitionProperty
				.split(',')
				.map((property) => property.trim())
				.filter(
					(property, i) =>
						durations[i % durations.length] > 1 &&
						(durations[i % durations.length] > 250 ||
							/^(all|width|height|inline-size|block-size|top|left|margin|padding)$/.test(property)),
				)
			return style.animationIterationCount.split(',').some((count) => count.trim() === 'infinite')
				? [...unstable, 'infinite-animation']
				: unstable
		}),
	)
	if (legacy && issues.length) report(`motion witness found ${issues.length} CSS violations`)
	else assert.deepEqual(issues, [])
}

function timelinePath(year, zone) {
	return '/projects/timeline?' + new URLSearchParams({ year, q: prefix, timezone: zone })
}

async function datedView(account, { year, day, zone, mobile = false, missing }) {
	const { page, json } = account
	const current = await json(timelinePath(year, zone))
	assert.equal(current.total, 1)
	assert.equal(current.undated_tasks, missing)
	assert.equal(current.items[0].title, dated)
	assert.equal(current.items[0].scheduled_days, 0)
	assert.deepEqual(current.items[0].scheduled_spans ?? [], [])
	assert.deepEqual(current.items[0].deadline_days, [{ date: day, count: 1, open: 1, done: 0 }])
	const other = await json(timelinePath(year + (mobile ? -1 : 1), zone))
	assert.equal(other.total, 0)
	const params = new URLSearchParams({ year, q: prefix, ...(mobile && { month: 1 }) })
	await visit(page, `${journey}?${params}`, row(page).first())
	await expect(row(page)).toHaveCount(1)
	await expect(row(page).first()).toContainText(dated)
	await expect(
		row(page)
			.first()
			.locator(legacy ? '.lane-span' : '.bar'),
	).toHaveCount(0)
	await expect(
		row(page)
			.first()
			.locator(legacy ? '.lane-deadline' : 'i.mark'),
	).toHaveCount(1)
	const dayCell = cell(page, day, mobile)
	await expect(dayCell).toHaveAttribute('aria-label', /1 deadline|1 due/)
	if (mobile) await dayCell.tap()
	else await dayCell.click()
	await expect(page).toHaveURL(new RegExp(`day=${day}`))
	await expect(row(page)).toHaveCount(1)
	await expect(dayCell).toHaveAttribute(legacy ? 'aria-selected' : 'aria-pressed', 'true')
	await motion(page)
	await page.emulateMedia({ reducedMotion: 'no-preference' })
	await motion(page)
	await page.emulateMedia({ reducedMotion: 'reduce' })
	await shot(page, `window-${day}-${mobile ? 320 : 1366}`, legacy ? '.project-history' : '.history')
}

async function terrainView(account, day, id, mobile) {
	const { page } = account
	const paths = await page.evaluate(() => performance.getEntriesByType('resource').map((entry) => entry.name))
	assert.ok(
		paths.every((path) => !/\/assets\/Relief[-.]/.test(path)),
		'the default map fetches no relief',
	)
	let reads = 0
	const watch = (request) => {
		if (new URL(request.url()).pathname === '/api/v2/projects/timeline') reads++
	}
	page.on('request', watch)
	const terrain = page.getByRole('button', { name: 'Terrain', exact: true })
	const calendar = page.getByRole('button', { name: 'Calendar', exact: true })
	const slider = page.getByRole('slider', { name: 'Choose a date on the terrain' })
	const projects = page.getByLabel('Projects on this page')
	const due = page.getByRole('button', { name: 'Due', exact: true })
	await terrain.click()
	await expect(slider).toHaveAttribute('aria-valuetext', new RegExp(day + '.*1 due'))
	await page.getByLabel('Terrain month').selectOption(String(Number(day.slice(5, 7))))
	await slider.press(day.endsWith('31') ? 'End' : 'Home')
	await expect(slider).toHaveAttribute('aria-valuetext', new RegExp(day + '.*1 due'))
	await due.click()
	await projects.selectOption(String(id))
	await expect(page.locator('.relief-panel .project-due')).toHaveCount(1)
	await expect(page.locator('.relief-panel .marked-due')).toBeVisible()
	await expect(page.locator('.relief-panel .project-planned')).toHaveCount(0)
	await calendar.click()
	await expect(cell(page, day, mobile)).toHaveAttribute('aria-pressed', 'true')
	await terrain.click()
	await expect(due).toHaveAttribute('aria-pressed', 'true')
	await expect(projects).toHaveValue(String(id))
	assert.equal(reads, 0, 'map presentation, layer, month and project locator reuse the current date response')
	page.off('request', watch)
	await shot(page, `terrain-${day}-${mobile ? 320 : 1366}`, '.history')

	if (mobile) return
	await page.getByRole('button', { name: 'Find record', exact: true }).click()
	const record = page.locator(`[data-history-row="schedule-${id}"]`)
	const link = record.getByRole('link', { name: dated })
	await expect(link).toBeFocused()
	const position = () =>
		record.evaluate((element) => {
			const host = element.closest('.history')
			return {
				top: element.getBoundingClientRect().top,
				panel: host.getBoundingClientRect().top,
				offset: host.scrollTop,
				maximum: host.scrollHeight - host.clientHeight,
				terrain: host.querySelector('.relief-panel')?.getBoundingClientRect().height,
			}
		})
	const before = await position()
	report('record position before navigation ' + JSON.stringify(before))
	await link.press('Enter')
	await expect(page).toHaveURL(new RegExp(`/projects/${id}(?:/|$)`))
	await page.goBack()
	await expect(link).toBeFocused()
	await expect
		.poll(async () => Math.abs((await position()).top - before.top))
		.toBeLessThan(5)
		.finally(async () => {
			report('record position after return ' + JSON.stringify(await position()))
		})
	await expect(page).toHaveURL(new RegExp(`day=${day}`))
	await expect(due).toHaveAttribute('aria-pressed', 'true')
	await expect(projects).toHaveValue(String(id))
}

async function projectNavigation(owner, reader) {
	const title = 'History project view navigation'
	const task = 'Read the inspection record'
	const project = await owner.json('/projects', { title })
	const root = `/projects/${project.id}`
	const { views } = await owner.json(root)
	const available = Object.fromEntries(views.map((view) => [view.view_kind, view.id]))
	await owner.json(root + '/tasks', { title: task, due_date: utcDeadline })
	await owner.json(root + '/users', { username: 'reader', permission: 0 })
	await owner.json(root + '/completion', { completed: true })
	for (const [user, timezone, defaultView] of [
		[owner, 'UTC', 'table'],
		[reader, 'Asia/Shanghai', null],
	]) {
		const saved = await user.request(
			'/user/settings/general',
			{ timezone, frontend_settings: { default_view: defaultView } },
			'PATCH',
		)
		assert.ok(saved.ok() || saved.status() === 304)
		assert.equal((await user.json('/user')).settings.frontend_settings?.default_view ?? null, defaultView)
	}
	const historyPath = (year, tab) => `${journey}?` + new URLSearchParams({ year, tab, project: project.id })
	const projectRecord = (page) =>
		page.locator(legacy ? '.project-history' : '.history').getByRole('link', { name: title, exact: true })
	const target = (view) => new RegExp(`${root}/${view}$`)
	const { page } = owner

	step('schedule-opens-account-default-view')
	const schedule = historyPath(2040, 'timeline')
	const record = projectRecord(page)
	await visit(page, schedule, record)
	await record.press('Enter')
	await expect(page).toHaveURL(target(available.table))
	await expect(page.getByRole('table').getByText(task, { exact: true })).toBeVisible()
	if (legacy) await page.locator(`.switch-view-nav a[href="${root}/${available.list}"]`).click()
	else
		await page
			.getByRole('combobox', { name: 'Project view', exact: true })
			.selectOption(String(available.list))
	await expect(page).toHaveURL(target(available.list))
	await expect(page.getByText(task, { exact: true }).first()).toBeVisible()

	step('milestone-opens-last-selected-view-and-returns-to-record')
	const milestones = historyPath(new Date().getUTCFullYear(), 'lifecycle')
	await visit(page, milestones, record)
	const milestoneUrl = page.url()
	await record.click()
	await expect(page).toHaveURL(target(available.list))
	await expect(page.getByText(task, { exact: true }).first()).toBeVisible()
	await page.goBack()
	await expect(page).toHaveURL(milestoneUrl)
	await expect(record).toBeVisible()
	if (!legacy) await expect(record).toBeFocused()

	step('shared-project-link-without-view-preferences')
	const readerRecord = projectRecord(reader.page)
	await visit(reader.page, schedule, readerRecord)
	await readerRecord.tap()
	await expect(reader.page).toHaveURL(target(legacy ? views[0].id : available.kanban))
	await expect(reader.page.getByText(task, { exact: true }).first()).toBeVisible()
	report('History project links open the account default, last selected view and ordinary fallback.')
}

await witness(async () => {
	step('create-boundary-and-undated-projects')
	const owner = await actor('mapper', { zone: 'America/New_York' })
	const reader = await actor('reader', { width: 320, zone: 'Asia/Shanghai' })
	const delivery = await owner.json('/projects', { title: dated })
	const brainstorming = await owner.json('/projects', { title: undated })
	await owner.json(`/projects/${delivery.id}/tasks`, {
		title: 'Send at the year boundary',
		due_date: utcDeadline,
	})
	await owner.json(`/projects/${brainstorming.id}/tasks`, { title: 'Open-ended conversation' })
	await owner.json(`/projects/${delivery.id}/users`, { username: 'reader', permission: 0 })

	step('owner-real-day-in-new-york')
	await datedView(owner, { year: 2039, day: '2039-12-31', zone: 'America/New_York', missing: 1 })
	const missing = owner.page.locator(legacy ? '.timeline-missing' : '.history .quality')
	await expect(missing).toContainText(legacy ? '1 task has no dates' : '1 undated task excluded')
	if (!legacy) await terrainView(owner, '2039-12-31', delivery.id, false)

	step('reader-real-day-in-shanghai')
	await datedView(reader, { year: 2040, day: '2040-01-01', zone: 'Asia/Shanghai', mobile: true, missing: 0 })
	assert.ok([403, 404].includes((await reader.request(`/projects/${brainstorming.id}`)).status()))
	if (!legacy) await terrainView(reader, '2040-01-01', delivery.id, true)

	step('empty-milestones-preserve-distinct-scope')
	for (const [user, zone, total] of [
		[owner, 'America/New_York', 2],
		[reader, 'Asia/Shanghai', 1],
	]) {
		const year = 2040
		const api = await user.json(journey + '?' + new URLSearchParams({ year, q: prefix, timezone: zone }))
		assert.equal(api.total, 0)
		assert.deepEqual(api.scope, { projects: total, completed: 0, archived: 0 })
		const displayed = legacy
			? (await user.json(journey + '?' + new URLSearchParams({ year, timezone: zone }))).scope
			: api.scope
		const tab = legacy
			? user.page.getByRole('tab', { name: 'Status changes', exact: true })
			: user.page.getByRole('link', { name: 'Milestones', exact: true })
		await visit(
			user.page,
			`${journey}?` + new URLSearchParams({ tab: 'lifecycle', year, ...(legacy ? {} : { q: prefix }) }),
			tab,
		)
		const scope = user.page.locator(legacy ? '.history-scope' : '.history .quality')
		await expect(scope).toContainText(new RegExp(`Projects\\s*${displayed.projects}`))
		if (legacy)
			await expect(
				scope
					.locator('div')
					.filter({ has: user.page.getByText('Projects', { exact: true }) })
					.locator('dd'),
			).toHaveText(String(displayed.projects))
		await expect(scope).toContainText(new RegExp(`Archived\\s*${displayed.archived}`))
		await expect(
			user.page.getByText(legacy ? /No project-level status changes in 2040/ : 'No records in this range.'),
		).toBeVisible()
		await shot(user.page, `empty-milestones-${total}`, legacy ? '.project-history' : '.history')
	}
	report(
		'The same deadline falls on Dec 31 for the owner and Jan 1 for the reader, without a fabricated span. Empty milestones retain each account’s accessible project count.',
	)
	await projectNavigation(owner, reader)
	await owner.context.close()
	await reader.context.close()
})
