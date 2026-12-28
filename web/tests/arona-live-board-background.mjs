import assert from 'node:assert/strict'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { expect as baseExpect } from '@playwright/test'
import { api, base, browser, chats, english, evidence, login, sameOrigin, users } from './arona-flow-lab.mjs'

const expect = baseExpect.configure({ timeout: 12000 })
const context = await browser.newContext({
	baseURL: base,
	locale: 'en',
	viewport: { width: 1440, height: 900 },
	serviceWorkers: 'block',
})
const page = await context.newPage()
const problems = []
const mode = process.env.ARONA_PRIVATE_MODE
assert.ok(mode?.endsWith('/peer/mode'))
page.setDefaultTimeout(12000)
page.on('pageerror', (error) => problems.push(error.name))
await sameOrigin(context, problems)
await english(page, users[0].uid)

try {
	const headers = await login(context, users[0])
	async function call(path, data) {
		const response = await context.request.fetch(path, { headers, method: data ? 'POST' : 'GET', data })
		assert.ok([200, 201].includes(response.status()), `${path} HTTP ${response.status()}`)
		return response.json()
	}
	const project = await call(api + '/projects', { title: 'Board observed outside the chat' })
	const title = 'Outline waiting for a change'
	const revised = 'Renamed from the background'
	const task = await call(`${api}/projects/${project.id}/tasks`, { title })
	const board = project.views.find(({ view_kind }) => view_kind === 'kanban')
	assert.ok(board)
	const target = `/projects/${project.id}/${board.id}`
	const viewPath = `${api}/projects/${project.id}/views/${board.id}`
	const chat = await call(chats, { title: 'Rename with the Arona panel closed' })
	const path = chats + '/' + chat.id
	const turn = async () => (await call(path)).turns?.at(-1)
	const taskPath = `${api}/tasks/${task.id}`
	const prefs = api + '/ai/preferences'
	await call(prefs, {
		revision: (await call(prefs)).revision,
		default_profile: 'custom-board-background',
		profiles: [
			{
				id: 'custom-board-background',
				name: 'Write only in the open project',
				options: {
					connection_id: 'arona-fixture',
					mode: 'write',
					approval: 'unattended',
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
	const card = page.locator(`[data-card="${task.id}"]`)
	const panel = page.getByRole('dialog', { name: 'Arona panel', exact: true })
	const form = page.locator('input[autocomplete=username]')
	await writeFile(mode, 'hold-board-background')
	await page.goto(target, { waitUntil: 'domcontentloaded' })
	await form.or(card).waitFor()
	if (await form.isVisible()) {
		await form.fill(users[0].username)
		await page.locator('#password').fill(users[0].password)
		await page.locator('button[type=submit]').click()
	}
	let navigations = 0
	const streams = new Set()
	const settledStreams = new Set()
	let observing = false
	const reads = []
	const historyReads = []
	page.on('request', (request) => {
		const url = new URL(request.url())
		if (request.isNavigationRequest() && request.frame() === page.mainFrame()) navigations++
		if (observing && request.method() === 'GET') {
			if (url.pathname.startsWith(viewPath + '/')) reads.push(url.pathname.slice(viewPath.length))
			if (url.pathname === chats) historyReads.push(url.pathname)
		}
	})
	page.on('response', (response) => {
		if (
			new URL(response.url()).pathname === path + '/events' &&
			response.status() === 200 &&
			response.headers()['content-type']?.startsWith('text/event-stream')
		)
			streams.add(response.request())
	})
	// The stream can close normally or be canceled when the active run is cleared.
	const settled = (request) => {
		if (new URL(request.url()).pathname === path + '/events') settledStreams.add(request)
	}
	page.on('requestfinished', settled)
	page.on('requestfailed', settled)
	await expect(card.getByText(title, { exact: true })).toBeVisible()
	await expect(panel).toHaveCount(0)
	await page.getByRole('link', { name: 'Arona', exact: true }).click()
	await expect(page).toHaveURL(base + '/ai')
	await page.locator('.ar-recent').filter({ hasText: chat.title }).click()
	await expect(page).toHaveURL((url) => url.pathname === '/ai' && url.searchParams.get('chat') === chat.id)
	await page
		.locator('.ar-page .ar-composer textarea')
		.fill(`Rename fixture project ${project.id} task ${task.id} with the panel closed.`)
	await page.getByRole('button', { name: 'Send', exact: true }).click()
	await expect
		.poll(async () => (await turn())?.result?.actions?.some((action) => action.tool === 'find_tools'))
		.toBe(true)
	assert.equal((await turn()).status, 'running')
	for (let back = 0; back < 2 && new URL(page.url()).pathname === '/ai'; back++) {
		await page.goBack()
	}
	await expect(page).toHaveURL(base + target)
	await expect(card.getByText(title, { exact: true })).toBeVisible()
	await expect(panel).toHaveCount(0)
	const lane = await card.locator('xpath=ancestor::*[@data-lane]').first().elementHandle()
	assert.ok(lane)
	observing = true
	await writeFile(mode, 'apply-board-background')
	await expect(card.getByText(revised, { exact: true })).toBeVisible()
	await expect(card.getByText(title, { exact: true })).toHaveCount(0)
	assert.equal((await call(taskPath)).title, revised)
	const unfinished = await turn()
	assert.equal(unfinished.status, 'running')
	assert.equal(unfinished.result.operations.filter((op) => op.verified).length, 1)
	assert.equal(await lane.evaluate((node) => node.isConnected), true)
	await expect(panel).toHaveCount(0)
	await page.screenshot({ path: join(evidence, 'board-written-without-panel.png') })

	await writeFile(mode, 'finish-board-background')
	await expect.poll(async () => (await turn())?.status).toBe('completed')
	await expect.poll(() => streams.size).toBeGreaterThan(0)
	await expect.poll(() => [...streams].every((request) => settledStreams.has(request))).toBe(true)
	assert.deepEqual(reads, ['/buckets/tasks'])
	assert.deepEqual(historyReads, [])
	assert.equal(navigations, 0)
	assert.deepEqual(problems, [])
	console.log(
		'PASS full-page real run updates its board before the final reply with the panel unopened, one board read, no history reads or page reload',
	)
} catch (error) {
	await page.screenshot({ path: join(evidence, 'board-background-failure.png') }).catch(() => {})
	throw error
} finally {
	await writeFile(mode, 'finish-board-background')
	await context.close()
	await browser.close()
}
