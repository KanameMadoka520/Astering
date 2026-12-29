import assert from 'node:assert/strict'
import { writeFile } from 'node:fs/promises'
import { expect as baseExpect } from '@playwright/test'
import { api, base, browser, chats, english, login, sameOrigin, users } from './arona-flow-lab.mjs'

const expect = baseExpect.configure({ timeout: 8000 })
const width = Number(process.env.ARONA_WORKSPACE_WIDTH)
const mode = process.env.ARONA_PRIVATE_MODE
const retryViews = process.env.ARONA_RETRY_VIEWS === '1'
const blocked = new Set(['Login', 'ReviewProposal'])
const attempts = new Map()
const signIns = []
assert.ok([390, 1440].includes(width) && mode?.endsWith('/peer/mode'))
const context = await browser.newContext({
	baseURL: base,
	locale: 'en',
	timezoneId: 'UTC',
	viewport: { width, height: 900 },
	hasTouch: width < 500,
	isMobile: width < 500,
	serviceWorkers: 'block',
})
const page = await context.newPage()
const issues = []
page.setDefaultTimeout(8000)
page.on('pageerror', (error) => issues.push(error.name))
await sameOrigin(context, issues)
await english(page, users[0].uid)

const button = (where, name) => where.getByRole('button', { name, exact: true })
const dock = page.getByRole('dialog', { name: 'Arona panel', exact: true })
const review = page.getByRole('dialog', { name: 'Review changes', exact: true })
const launcher = button(page, 'Open Arona panel')
const title = 'Renamed from the background'
const date = '2026-12-29'
const schedule = '/tasks/calendar'

