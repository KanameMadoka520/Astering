import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { expect } from '@playwright/test'
import { api, base, browser, chats, evidence, login, sameOrigin, users } from './arona-flow-lab.mjs'

const issues = []

try {
	for (const width of [1440, 390]) {
		const context = await browser.newContext({
			baseURL: base,
			locale: 'en',
			viewport: { width, height: 900 },
			serviceWorkers: 'block',
		})
		const page = await context.newPage()
		await sameOrigin(context, issues)
		const headers = await login(context, users[0])
		await page.addInitScript(
			({ origin, token }) => {
				localStorage.setItem('API_URL', origin)
				localStorage.setItem('token', token)
				Object.assign(window, { API_URL: origin })
			},
			{ origin: base, token: headers.Authorization.slice('Bearer '.length) },
		)
		async function compass(path, method = 'GET', data) {
			const response = await context.request.fetch(`${api}/compass${path}`, { headers, method, data })
			assert.ok(response.ok(), `Compass ${method} ${response.status()}`)
			return response.json()
		}
		const space = await compass('/spaces', 'POST', { title: `Receipt journal at ${width}` })
		const entryInput = {
			kind: 'note',
			title: 'Original survey',
			subtitle: '',
			content: '<p>Original field notes.</p>',
			quote: '',
			category: '',
			tags: [],
			theme: 'inherit',
			pinned: false,
			state: 'active',
		}
		const original = await compass(`/spaces/${space.id}/entries`, 'POST', entryInput)
		const resource = `/entries/${original.id}`
		const revised = 'Approved archive revision'
		const draft = 'A separate unsaved title'
		const reply = 'The archive updated the field survey.'
		const chat = { id: randomUUID(), title: '', turns: [], compactions: [] }
		await page.route(`**${api}/ai/preferences`, (route) =>
			route.fulfill({ json: { revision: 0, default_profile: 'ask', profiles: [] } }),
		)
		await page.route(`**${api}/ai/settings`, (route) =>
			route.fulfill({
				json: {
					connections: [
						{
							id: 'fixture',
							name: 'Isolated fixture',
							kind: 'chat',
							protocol: 'anthropic',
							base_url: 'https://fixture.invalid/v1',
							model: 'fixture',
							has_key: true,
						},
					],
					assistant: 'fixture',
				},
			}),
		)
		await page.route(`**${api}/ai/prompt?*`, (route) =>
			route.fulfill({ json: { system_prompt: 'Fixture', tool_schema: '[]' } }),
		)
		await page.route(`**${chats}**`, async (route) => {
			const request = route.request()
			const path = new URL(request.url()).pathname
			if (path === chats && request.method() === 'GET')
				return route.fulfill({ json: { items: [], total: 0, total_pages: 1 } })
			if (path === chats) return route.fulfill({ status: 201, json: chat })
			if (path === `${chats}/${chat.id}/events`)
				return route.fulfill({
					contentType: 'text/event-stream',
					body: `event: activity\ndata: ${JSON.stringify({ turn: chat.turns.at(-1), compacting: false, compactions: [] })}\n\n`,
				})
			if (path === `${chats}/${chat.id}/messages` && request.method() === 'POST') {
				const message = request.postDataJSON()
				const next = await compass(resource, 'PUT', {
					...entryInput,
					title: revised,
					revision: original.revision,
				})
				chat.title = message.message
				chat.turns.push({
					id: randomUUID(),
					request_id: message.request_id,
					prompt: message.message,
					status: 'completed',
					result: {
						reply,
						stage: 'completed',
						steps: [],
						actions: [
							{
								round: 1,
								tool: 'update_compass_entry',
								success: true,
								duration_ms: 12,
								arguments: JSON.stringify({ id: original.id, revision: original.revision, title: revised }),
								result: JSON.stringify(next),
							},
						],
					},
				})
				return route.fulfill({ status: 201, json: chat })
			}
			return route.fulfill({ json: chat })
		})
		try {
			await page.goto(`${base}/compass${resource}/edit`)
			const desk = page.locator('.compass-desk')
			const editor = desk.getByLabel('Title', { exact: true })
			await expect(editor).toHaveValue(original.title)
			await editor.fill(draft)
			const refresh = page.waitForResponse(
				(response) =>
					response.request().method() === 'GET' &&
					new URL(response.url()).pathname === `${api}/compass${resource}`,
			)
			await page.getByRole('button', { name: 'Open floating Arona', exact: true }).click()
			const panel = page.getByRole('region', { name: 'Arona', exact: true })
			await panel.getByLabel('Your request').fill('Apply the prepared field survey revision.')
			await panel.getByRole('button', { name: 'Send request', exact: true }).click()
			await expect(panel.getByText(reply, { exact: true })).toBeVisible()
			await panel.getByRole('button', { name: 'Minimize Arona (keep working)', exact: true }).click()
			assert.equal((await refresh).status(), 200)
			await expect(editor).toHaveValue(draft)
			const conflict = page.waitForResponse(
				(response) =>
					response.request().method() === 'PUT' &&
					new URL(response.url()).pathname === `${api}/compass${resource}`,
			)
			await desk.locator('.compass-desk__save').click()
			assert.equal((await conflict).status(), 409)
			await expect(desk.locator('.compass-conflict')).toBeVisible()
			await expect(editor).toHaveValue(draft)
			const stored = await compass(resource)
			assert.equal(stored.title, revised)
			assert.equal(stored.revision, original.revision + 1)
			assert.deepEqual(issues, [])
			await page.screenshot({ path: join(evidence, `legacy-compass-editor-${width}.png`) })
			console.log('PASS isolated .81 Compass receipt refresh followed by real stale revision conflict', width)
		} catch (error) {
			await page
				.screenshot({ path: join(evidence, `legacy-compass-editor-${width}-failure.png`) })
				.catch(() => {})
			throw error
		} finally {
			await context.close()
		}
	}
} finally {
	await browser.close()
}
