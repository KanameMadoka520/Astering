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

const reference = 'https://arona-reference.invalid'
const picture = Buffer.from(
	'iVBORw0KGgoAAAANSUhEUgAAACAAAAAgCAIAAAD8GO2jAAAAKklEQVR4nGOQqV5GU8QwasGoBaMWjFowasGoBaMWjFowasGoBaMWDBULAOZ69D1JDQfDAAAAAElFTkSuQmCC',
	'base64',
)

async function external(page, surface, name, path) {
	const link = surface.getByRole('link', { name, exact: true })
	await expect(link).toHaveAttribute('target', '_blank')
	const [popup] = await Promise.all([page.waitForEvent('popup'), link.click()])
	await popup.waitForURL(reference + path)
	await expect(popup.getByText('Local reference fixture')).toBeVisible()
	assert.equal(await popup.evaluate(() => window.opener), null)
	await popup.close()
}

async function journey(width, user) {
	const context = await browser.newContext({
		baseURL: base,
		viewport: { width, height: 900 },
		locale: 'en',
		serviceWorkers: 'block',
	})
	const page = await context.newPage()
	page.setDefaultTimeout(9000)
	const issues = []
	page.on('pageerror', (error) => issues.push(error.name))
	await sameOrigin(context, issues)
	await context.route(reference + '/**', (route) => {
		if (route.request().isNavigationRequest()) {
			return route.fulfill({ contentType: 'text/html', body: '<p>Local reference fixture</p>' })
		}
		issues.push('external subresource')
		return route.abort()
	})
	await english(page, user.uid)
	let release = () => {}
	const changing = new Promise((resolve) => (release = resolve))
	try {
		const headers = await login(context, user)
		await model(context, headers)
		const create = async (path, data) => {
			const response = await context.request.post(api + path, { headers, data })
			assert.ok([200, 201].includes(response.status()), String(response.status()))
			return response.json()
		}
		const project = await create('/projects', { title: 'Image receipt fixture project' })
		const task = await create(`/projects/${project.id}/tasks`, { title: 'Image receipt fixture task' })
		const taskUrl = '/tasks/' + task.id
		const projectUrl = `/projects/${project.id}/${project.views[0].id}`
		const uploaded = await context.request.post(api + '/drive/files', {
			headers,
			multipart: { file: { name: 'receipt.png', mimeType: 'image/png', buffer: picture } },
		})
		assert.equal(uploaded.status(), 200)
		const { file_id, revision } = await uploaded.json()
		const driveFile = `/drive/files/${file_id}`
		const { id: attachmentId } = await create(driveFile + '/attach', { task_id: task.id, revision })
		const attachment = `${taskUrl}/attachments/${attachmentId}`
		const chat = await create('/ai/conversations', { title: 'Inspect the saved image history' })
		const detail = `${chats}/${chat.id}`
		await create(`/ai/conversations/${chat.id}/attachments/from-drive`, { file_id })
		const live = {
			id: randomUUID(),
			status: 'running',
			prompt: 'Inspect the fixture references.',
			started: '2026-12-27T12:00:00Z',
			result: {
				stage: 'execute',
				steps: [
					{
						round: 1,
						text: `[External **live reference**](${reference}/live)`,
						reasoning: 'Private fixture reasoning is never user-facing.',
					},
				],
			},
		}
		const receipt = (tool, { id = task.id, verified = true, success = true } = {}) => {
			const operation = {
				id: randomUUID(),
				tool,
				arguments: JSON.stringify({ id: task.id }),
				status: success ? 'succeeded' : 'failed',
				project_ids: [project.id],
				verified,
			}
			const action = {
				tool,
				arguments: operation.arguments,
				result_ref: operation.id,
				success,
				result: JSON.stringify({
					id,
					project_id: project.id,
					title: task.title,
					verified: true,
					description_version: 'c'.repeat(64),
					preserved_original: true,
				}),
			}
			return { operation, action }
		}
		const receipts = [
			receipt('insert_chat_image'),
			receipt('remove_task_description_image'),
			receipt('insert_chat_image', { success: false }),
			receipt('insert_chat_image', { id: task.id + 1 }),
			receipt('insert_chat_image', { verified: false }),
		]
		const record = { ...chat, unread: false, turns: [live] }
		await page.route(base + detail, (route) =>
			route.request().method() === 'GET' ? route.fulfill({ json: record }) : route.fallback(),
		)
		await page.route(base + detail + '/events', async (route) => {
			await changing
			await route
				.fulfill({
					contentType: 'text/event-stream',
					body: 'event: activity\ndata: ' + JSON.stringify({ turn: live, compacting: false }) + '\n\n',
				})
				.catch(() => {})
		})
		const destination = width >= 760 ? `/ai?chat=${chat.id}` : projectUrl
		await page.goto(base + destination, { waitUntil: 'domcontentloaded' })
		const input = page.locator('.ar-composer textarea')
		const launch = page.getByRole('button', { name: 'Open Arona panel' })
		const form = page.locator('input[autocomplete=username]')
		const ready = width >= 760 ? input : launch
		const reinitialize = page.getByRole('button', { name: 'Reload this page' })
		await ready.or(form).or(reinitialize).waitFor({ timeout: 15000 })
		if (await reinitialize.isVisible()) {
			await reinitialize.click()
			await ready.or(form).waitFor({ timeout: 15000 })
			console.log('Fixture recovered an initial page asset failure before editing', width)
		}
		if (await form.isVisible()) {
			await form.fill(user.username)
			await page.locator('#password').fill(user.password)
			await page.locator('button[type=submit]').click()
		}
		const panel = page.getByRole('dialog', { name: 'Arona panel', exact: true })
		const surface = width >= 760 ? page : panel
		if (width < 760) {
			await launch.click()
			await panel.getByRole('button', { name: 'Conversation history' }).click()
			await panel.locator(`.ar-entry a[href*="${chat.id}"]:visible`).click()
		}
		await expect(surface.getByText(live.prompt, { exact: true })).toBeVisible()
		const draft = 'Keep this draft when following a reference.'
		await input.fill(draft)
		const original = await input.elementHandle()
		let navigations = 0
		let writes = 0
		page.on('request', (request) => {
			if (request.isNavigationRequest() && request.frame() === page.mainFrame()) navigations++
			const requestPath = new URL(request.url()).pathname
			if (request.method() !== 'GET' && requestPath.startsWith(detail) && requestPath !== detail + '/read')
				writes++
		})
		await external(page, surface, 'External live reference', '/live')
		live.status = 'completed'
		live.result = {
			...live.result,
			stage: 'completed',
			reply: [
				`[External **answer reference**](${reference}/answer)`,
				`[Relative task reference](${taskUrl})`,
				`[Absolute project reference](${base}${projectUrl})`,
				`![Blocked remote image](${reference}/image.png)`,
				'[Unsafe reference](javascript:alert%281%29)',
			].join('\n\n'),
			operations: receipts.map(({ operation }) => operation),
			actions: [
				...receipts.map(({ action }) => action),
				{
					tool: 'search_web',
					success: true,
					search: { sources: [{ title: 'Listed source', url: reference + '/source' }] },
				},
			],
		}
		release()
		await external(page, surface, 'External answer reference', '/answer')
		await surface.getByText('Sources · 1', { exact: true }).click()
		await external(page, surface, 'Listed source', '/source')
		await expect(surface.getByRole('link', { name: 'Unsafe reference' })).toHaveCount(0)
		await expect(surface.getByRole('img', { name: 'Blocked remote image' })).toHaveCount(0)
		await expect(surface.getByText('Private fixture reasoning is never user-facing.')).toHaveCount(0)
		const imageReceipts = surface.locator('[data-receipt="image"]')
		await expect(imageReceipts).toHaveCount(2)
		await expect(imageReceipts.nth(0)).toContainText('Deleting the chat keeps the task image.')
		await expect(imageReceipts.nth(1)).toContainText('The attachment and Drive file remain.')
		await expect(imageReceipts.nth(0).getByRole('link')).toHaveAttribute('href', taskUrl)
		await page.screenshot({ path: join(evidence, `timeline-${width}.png`) })
		if (width < 760) {
			const taskDetails = page.getByRole('dialog', { name: 'Task details' })
			const projectView = new RegExp(`^/projects/${project.id}/[1-9][0-9]*$`)
			const taskInProject = (url) =>
				url.origin === base &&
				projectView.test(url.pathname) &&
				url.searchParams.get('task') === String(task.id)
			await imageReceipts.nth(0).getByRole('link').click()
			await expect(page).toHaveURL(taskInProject)
			await expect(taskDetails.getByRole('heading', { name: task.title })).toBeVisible()
			await surface.getByRole('link', { name: 'Absolute project reference', exact: true }).click()
			await expect(page).toHaveURL(base + projectUrl)
			await expect(taskDetails).toHaveCount(0)
			await surface.getByRole('link', { name: 'Relative task reference', exact: true }).click()
			await expect(page).toHaveURL(taskInProject)
			await expect(taskDetails.getByRole('heading', { name: task.title })).toBeVisible()
			await expect(panel).toBeVisible()
		}
		assert.equal(navigations, 0)
		assert.equal(writes, 0)
		await expect(input).toHaveValue(draft)
		assert.ok(await input.evaluate((node, previous) => node === previous, original))
		await original.dispose()
		await input.clear()
		await surface.getByRole('button', { name: 'Manage conversation' }).click()
		await surface.getByRole('button', { name: 'Delete', exact: true }).click()
		const deletion = surface.getByRole('dialog', { name: 'Delete conversation?' })
		await expect(deletion).toContainText('Drive originals, task attachments and completed actions will stay.')
		await deletion.getByRole('button', { name: 'Cancel' }).click()
		await expect(imageReceipts).toHaveCount(2)
		await surface.getByRole('button', { name: 'Manage conversation' }).click()
		await surface.getByRole('button', { name: 'Delete', exact: true }).click()
		await deletion.getByRole('button', { name: 'Delete permanently' }).click()
		await expect(deletion).toHaveCount(0)
		assert.equal((await context.request.get(detail, { headers })).status(), 404)
		for (const path of [attachment, driveFile + '/download']) {
			const retained = await context.request.get(api + path, { headers })
			assert.equal(retained.status(), 200)
			assert.deepEqual(await retained.body(), picture)
		}
		assert.deepEqual(issues, [])
		console.log(
			'PASS independent references, matched image receipts, and real file retention after deleting chat',
			width,
		)
	} catch (error) {
		await page.screenshot({ path: join(evidence, `timeline-failure-${width}.png`) })
		throw error
	} finally {
		release()
		await context.close()
	}
}

try {
	await journey(1440, users[0])
	await journey(390, users[1])
} finally {
	await browser.close()
}
