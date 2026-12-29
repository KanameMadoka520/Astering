import assert from 'node:assert/strict'
import { writeFile } from 'node:fs/promises'
import { expect as baseExpect } from '@playwright/test'
import { api, base, browser, english, login, sameOrigin, users } from './arona-flow-lab.mjs'

const expect = baseExpect.configure({ timeout: 8000 })
const width = Number(process.env.ARONA_WORKSPACE_WIDTH)
const mode = process.env.ARONA_PRIVATE_MODE
assert.ok(width === 1440 && mode?.endsWith('/peer/mode'))
const context = await browser.newContext({
	baseURL: base,
	locale: 'en',
	viewport: { width, height: 900 },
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
const open = () => launcher.click()
const minimize = () => button(dock, 'Minimize').click()
const firstTitle = 'First approved directory title'
const secondTitle = 'Second approved directory title'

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
	const project = await call('/projects', { title: 'Untouched workshop directory title' })
	const noteBody = 'Keep this independent note in place.'
	const noteDraft = noteBody + '\n\nTyped locally while the project operation is pending.'
	const note = await call('/notes', {
		title: 'Unrelated field log',
		content: noteBody,
	})
	const chat = await call('/ai/conversations', { title: 'Observe project directory updates' })
	const prefs = '/ai/preferences'
	await call(prefs, {
		revision: (await call(prefs)).revision,
		default_profile: 'custom-directory-review',
		profiles: [
			{
				id: 'custom-directory-review',
				name: 'Review catalog edits',
				options: {
					connection_id: 'arona-fixture',
					mode: 'write',
					approval: 'review',
					search_mode: 'off',
					tool_modules: { notes: 'off', compass: 'off', project_tasks: 'write' },
					write_project_ids: [project.id],
					max_rounds: 9,
					max_operations: 8,
					timeout_seconds: 45,
				},
			},
		],
	})
	const row = page.locator(`.catalog a.record[href^="/projects/${project.id}/"]`)
	const form = page.locator('input[autocomplete=username]')
	await page.goto('/projects', { waitUntil: 'domcontentloaded' })
	await form.or(row).waitFor()
	if (await form.isVisible()) {
		await form.fill(users[0].username)
		await page.locator('#password').fill(users[0].password)
		await page.locator('button[type=submit]').click()
	}
	await expect(row).toContainText(project.title)
	const firstRow = await row.elementHandle()
	const editor = page.getByRole('textbox', { name: 'Article', exact: true })
	const start = await page.evaluate(() => performance.timeOrigin)
	let navigations = 0
	let reads = { projects: 0, notes: 0, calendar: 0 }
	const reset = () => {
		reads = { projects: 0, notes: 0, calendar: 0 }
	}
	page.on('request', (request) => {
		const url = new URL(request.url())
		if (request.isNavigationRequest() && request.frame() === page.mainFrame()) navigations++
		if (request.method() !== 'GET') return
		if (url.pathname === api + '/projects') reads.projects++
		if (url.pathname === api + '/notes' || url.pathname.startsWith(api + '/notes/')) reads.notes++
		if (url.pathname === api + '/tasks/calendar') reads.calendar++
	})
	const turn = async () => (await call('/ai/conversations/' + chat.id)).turns?.at(-1)
	const stored = () => call('/projects/' + project.id)
	await open()
	await button(dock, 'Conversation history').click()
	await dock.locator(`.ar-entry a[href*="${chat.id}"]`).click()
	async function send(place, beforeReview) {
		await writeFile(mode, 'hold-directory-' + place)
		const previous = (await turn())?.id
		await dock
			.locator('.ar-composer textarea')
			.fill(`Rename fixture directory project ${project.id} from ${place}.`)
		await button(dock, 'Send').click()
		await expect
			.poll(async () => {
				const running = await turn()
				return (
					running?.id !== previous && running?.result?.actions?.some((action) => action.tool === 'find_tools')
				)
			})
			.toBe(true)
		await beforeReview?.()
		await writeFile(mode, 'apply-directory-' + place)
		await button(dock, 'Review changes').click()
		await expect(review).toBeVisible()
		const pending = (await turn()).result.pending
		assert.equal(pending.tool, 'update_project')
		return pending.id
	}
	async function approve(operation, before, after) {
		assert.equal((await stored()).title, before)
		reset()
		await button(review, 'Approve').click()
		await expect(review).toBeHidden()
		await minimize()
		await expect
			.poll(async () => (await turn())?.result.operations?.find((op) => op.id === operation)?.verified)
			.toBe(true)
		assert.equal((await turn()).status, 'running')
		assert.equal((await stored()).title, after)
	}
	const finished = dock.getByText('The project directory was updated.', { exact: true })
	const catalogue = await send('catalogue')
	await approve(catalogue, project.title, firstTitle)
	await expect(row).toContainText(firstTitle)
	assert.ok(firstRow && (await firstRow.evaluate((element) => element.isConnected)))
	assert.deepEqual(reads, { projects: 1, notes: 0, calendar: 0 })
	await writeFile(mode, 'finish-directory-catalogue')
	await open()
	await expect(finished).toHaveCount(1)
	assert.deepEqual(reads, { projects: 1, notes: 0, calendar: 0 })

	const afterLeaving = await send('notes', async () => {
		await minimize()
		await page.locator('a[href="/notes"]:visible').first().click()
		await page.locator(`[data-note="${note.id}"]`).click()
		await expect(page).toHaveURL(base + '/notes/' + note.id)
		await expect(editor).toHaveValue(noteBody)
		await editor.fill(noteDraft)
		await open()
	})
	await approve(afterLeaving, firstTitle, secondTitle)
	await expect.poll(() => reads.projects).toBe(1)
	await expect(editor).toHaveValue(noteDraft)
	assert.equal((await call('/notes/' + note.id)).content, noteBody)
	await writeFile(mode, 'finish-directory-notes')
	await expect.poll(async () => (await turn()).status).toBe('completed')
	await editor.fill(noteBody)
	await page.locator('a[href="/projects"]:visible').first().click()
	await expect(row).toContainText(secondTitle)
	assert.deepEqual(reads, { projects: 1, notes: 0, calendar: 0 })
	await open()
	await expect(finished).toHaveCount(2)

	const refused = await send('declined')
	reset()
	await button(review, 'Reject').click()
	await expect(dock.getByText('The project rename was declined.', { exact: true })).toBeVisible()
	const declineResult = await turn()
	assert.ok(declineResult.result.operations.some((op) => op.id === refused && op.verified !== true))
	assert.equal((await stored()).title, secondTitle)
	await minimize()
	await expect(row).toContainText(secondTitle)
	assert.deepEqual(reads, { projects: 0, notes: 0, calendar: 0 })
	assert.equal(navigations, 0)
	assert.equal(await page.evaluate(() => performance.timeOrigin), start)
	assert.deepEqual(issues, [])
	console.log(
		'PASS an approved rename updates the project directory once, then updates it from a still-open note without rereading that note, while rejection changes neither',
	)
} finally {
	await writeFile(mode, 'stop')
	await context.close()
	await browser.close()
}
