import assert from 'node:assert/strict'
import { join } from 'node:path'
import { chromium, expect, firefox, webkit } from '@playwright/test'

const {
	LAB_ORIGIN: base,
	LAB_DATABASE: database,
	APP_EVIDENCE: folder,
	APP_VERSION: version,
	SYNTHETIC_LAB_LOGIN: password,
	ENGINE: engine,
} = process.env
assert.match(base, /^http:\/\/127\.0\.0\.1:[1-9]\d+$/)
assert.match(database, /^rehearsal_[0-9a-f]{12}_b$/)
assert(password && !process.env.DATABASE_URL)
const legacy = version === 'legacy'
const browser = await { chromium, firefox, webkit }[engine].launch({
	executablePath: process.env.BROWSER_PATH,
})
const api = base + '/api/v2'
const day = '2026-03-08'

async function actor(username) {
	const context = await browser.newContext({
		viewport: { width: 1440, height: 900 },
		locale: 'en-US',
		timezoneId: 'UTC',
		reducedMotion: 'reduce',
		serviceWorkers: 'block',
	})
	await context.route('**/*', (route) =>
		new URL(route.request().url()).origin === base ? route.continue() : route.abort(),
	)
	const login = await context.request.post(api + '/login', { data: { username, password } })
	assert.equal(login.status(), 200)
	const { token } = await login.json()
	const headers = { Authorization: 'Bearer ' + token }
	async function request(path, method = 'GET', data, wanted = 200) {
		const response = await context.request.fetch(api + path, { method, data, headers })
		assert.equal(response.status(), wanted, `${method} ${path}`)
		return response.json()
	}
	if (legacy) {
		await context.addInitScript(
			({ base, token }) => {
				localStorage.setItem('API_URL', base)
				localStorage.setItem('token', token)
			},
			{ base, token },
		)
	}
	const page = await context.newPage()
	page.setDefaultTimeout(7500)
	page.setDefaultNavigationTimeout(12000)
	page.on('crash', () => console.error(`The ${version} ${engine} task detail tab crashed.`))
	const writes = []
	page.on('request', (request) => {
		const { pathname } = new URL(request.url())
		if (/^\/api\/v2\/tasks\/\d+(?:\/|$)/.test(pathname) && !['GET', 'HEAD'].includes(request.method())) {
			writes.push(pathname)
		}
	})
	return { context, page, request, writes }
}

async function open(page, path, ready) {
	await page.goto(base + path)
	const retry = page.getByRole('button', { name: /Reload (this )?page/ })
	await expect(ready.or(retry).first()).toBeVisible()
	if (await retry.isVisible()) await retry.click()
	await expect(ready).toBeVisible()
}

function taskLink(page, title) {
	return page.getByRole('row').filter({ hasText: title }).getByRole('link', { name: title, exact: true })
}

async function selectTask(page, link, task) {
	await link.click()
	await expect(page.getByRole('heading', { name: task.title, exact: true })).toBeVisible()
	if (legacy) await page.evaluate(() => document.activeElement?.blur())
	else await page.locator('[data-detail-close]').focus()
}

async function enable(page) {
	await page.keyboard.press('?')
	const help = page.getByRole('dialog', { name: /^(Task shortcuts|任务快捷键)$/ })
	await expect(help).toBeVisible()
	const choice = help.getByRole('checkbox')
	await expect(choice).not.toBeChecked()
	await choice.check()
	await help.getByRole('button', { name: /^(Back to task|返回任务)$/ }).click()
	await expect(help).toBeHidden()
	await page.locator('[data-detail-close]').focus()
}

