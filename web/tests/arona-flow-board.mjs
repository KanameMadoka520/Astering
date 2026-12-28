import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { expect } from '@playwright/test'
import {
	api,
	base,
	browser,
	chats,
	english,
	evidence,
	login,
	model,
	sameOrigin,
	users,
} from './arona-flow-lab.mjs'

async function unpack(response, expected = [200, 201]) {
	assert.ok(expected.includes(response.status()), String(response.status()))
	return response.json()
}

async function journey(kind, width, user) {
	const context = await browser.newContext({
		baseURL: base,
		viewport: { width, height: 900 },
		locale: 'en',
		serviceWorkers: 'block',
	})
	const page = await context.newPage()
	const issues = []
	page.on('pageerror', (error) => issues.push(error.name))
	await sameOrigin(context, issues)
	await english(page, user.uid)
	let release = () => {}
	const gate = new Promise((resolve) => (release = resolve))
	try {
		const headers = await login(context, user)
		await model(context, headers)
		const call = async (path, data) =>
			unpack(await context.request.fetch(api + path, { method: data ? 'POST' : 'GET', headers, data }))
		const preferences = await call('/ai/preferences')
		await call('/ai/preferences', { revision: preferences.revision, default_profile: 'plan', profiles: [] })
		const project = await call('/projects', { title: 'Field survey project' })
		const tasks = '/projects/' + project.id + '/tasks'
		const list = project.views.find((entry) => entry.view_kind === 'list')
		const board = project.views.find((entry) => entry.view_kind === 'kanban')
		const last = await call(tasks, { title: 'Survey Z' })
		const first = await call(tasks, { title: 'Survey A' })
		const orderURL = '/projects/' + project.id + '/views/' + list.id + '/task-order'
		const before = await call(orderURL)
		assert.equal(before.items[0].id, first.id)
		const chat = await unpack(
			await context.request.post(chats, { headers, data: { title: 'Field survey plan' } }),
		)
		const path = chats + '/' + chat.id
		const sorted = kind === 'order'
		const viewURL =
			base +
			'/projects/' +
			project.id +
			'/' +
			(sorted ? list.id + '?sort_by=title&order_by=asc&q=Survey' : board.id)
		const taskTitle = 'Survey observation recorded'
		const tool = sorted ? 'reorder_view_tasks' : 'create_task'
		const args = sorted
			? {
					project_id: project.id,
					view_id: list.id,
					bucket_id: 0,
					task_ids: [last.id],
					after_task_id: 0,
					before_task_id: first.id,
					order_version: before.order_version,
				}
			: { title: taskTitle, project_id: project.id }
		const operation = {
			id: randomUUID(),
			tool,
			status: 'prepared',
			units: 1,
			project_ids: [project.id],
			arguments: JSON.stringify(args),
			version: sorted ? before.order_version : 'create fixture',
			before: JSON.stringify({
				project_id: project.id,
				view_id: list.id,
				bucket_id: 0,
				order_version: before.order_version,
				items: [{ id: last.id, title: last.title, project_id: project.id, rank: 2, next_rank: 1 }],
			}),
			after: JSON.stringify(args),
		}
		const turn = {
			id: randomUUID(),
			status: 'awaiting_approval',
			prompt: sorted ? 'Move Survey Z above Survey A in this list.' : 'Add a card to this project.',
			started: '2026-12-27T12:00:00Z',
			result: { pending: operation, model: 'fixture' },
		}
		const record = { ...chat, unread: false, turns: [] }
		let approved = false
		let observing = false
		let written
		await page.route(base + path, (route) => route.fulfill({ json: record }))
		await page.route(base + path + '/messages', (route) => {
			const sent = route.request().postDataJSON()
			assert.equal(sent.project_id, project.id)
			assert.equal(sent.approval, 'review')
			record.turns.push(turn)
			return route.fulfill({ status: 201, json: record })
		})
		await page.route(base + path + '/review', (route) => {
			const sent = route.request().postDataJSON()
			assert.deepEqual([sent.decision, sent.turn_id, sent.operation_id], ['approve', turn.id, operation.id])
			approved = true
			turn.status = 'running'
			turn.result = { model: 'fixture' }
			return route.fulfill({ json: record })
		})
		await page.route(base + path + '/events', async (route) => {
			assert.ok(approved)
			observing = true
			await gate
			assert.equal(written, undefined)
			if (sorted) {
				const { project_id, view_id, ...command } = args
				written = await call(orderURL, command)
			} else written = await call(tasks, { title: taskTitle })
			turn.status = 'completed'
			turn.result = {
				reply: 'The reviewed project change was saved.',
				operations: [{ ...operation, status: 'succeeded', verified: true }],
				actions: [
					{
						tool,
						success: true,
						result_ref: operation.id,
						arguments: operation.arguments,
						result: JSON.stringify({ ...written, operation_id: operation.id }),
					},
				],
			}
			return route.fulfill({
				contentType: 'text/event-stream',
				body: 'event: activity\ndata: ' + JSON.stringify({ turn, compacting: false }) + '\n\n',
			})
		})
		await page.goto(viewURL, { waitUntil: 'domcontentloaded' })
		const loginForm = page.locator('input[autocomplete=username]')
		const launcher = page.getByRole('button', { name: 'Open Arona panel' })
		await loginForm.or(launcher).waitFor()
		if (await loginForm.isVisible()) {
			await loginForm.fill(user.username)
			await page.locator('#password').fill(user.password)
			await page.locator('button[type=submit]').click()
		}
		const rows = page.locator('[data-view=list] [data-row]')
		const cards = page.locator('[data-card]')
		const ids = () => rows.evaluateAll((items) => items.map((item) => Number(item.dataset.row)))
		if (sorted) await expect.poll(ids).toEqual([first.id, last.id])
		else await expect(cards).toHaveCount(2)
		let navigations = 0
		page.on('request', (request) => {
			if (request.isNavigationRequest() && request.frame() === page.mainFrame()) navigations++
		})
		await launcher.click()
		const dock = page.getByRole('dialog', { name: 'Arona panel', exact: true })
		await dock.getByRole('button', { name: 'Conversation history' }).click()
		await dock.locator(`.ar-entry a[href*="${chat.id}"]`).click()
		if (!sorted) await dock.getByRole('button', { name: 'Open full page', exact: true }).click()
		await page.getByRole('textbox', { name: 'Message Arona' }).fill(turn.prompt)
		await page.getByRole('button', { name: 'Send', exact: true }).click()
		await page.getByRole('button', { name: 'Review changes', exact: true }).click()
		const review = page.getByRole('dialog', { name: 'Review changes', exact: true })
		if (sorted) {
			await expect(
				review.getByRole('region', { name: 'Board changes' }).getByRole('row').last(),
			).toContainText('Survey Z')
			assert.equal((await call(orderURL)).items[0].id, first.id)
		}
		await review.getByRole('button', { name: 'Approve', exact: true }).click()
		await expect.poll(() => observing).toBe(true)
		if (!sorted) {
			await page.goBack()
			await expect(page).toHaveURL(viewURL)
			await expect(cards).toHaveCount(2)
			await expect(dock).toHaveCount(0)
		}
		assert.equal(written, undefined)
		release()
		if (sorted) {
			const receipt = dock.locator('[data-receipt=order]')
			await expect(receipt).toContainText('Task order saved')
			await expect.poll(ids).toEqual([first.id, last.id])
			assert.equal(new URL(page.url()).searchParams.get('sort_by'), 'title')
			await receipt.getByRole('link', { name: /See manual order/ }).click()
			await expect.poll(ids).toEqual([last.id, first.id])
			assert.equal(new URL(page.url()).searchParams.get('sort_by'), 'position')
			assert.equal(new URL(page.url()).searchParams.get('q'), 'Survey')
			assert.equal((await call(orderURL)).items[0].id, last.id)
			const { project_id, view_id, ...command } = args
			assert.equal((await context.request.post(api + orderURL, { headers, data: command })).status(), 409)
		} else {
			await expect(cards).toHaveCount(3)
			await expect(cards.filter({ hasText: taskTitle })).toHaveCount(1)
			const committed = await call('/tasks/' + written.id)
			assert.equal(committed.title, taskTitle)
			assert.equal(committed.project_id, project.id)
		}
		assert.equal(navigations, 0)
		assert.deepEqual(issues, [])
		await page.screenshot({ path: join(evidence, `board-${kind}-${width}.png`) })
		console.log('PASS reviewed project receipt and live board/list evidence', kind, width)
	} catch (error) {
		await page.screenshot({ path: join(evidence, `board-failure-${kind}-${width}.png`) })
		throw error
	} finally {
		release()
		await context.close()
	}
}

try {
	await journey('order', 1440, users[0])
	await journey('order', 390, users[1])
	await journey('background', 1440, users[2])
} finally {
	await browser.close()
}