try {
	const headers = await login(context, users[0])
	async function call(path, data) {
		const response = await context.request.fetch(api + path, { headers, method: data ? 'POST' : 'GET', data })
		try {
			assert.ok([200, 201].includes(response.status()), `${response.status()} for test fixture request`)
			return await response.json()
		} finally {
			await response.dispose()
		}
	}
	const elsewhere = await call('/projects', { title: 'Private project outside the calendar filter' })
	const visible = await call('/projects', { title: 'Observed calendar project' })
	const task = (project, name, hour) =>
		call(`/projects/${project.id}/tasks`, {
			title: name,
			start_date: `${date}T${hour}:00:00Z`,
			end_date: `${date}T${hour}:30:00Z`,
		})
	const outsideTask = await task(elsewhere, 'Schedule in the other project', '09')
	const insideTask = await task(visible, 'Schedule in the visible project', '10')
	const chat = await call('/ai/conversations', { title: 'Observe filtered calendar updates' })
	const prefs = '/ai/preferences'
	await call(prefs, {
		revision: (await call(prefs)).revision,
		default_profile: 'custom-workspace-review',
		profiles: [
			{
				id: 'custom-workspace-review',
				name: 'Workspace repair with approval',
				options: {
					connection_id: 'arona-fixture',
					mode: 'write',
					approval: 'review',
					search_mode: 'off',
					tool_modules: { notes: 'off', compass: 'off', project_tasks: 'write' },
					write_project_ids: [elsewhere.id, visible.id],
					max_rounds: 9,
					max_operations: 8,
					timeout_seconds: 45,
				},
			},
		],
	})
	const form = page.locator('input[autocomplete=username]')
	const calendar = page.locator('.calendar-screen')
	const displayed = calendar.locator(`[data-task-id="${insideTask.id}"]`)
	const offscreen = calendar.locator(`[data-task-id="${outsideTask.id}"]`)
	const target = `/calendar?view=agenda&date=${date}&selected=${date}&project=${visible.id}`
	if (retryViews) {
		await context.clearCookies()
		page.on('request', (req) => {
			if (new URL(req.url()).pathname === api + '/login' && req.method() === 'POST') signIns.push('login')
		})
		await page.route(/\/assets\/(Login|ReviewProposal)-[\w-]{8}\.js(?:[?#].*)?$/, (route) => {
			const url = new URL(route.request().url())
			assert.equal(url.origin, new URL(base).origin)
			const view = url.pathname.split('/').pop().split('-')[0]
			attempts.set(view, (attempts.get(view) || 0) + 1)
			if (blocked.has(view))
				return route.fulfill({ status: 503, contentType: 'text/plain', body: 'Temporary outage' })
			return route.fallback()
		})
	}
	await page.goto(target, { waitUntil: 'domcontentloaded' })
	if (retryViews) {
		const retry = button(page, 'Retry loading')
		await expect(retry).toBeVisible()
		await expect(form).toHaveCount(0)
		assert.deepEqual(signIns, [])
		blocked.delete('Login')
		await retry.press('Enter')
		await expect(form).toBeVisible()
	}
	await form.or(displayed).waitFor()
	if (await form.isVisible()) {
		await form.fill(users[0].username)
		await page.locator('#password').fill(users[0].password)
		await page.locator('button[type=submit]').click()
	}
	await expect(displayed).toContainText(insideTask.title)
	await expect(offscreen).toHaveCount(0)
	const navigationStart = await page.evaluate(() => performance.timeOrigin)
	const firstNode = await displayed.elementHandle()
	assert.ok(firstNode)
	const reads = []
	let navigations = 0
	let observing = false
	page.on('request', (request) => {
		const url = new URL(request.url())
		if (request.isNavigationRequest() && request.frame() === page.mainFrame()) navigations++
		if (observing && request.method() === 'GET' && url.pathname === api + schedule) {
			reads.push({
				scoped: url.searchParams.get('project_id') === String(visible.id),
				page: url.searchParams.get('page'),
			})
		}
	})
	const open = () => launcher.click()
	const minimize = () => button(dock, 'Minimize').click()
	await open()
	await button(dock, 'Conversation history').click()
	await dock.locator(`.ar-entry a[href*="${chat.id}"]`).click()
	const turn = async () => (await call('/ai/conversations/' + chat.id)).turns?.at(-1)
	let replies = 0

	async function rename(project, row, affectsWindow) {
		await writeFile(mode, 'hold-board-background')
		await dock
			.locator('.ar-composer textarea')
			.fill(`Rename fixture project ${project.id} task ${row.id} with the panel closed.`)
		await button(dock, 'Send').click()
		await expect
			.poll(async () => (await turn())?.result?.actions?.some((action) => action.tool === 'find_tools'))
			.toBe(true)
		await writeFile(mode, 'apply-board-background')
		await button(dock, 'Review changes').click()
		await expect(review).toBeVisible()
		const pending = (await turn()).result.pending
		assert.equal(pending.tool, 'update_task')
		assert.equal((await call(`/tasks/${row.id}`)).title, row.title)
		if (retryViews && !affectsWindow) {
			const retry = button(review, 'Retry loading')
			await expect(retry).toBeVisible()
			await expect(review.locator('.ar-review-actions button')).toHaveCount(0)
			assert.equal((await turn()).status, 'awaiting_approval')
			assert.equal((await call(`/tasks/${row.id}`)).title, row.title)
			blocked.delete('ReviewProposal')
			await retry.press('Enter')
			await expect(button(review, 'Approve')).toBeEnabled()
			assert.equal((await turn()).result.pending.id, pending.id)
			assert.equal((await call(`/tasks/${row.id}`)).title, row.title)
		}
		const start = reads.length
		observing = true
		await button(review, 'Approve').click()
		await expect(review).toBeHidden()
		await minimize()
		await expect(dock).toBeHidden()
		await expect
			.poll(async () => (await turn())?.result?.operations?.find((op) => op.id === pending.id)?.verified)
			.toBe(true)
		assert.equal((await turn()).status, 'running')
		assert.equal((await call(`/tasks/${row.id}`)).title, title)
		await expect(displayed).toContainText(affectsWindow ? title : insideTask.title)
		await expect(offscreen).toHaveCount(0)
		assert.equal(await firstNode.evaluate((node) => node.isConnected), true)
		await writeFile(mode, 'finish-board-background')
		await expect.poll(async () => (await turn())?.status).toBe('completed')
		await open()
		await expect(dock.getByText('The board task was renamed.', { exact: true })).toHaveCount(++replies)
		await expect(page.getByRole('status', { name: 'Loading calendar', exact: true })).toHaveCount(0)
		observing = false
		return reads.slice(start)
	}

	const unrelated = await rename(elsewhere, outsideTask, false)
	const relevant = await rename(visible, insideTask, true)
	console.log('Scoped calendar reads after approved tool writes', JSON.stringify({ unrelated, relevant }))
	assert.equal(await page.evaluate(() => performance.timeOrigin), navigationStart)
	assert.equal(navigations, 0)
	assert.deepEqual(issues, [])
	if (retryViews) {
		assert.equal(blocked.size, 0)
		assert.deepEqual(signIns, ['login'])
		assert.equal(attempts.size, 2)
		for (const count of attempts.values()) assert.ok(count >= 2 && count <= 4)
		console.log('Module failure and retry', Object.fromEntries(attempts), 'one manual sign in')
	}
	assert.deepEqual(relevant, [{ scoped: true, page: '1' }])
	assert.deepEqual(unrelated, [], 'a write in another private project must not refresh this calendar')
	console.log(
		'PASS floating Arona updates the open calendar once for a matching project, with no document reload',
	)
} finally {
	await writeFile(mode, 'finish-board-background')
	await context.close()
	await browser.close()
}