let shown
try {
	console.log(`Starting the ${version} ${engine} task detail checks.`)
	const owner = await actor('reader')
	const { page, context, request, writes } = owner
	shown = page
	const { id } = await request('/projects', 'POST', { title: 'Keyboard task views' }, 201)
	const project = '/projects/' + id
	const { views } = await request(project)
	const table = project + '/' + views.find((item) => item.view_kind === 'table').id
	const tableTask = await request(project + '/tasks', 'POST', { title: 'Table shortcut task' }, 201)
	const calendarTask = await request(
		project + '/tasks',
		'POST',
		{
			title: 'Calendar shortcut task',
			due_date: `${day}T11:30:00Z`,
		},
		201,
	)
	const read = (task) => request('/tasks/' + task.id)
	const toggle = async (task) => {
		const was = Boolean((await read(task)).done)
		await page.keyboard.press('t')
		await expect.poll(async () => Boolean((await read(task)).done)).toBe(!was)
	}
	const row = taskLink(page, tableTask.title)
	await open(page, table, row)
	await selectTask(page, row, tableTask)
	if (!legacy) {
		await page.keyboard.press('t')
		assert.equal(Boolean((await read(tableTask)).done), false)
		assert.deepEqual(writes, [])
		await enable(page)
		await page.keyboard.press('Shift+t')
		const other = await context.newPage()
		try {
			await other.bringToFront()
			await other.keyboard.press('t')
		} finally {
			await other.close()
			await page.bringToFront()
		}
		await page.getByRole('button', { name: 'Rename', exact: true }).click()
		const title = page.getByRole('textbox', { name: 'Task title' })
		await title.fill('Draft')
		await title.press('t')
		await expect(title).toHaveValue('Draftt')
		await page.locator('[data-detail-close]').focus()
		await page.keyboard.press('t')
		await expect(
			page.getByText('Wait for the task to load and save any edits.', { exact: true }),
		).toBeVisible()
		assert.equal((await read(tableTask)).title, tableTask.title)
		assert.equal(Boolean((await read(tableTask)).done), false)
		assert.deepEqual(writes, [])
		await title.press('Escape')
		await expect(title).toBeHidden()
		await page.locator('[data-detail-close]').focus()
	}
	await toggle(tableTask)
	if (!legacy) {
		await page.keyboard.press('g')
		await page.keyboard.press('a')
		await page.waitForURL(base + '/labels')
		await expect(page.locator('dialog[open]')).toHaveCount(0)
		console.log('Opt-in, modifiers, window switching, typing, drafts and G then A pass in the table detail.')
		const kanban = project + '/' + views.find((item) => item.view_kind === 'kanban').id
		const card = page.locator(`[data-open="${tableTask.id}"]`)
		await open(page, kanban, card)
		await selectTask(page, card, tableTask)
		await enable(page)
	}
	console.log('T completes a task opened from the table.')

	const calendar =
		'/calendar?' + new URLSearchParams({ view: 'agenda', date: day, project: String(id), done: 'all' })
	const event = page
		.locator(
			legacy
				? `[data-task-id="${calendarTask.id}"][data-event-kind="due"]`
				: `[data-event^="${calendarTask.id}:due:"]`,
		)
		.filter({ visible: true })
		.first()
	await open(page, calendar, legacy ? event : page.locator(`.agenda-list [data-agenda-date="${day}"]`))
	if (!legacy) {
		await page.evaluate(() => document.activeElement?.blur())
		await page.keyboard.press('w')
		await page.waitForURL((url) => url.pathname === '/calendar' && url.searchParams.get('view') === 'week')
		await expect(event).toBeVisible()
	}
	await selectTask(page, event, calendarTask)
	const detailsURL = page.url()
	if (!legacy) {
		const previous = writes.length
		await page.keyboard.press('t')
		assert.equal(Boolean((await read(calendarTask)).done), false)
		assert.equal(writes.length, previous)
		await enable(page)
		await page.reload()
		await expect(page.getByRole('heading', { name: calendarTask.title, exact: true })).toBeVisible()
		await page.locator('[data-detail-close]').focus()
		console.log('Calendar needs its own opt-in after enabling Kanban and remembers it after reload.')
	}
	await toggle(calendarTask)
	assert.equal(page.url(), detailsURL)
	await page.screenshot({ path: join(folder, 'calendar-task-shortcuts.png') })
	if (legacy) await page.evaluate(() => document.activeElement?.blur())
	else await page.locator('[data-detail-close]').focus()
	await page.keyboard.press('u')
	await page.waitForURL((url) => url.pathname === project || url.pathname.startsWith(project + '/'))
	console.log('Calendar task completion leaves the calendar view in place. U reaches the owning project.')

	if (!legacy) {
		const upcomingTask = await request(
			project + '/tasks',
			'POST',
			{ title: 'Upcoming shortcut task', due_date: `${day}T11:31:30Z` },
			201,
		)
		const upcoming =
			'/tasks/by/upcoming?' + new URLSearchParams({ from: `${day}T11:31:00Z`, to: `${day}T11:32:00Z` })
		const upcomingRow = page.locator(`[data-upcoming="${upcomingTask.id}"]`)
		await open(page, upcoming, upcomingRow)
		await selectTask(page, upcomingRow, upcomingTask)
		await toggle(upcomingTask)
		assert.equal(new URL(page.url()).pathname, '/tasks/by/upcoming')
		console.log('Upcoming uses the Calendar opt-in and keeps the Upcoming route while completing a task.')

		await request(project + '/users', 'POST', { username: 'visitor', permission: 0 }, 201)
		const viewer = await actor('visitor')
		shown = viewer.page
		assert.equal((await viewer.request(project)).max_permission, 0)
		const readOnlyRow = taskLink(viewer.page, tableTask.title)
		await open(viewer.page, table, readOnlyRow)
		await selectTask(viewer.page, readOnlyRow, tableTask)
		await enable(viewer.page)
		const previous = Boolean((await read(tableTask)).done)
		await viewer.page.keyboard.press('t')
		assert.equal(Boolean((await read(tableTask)).done), previous)
		assert.deepEqual(viewer.writes, [])
		console.log('A read-only member activates the shortcut help and makes no edit requests.')
	}
} catch (error) {
	await shown?.screenshot({ path: join(folder, 'failure.png'), timeout: 3000 }).catch(() => undefined)
	throw error
} finally {
	await browser.close()
}
