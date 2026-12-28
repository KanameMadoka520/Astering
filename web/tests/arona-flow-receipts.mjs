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

async function payload(response, statuses = [200]) {
	assert.ok(statuses.includes(response.status()), String(response.status()))
	return response.json()
}

async function target(context, headers, isNote) {
	if (isNote) {
		return payload(
			await context.request.post(api + '/notes', {
				headers,
				data: { title: 'Field notebook', content: 'Original article.' },
			}),
			[200, 201],
		)
	}
	const space = await payload(
		await context.request.post(api + '/compass/spaces', { headers, data: { title: 'Field survey' } }),
		[200, 201],
	)
	return payload(
		await context.request.post(api + '/compass/spaces/' + space.id + '/entries', {
			headers,
			data: { title: 'Original marker', kind: 'note', content: '<p>Original entry.</p>' },
		}),
		[200, 201],
	)
}

async function journey(module, width, user, otherUser) {
	const isNote = module === 'notes'
	const label = isNote ? 'Notes' : 'Compass'
	const tool = isNote ? 'update_note' : 'update_compass_entry'
	const method = isNote ? 'PUT' : 'PATCH'
	const toolModules = { notes: 'off', compass: 'off', project_tasks: 'off', [module]: 'write' }
	const context = await browser.newContext({
		baseURL: base,
		viewport: { width, height: 900 },
		locale: 'en',
		serviceWorkers: 'block',
	})
	const outsider = await browser.newContext({ baseURL: base })
	const page = await context.newPage()
	const issues = []
	page.on('pageerror', (error) => issues.push(error.name))
	await sameOrigin(context, issues)
	await english(page, user.uid)
	let release = () => {}
	const gate = new Promise((resolve) => (release = resolve))
	try {
		const headers = await login(context, user)
		const otherHeaders = await login(outsider, otherUser)
		await model(context, headers)
		const preferences = api + '/ai/preferences'
		const current = await payload(await context.request.get(preferences, { headers }))
		assert.equal(
			(
				await context.request.post(preferences, {
					headers,
					data: {
						revision: current.revision,
						default_profile: 'custom-lab',
						profiles: [
							{
								id: 'custom-lab',
								name: 'Review ' + label + ' only',
								options: {
									connection_id: 'fixture',
									mode: 'write',
									approval: 'review',
									max_rounds: 6,
									max_operations: 8,
									timeout_seconds: 30,
									tool_modules: toolModules,
								},
							},
						],
					},
				})
			).status(),
			200,
		)
		const item = await target(context, headers, isNote)
		const location = (isNote ? '/notes/' : '/compass/entries/') + item.id
		const resource = api + location
		const destination = base + location + (isNote ? '' : '/edit')
		const chat = await payload(
			await context.request.post(chats, { headers, data: { title: label + ' receipt review' } }),
			[201],
		)
		const path = chats + '/' + chat.id
		const asked = 'Revise the original document after I review.'
		const draft = 'My unsent ' + label + ' draft.'
		const remote = 'The approved ' + label + ' revision.'
		const patch = isNote
			? { title: item.title, content: remote, pinned: false, expected_revision: item.revision }
			: { title: remote, revision: item.revision }
		assert.ok(
			[403, 404].includes(
				(await outsider.request.fetch(resource, { method, headers: otherHeaders, data: patch })).status(),
			),
		)
		const op = {
			id: randomUUID(),
			tool,
			status: 'prepared',
			units: 1,
			project_ids: [],
			arguments: JSON.stringify({ id: item.id, ...patch }),
			before: JSON.stringify([{ id: item.id, revision: item.revision, title: item.title }]),
			after: JSON.stringify({ id: item.id, revision: item.revision + 1, title: patch.title }),
		}
		const earlier = {
			id: randomUUID(),
			status: 'completed',
			prompt: 'A prior revision request.',
			started: '2026-12-27T12:00:00Z',
			result: {
				reply: 'The prior revision was finished.',
				operations: [{ ...op, id: randomUUID(), status: 'succeeded', verified: true }],
			},
		}
		const turn = {
			id: randomUUID(),
			status: 'awaiting_approval',
			prompt: asked,
			started: '2026-12-27T12:00:00Z',
			result: { model: 'fixture', pending: op },
		}
		const record = { ...chat, unread: false, turns: [earlier] }
		let approved = false
		let observing = false
		let edits = 0
		await page.route(base + path, (route) => route.fulfill({ json: record }))
		await page.route(base + path + '/messages', (route) => {
			const sent = route.request().postDataJSON()
			assert.equal(sent.message, asked)
			assert.deepEqual(sent.tool_modules, toolModules)
			assert.equal(sent.approval, 'review')
			record.turns.push(turn)
			return route.fulfill({ status: 201, json: record })
		})
		await page.route(base + path + '/review', (route) => {
			const decision = route.request().postDataJSON()
			assert.deepEqual(
				[decision.decision, decision.turn_id, decision.operation_id],
				['approve', turn.id, op.id],
			)
			approved = true
			turn.status = 'running'
			turn.result = { model: 'fixture' }
			return route.fulfill({ json: record })
		})
		await page.route(base + path + '/events', async (route) => {
			assert.ok(approved)
			observing = true
			await gate
			const applied = await payload(await context.request.fetch(resource, { method, headers, data: patch }))
			edits++
			turn.status = 'completed'
			const { id, title, revision, space_id } = applied
			const receipt = isNote
				? { note_id: id, note: { id, title, revision } }
				: { id, title, revision, space_id }
			turn.result = {
				reply: 'The vetted revision was saved.',
				operations: [{ ...op, status: 'succeeded', verified: true }],
				actions: [
					{
						tool,
						success: true,
						result_ref: op.id,
						arguments: op.arguments,
						result: JSON.stringify({ ...receipt, verified: true, success: true, operation_id: op.id }),
					},
				],
			}
			assert.equal(revision, item.revision + 1)
			return route.fulfill({
				contentType: 'text/event-stream',
				body: 'event: activity\ndata: ' + JSON.stringify({ turn, compacting: false }) + '\n\n',
			})
		})
		if (isNote)
			await page.route(base + resource, (route) =>
				route.request().method() === 'PUT' ? route.fulfill({ status: 503 }) : route.fallback(),
			)
		await page.goto(destination, { waitUntil: 'domcontentloaded' })
		const loginForm = page.locator('input[autocomplete=username]')
		const editor = page.getByRole('textbox', { name: isNote ? 'Article' : 'Entry title', exact: true })
		await loginForm.or(editor).waitFor()
		if (await loginForm.isVisible()) {
			await loginForm.fill(user.username)
			await page.locator('#password').fill(user.password)
			await page.locator('button[type=submit]').click()
		}
		await expect(editor).toHaveValue(isNote ? item.content : item.title)
		await editor.fill(draft)
		if (isNote) {
			await page.getByRole('button', { name: 'Save', exact: true }).click()
			await expect(page.getByText('Save unconfirmed. Your draft is retained. Retry to check.')).toBeVisible()
		}
		const reads = []
		let reloads = 0
		page.on('request', (request) => {
			if (request.isNavigationRequest() && request.frame() === page.mainFrame()) reloads++
			if (request.method() === 'GET') reads.push(new URL(request.url()).pathname)
		})
		await page.getByRole('button', { name: 'Open Arona panel' }).click()
		const dock = page.getByRole('dialog', { name: 'Arona panel', exact: true })
		const history = dock.getByRole('button', { name: 'Conversation history' })
		const composer = dock.getByRole('textbox', { name: 'Message Arona' })
		await history.click()
		await dock.locator(`.ar-entry a[href*="${chat.id}"]`).click()
		await expect(dock.getByText(earlier.result.reply)).toBeVisible()
		assert.equal(reads.filter((entry) => entry === resource).length, 0)
		await composer.fill(asked)
		await dock.getByRole('button', { name: 'Send', exact: true }).click()
		await dock.getByRole('button', { name: 'Review changes', exact: true }).click()
		const review = page.getByRole('dialog', { name: 'Review changes', exact: true })
		await expect(review).toContainText(tool)
		await review.getByRole('button', { name: 'Approve', exact: true }).click()
		await expect.poll(() => observing).toBe(true)
		await dock.getByRole('button', { name: 'Minimize', exact: true }).click()
		await expect(dock).toHaveCount(0)
		assert.equal(edits, 0)
		release()
		if (isNote) {
			await expect(
				page.getByText('The server has a new version. Autosave paused. Draft retained.'),
			).toBeVisible()
			await expect(editor).toHaveValue(draft)
			await page.getByRole('button', { name: 'Compare', exact: true }).click()
			await expect(page.getByRole('textbox', { name: 'Server article' })).toHaveValue(remote)
			await expect(page.getByRole('textbox', { name: 'Draft article' })).toHaveValue(draft)
		} else {
			await expect(page.getByRole('heading', { name: 'New revision found' })).toBeVisible()
			await expect(page.getByRole('heading', { name: draft })).toBeVisible()
			await expect(page.getByRole('heading', { name: remote })).toBeVisible()
		}
		await page.screenshot({ path: join(evidence, `${module}-receipt-${width}.png`) })
		if (isNote) await page.getByRole('button', { name: 'Keep draft', exact: true }).click()
		else await page.getByRole('button', { name: 'Keep draft and edit', exact: true }).click()
		await expect(editor).toHaveValue(draft)
		assert.ok(reads.includes(resource))
		assert.ok(!reads.some((entry) => /^\/api\/v2\/(tasks(?:\/|$)|projects\/\d+\/views\/)/.test(entry)))
		assert.equal(edits, 1)
		assert.equal(reloads, 0)
		await page.getByRole('button', { name: 'Open Arona panel' }).click()
		const receipt = dock.locator(`[data-receipt="${isNote ? 'note' : 'compass'}"]`)
		await expect(receipt).toHaveCount(1)
		await expect(receipt).toContainText(isNote ? 'Note updated' : 'Compass content updated')
		await expect(receipt.getByRole('link')).toHaveAttribute('href', location)
		await expect(receipt).not.toContainText(draft)
		const saved = await payload(await context.request.get(resource, { headers }))
		assert.equal(isNote ? saved.content : saved.title, remote)
		assert.equal(saved.revision, item.revision + 1)
		assert.deepEqual(issues, [])
		console.log(
			'PASS hidden dock receipt refreshes the editor, preserves draft, and does not replay old receipts',
			label,
			width,
		)
	} catch (error) {
		await page.screenshot({ path: join(evidence, `${module}-receipt-failure-${width}.png`) })
		throw error
	} finally {
		release()
		await context.close()
		await outsider.close()
	}
}

try {
	await journey('notes', 1440, users[0], users[2])
	await journey('notes', 390, users[1], users[2])
	await journey('compass', 390, users[0], users[2])
} finally {
	await browser.close()
}
