import assert from 'node:assert/strict'
import { join } from 'node:path'
import { expect as baseExpect } from '@playwright/test'
import {
	api,
	base,
	browser,
	chats,
	english,
	engine,
	evidence,
	login,
	sameOrigin,
	users,
} from './arona-flow-lab.mjs'

const expect = baseExpect.configure({ timeout: 14_000 })
const image = Buffer.from(
	'iVBORw0KGgoAAAANSUhEUgAAACAAAAAgCAIAAAD8GO2jAAAAKklEQVR4nGOQqV5GU8QwasGoBaMWjFowasGoBaMWjFowasGoBaMWDBULAOZ69D1JDQfDAAAAAElFTkSuQmCC',
	'base64',
)
const name = 'coast-receipt.png'
const alt = 'Coast at sunrise'
const initial = '<p>Coastal field notes remain here.</p>'
const insert = 'insert_chat_image'
const remove = 'remove_task_description_image'
const button = (parent, name) => parent.getByRole('button', { name, exact: true })

async function switchWhileAttaching(page, context, call, headers, input, primary, firstFile) {
	const title = 'Keep both Drive images in this conversation'
	const sibling = await call(chats, { title })
	const siblingPath = chats + '/' + sibling.id
	const primaryURL = base + '/ai?chat=' + primary.id
	const siblingURL = base + '/ai?chat=' + sibling.id
	const siblingDraft = 'The second conversation has its own instruction.'
	const primaryDraft = 'The first conversation is still private and unchanged.'
	const secondName = 'second-coastal-photo.png'
	const png = await page.evaluate(() => {
		const canvas = document.createElement('canvas')
		canvas.width = canvas.height = 32
		const brush = canvas.getContext('2d')
		brush.fillStyle = '#406982'
		brush.fillRect(0, 0, 32, 32)
		return canvas.toDataURL('image/png').split(',')[1]
	})
	const upload = await context.request.post(api + '/drive/files', {
		headers,
		multipart: { file: { name: secondName, mimeType: 'image/png', buffer: Buffer.from(png, 'base64') } },
	})
	assert.equal(upload.status(), 200)
	const { file_id: secondFile } = await upload.json()
	assert.notEqual(secondFile, firstFile)
	const attachPath = base + siblingPath + '/attachments/from-drive'
	let finalStatus
	const release = Promise.withResolvers()
	let pending = 0
	async function delayFinalConfirmation(route) {
		pending++
		const response = await route.fetch()
		if (pending === 2) {
			finalStatus = response.status()
			await release.promise
		}
		await route.fulfill({ response }).catch(() => {})
	}
	await page.route(attachPath, delayFinalConfirmation)
	try {
		await input.fill(primaryDraft)
		await button(page, 'Conversation history').click()
		await page.getByRole('dialog', { name: 'History', exact: true })
			.getByText(title, { exact: true }).click()
		await expect(page).toHaveURL(siblingURL)
		await expect(input).toHaveValue('')
		await input.fill(siblingDraft)
		await button(page, 'Attach').click()
		await page.getByRole('menuitem', { name: 'Choose from Drive' }).click()
		const picker = page.getByRole('dialog', { name: 'Choose from Drive' })
		for (const file of [firstFile, secondFile]) await picker.locator('[data-file="' + file + '"]').click()
		await button(picker, 'Use selection').click()
		await expect.poll(() => pending).toBe(2)
		await expect.poll(async () => (await call(siblingPath)).draft_attachments.length).toBe(2)
		await expect.poll(() => [200, 201].includes(finalStatus)).toBe(true)
		await expect(picker).toBeVisible()
		await page.goBack()
		await expect(page).toHaveURL(primaryURL)
		await expect(picker).toBeHidden()
		await expect(input).toHaveValue(primaryDraft)
		assert.deepEqual((await call(chats + '/' + primary.id)).draft_attachments ?? [], [])
		release.resolve()
		await page.goForward()
		await expect(page).toHaveURL(siblingURL)
		await expect(input).toHaveValue(siblingDraft)
		for (const filename of [name, secondName])
			await expect(page.locator('.ar-draft .ar-file').filter({ hasText: filename })).toBeVisible()
		await input.fill(siblingDraft + ' The images have arrived.')
		await expect(input).toHaveValue(siblingDraft + ' The images have arrived.')
		const stored = (await call(siblingPath)).draft_attachments.map((item) => item.drive_file_id)
		assert.deepEqual(stored.sort((a, b) => a - b), [firstFile, secondFile].sort((a, b) => a - b))
		await page.goBack()
		await expect(input).toHaveValue(primaryDraft)
		await expect(page.locator('.ar-draft .ar-file')).toHaveCount(0)
		await input.fill('')
		console.log('PASS two real Drive images and an independent draft survive history navigation during attachment confirmation', 390, engine)
	} finally {
		release.resolve()
		await page.unroute(attachPath, delayFinalConfirmation)
	}
}

async function journey(width) {
	const context = await browser.newContext({
		baseURL: base,
		locale: 'en',
		viewport: { width, height: 900 },
		isMobile: width < 500 && engine !== 'firefox',
		hasTouch: width < 500,
		serviceWorkers: 'block',
	})
	const other = await browser.newContext({ baseURL: base })
	const page = await context.newPage()
	page.setDefaultTimeout(14_000)
	const issues = []
	page.on('pageerror', (error) => issues.push(error.name))
	try {
		await sameOrigin(context, issues)
		await english(page, users[0].uid)
		const headers = await login(context, users[0])
		const outsider = await login(other, users[1])
		async function call(path, data) {
			const response = data
				? await context.request.post(path, { headers, data })
				: await context.request.get(path, { headers })
			assert.ok([200, 201].includes(response.status()), `${path} HTTP ${response.status()}`)
			return response.json()
		}
		const project = await call(api + '/projects', { title: `Coastal inspection ${width}` })
		const task = await call(`${api}/projects/${project.id}/tasks`, {
			title: 'Coastal field notes',
			description: initial,
		})
		const taskPath = `/tasks/${task.id}`
		const taskAPI = api + taskPath
		const stored = () => call(taskAPI)
		assert.equal((await stored()).description, initial)
		const preferences = api + '/ai/preferences'
		await call(preferences, {
			revision: (await call(preferences)).revision,
			default_profile: 'custom-task-image-review',
			profiles: [
				{
					id: 'custom-task-image-review',
					name: 'Review fixture image changes',
					options: {
						connection_id: 'arona-fixture',
						mode: 'write',
						approval: 'review',
						search_mode: 'off',
						max_rounds: 12,
						max_operations: 8,
						timeout_seconds: 45,
						write_project_ids: [project.id],
						tool_modules: { notes: 'off', compass: 'off', project_tasks: 'write' },
					},
				},
			],
		})
		const uploaded = await context.request.post(api + '/drive/files', {
			headers,
			multipart: { file: { name, mimeType: 'image/png', buffer: image } },
		})
		assert.equal(uploaded.status(), 200)
		const { file_id: file } = await uploaded.json()
		const driveFile = `${api}/drive/files/${file}/download`
		const chat = await call(chats, { title: 'Inspect the saved image history' })
		const detail = `${chats}/${chat.id}`
		const url = `${base}/ai?chat=${chat.id}`
		const input = page.getByRole('textbox', { name: 'Message Arona', exact: true })
		let streamed = false
		page.on('response', (response) => {
			if (
				response.url().startsWith(base + detail + '/events') &&
				response.status() === 200 &&
				response.headers()['content-type']?.startsWith('text/event-stream')
			)
				streamed = true
		})
		await page.goto(url)
		const form = page.locator('input[autocomplete=username]')
		await form.or(input).first().waitFor()
		if (await form.isVisible()) {
			await form.fill(users[0].username)
			await page.locator('#password').fill(users[0].password)
			await page.locator('button[type=submit]').click()
		}
		const unfinished = 'Keep this typed instruction when returning from Drive.'
		await input.fill(unfinished)
		await expect(input).toHaveValue(unfinished)
		await button(page, 'Attach').click()
		await page.getByRole('menuitem', { name: 'Choose from Drive' }).click()
		const picker = page.getByRole('dialog', { name: 'Choose from Drive' })
		await button(picker, name)
			.and(picker.locator(`[data-file="${file}"]`))
			.click()
		await button(picker, 'Use selection').click()
		await expect(picker).toBeHidden()
		await expect(page.locator('.ar-draft .ar-file')).toContainText(name)
		await expect(input).toHaveValue(unfinished)
		const [attachment] = (await call(detail)).draft_attachments
		assert.equal(attachment.drive_file_id, file)
		const chatFile = `${detail}/attachments/${attachment.id}`
		const receipts = page.locator('[data-receipt="image"]')
		const review = page.getByRole('dialog', { name: 'Review changes' })
		const reviewImage = review.locator('.ar-image-review')
		const turn = async () => (await call(detail)).turns.at(-1)
		async function start(scenario, tool, count) {
			const prompt = `${scenario} the fixture image for task ${task.id}.`
			await input.click()
			await expect(input).toBeFocused()
			await input.fill(prompt)
			await expect(input).toHaveValue(prompt)
			await button(page, 'Send').click()
			await expect.poll(async () => (await turn())?.prompt).toBe(prompt)
			await button(page, 'Review changes').click()
			await expect(receipts).toHaveCount(count)
			const waiting = await turn()
			assert.equal(waiting.status, 'awaiting_approval')
			const pending = waiting.result.pending
			assert.equal(pending.tool, tool)
			assert.deepEqual(pending.project_ids, [project.id])
			const args = JSON.parse(pending.arguments)
			assert.equal(args.id, task.id)
			assert.match(args.description_version, /^[0-9a-f]{64}$/)
			if (tool === insert) {
				assert.equal(args.attachment_id, attachment.id)
				await expect(reviewImage).toContainText('Your Drive and original chat stay private.')
			} else {
				assert.equal(args.image_index, 0)
				await expect(reviewImage).toContainText('Keep the original file and existing attachments.')
			}
			return pending.id
		}
		async function finish(operation, authorized, text) {
			await button(review, authorized ? 'Approve' : 'Reject').click()
			await expect(page.getByText(text, { exact: true })).toBeVisible()
			await expect.poll(async () => (await turn())?.status).toBe('completed')
			const { result } = await turn()
			const proof = result.operations.find(({ id }) => id === operation)
			assert.equal(proof.status, authorized ? 'succeeded' : 'rejected')
			if (!authorized) return
			assert.equal(proof.verified, true)
			const receipt = JSON.parse(result.actions.find((action) => action.result_ref === operation).result)
			assert.equal(receipt.id, task.id)
			assert.equal(receipt.project_id, project.id)
			assert.equal(receipt.preserved_original, true)
			return receipt
		}
		async function retained(paths, shared) {
			for (const path of paths) {
				const response = await context.request.get(path, { headers })
				assert.equal(response.status(), 200)
				assert.deepEqual(await response.body(), image)
				const observer = await other.request.get(path, { headers: outsider })
				if (path === shared) {
					assert.equal(observer.status(), 200)
					assert.deepEqual(await observer.body(), image)
				} else assert.ok([403, 404].includes(observer.status()))
			}
		}
		await input.dispatchEvent('compositionstart', { data: '海' })
		await input.dispatchEvent('keydown', { key: 'Enter', ctrlKey: true, isComposing: true })
		await input.dispatchEvent('compositionend', { data: '海' })
		await expect(input).toHaveValue(unfinished)
		assert.deepEqual((await call(detail)).turns, [])
		const inserting = await start('Insert', insert, 0)
		assert.equal((await stored()).description, initial)
		const result = await finish(inserting, true, 'The task image is now in the description.')
		assert.ok(result.attachment_id > 0)
		const taskFile = `${taskAPI}/attachments/${result.attachment_id}`
		const illustrated = (await stored()).description
		assert.ok(
			illustrated.includes(initial) &&
				illustrated.includes(`src="${taskFile}"`) &&
				illustrated.includes(`alt="${alt}"`),
		)
		await retained([driveFile, chatFile, taskFile])
		const members = `${api}/projects/${project.id}/users`
		await call(members, { username: users[1].username, permission: 0 })
		await retained([driveFile, chatFile, taskFile], taskFile)
		assert.ok([403, 404].includes((await other.request.get(detail, { headers: outsider })).status()))
		await expect(receipts).toHaveCount(1)
		await expect(receipts.first()).toContainText('Deleting the chat keeps the task image.')
		const taskLink = receipts.first().getByRole('link')
		await expect(taskLink).toHaveAttribute('href', taskPath)
		await taskLink.click()
		const drawer = page.getByRole('dialog', { name: 'Task details' })
		await expect(drawer.getByRole('heading', { name: task.title })).toBeVisible()
		await drawer.locator('.task-image').scrollIntoViewIfNeeded()
		const illustratedImage = drawer.getByRole('img', { name: alt })
		await expect(illustratedImage).toBeVisible()
		await expect.poll(() => illustratedImage.evaluate((node) => node.naturalWidth)).toBeGreaterThan(0)
		await page.goBack()
		await expect(page).toHaveURL(url)
		await expect(receipts).toHaveCount(1)

		const declined = await start('Decline removal of', remove, 1)
		await finish(declined, false, 'The task image is still in the description.')
		assert.equal((await stored()).description, illustrated)
		await expect(receipts).toHaveCount(1)
		const removing = await start('Remove', remove, 1)
		assert.equal((await stored()).description, illustrated)
		await finish(removing, true, 'The description image was removed.')
		assert.equal((await stored()).description, initial)
		await expect(receipts).toHaveCount(2)
		await expect(receipts.last()).toContainText('The attachment and Drive file remain.')
		await expect(receipts.last().getByRole('link')).toHaveAttribute('href', taskPath)
		await retained([driveFile, chatFile, taskFile], taskFile)
		assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), true)
		await receipts.last().scrollIntoViewIfNeeded()
		await page.screenshot({ path: join(evidence, `task-image-receipts-${width}.png`) })

		if (width === 390) await switchWhileAttaching(page, context, call, headers, input, chat, file)
		const deletion = page.getByRole('dialog', { name: 'Delete conversation?' })
		async function openDelete() {
			await button(page, 'Manage conversation').click()
			await button(page, 'Delete').click()
			await expect(deletion).toContainText(
				'Drive originals, task attachments and completed actions will stay.',
			)
		}
		await openDelete()
		await button(deletion, 'Cancel').click()
		await expect(receipts).toHaveCount(2)
		await openDelete()
		await button(deletion, 'Delete permanently').click()
		await expect(deletion).toHaveCount(0)
		await expect.poll(async () => (await context.request.get(detail, { headers })).status()).toBe(404)
		assert.equal((await context.request.get(chatFile, { headers })).status(), 404)
		await retained([driveFile, taskFile], taskFile)
		const revoked = await context.request.delete(`${members}/${users[1].username}`, { headers })
		assert.equal(revoked.status(), 204)
		await retained([driveFile, taskFile])
		assert.equal((await stored()).description, initial)
		assert.equal(streamed, true)
		assert.deepEqual(issues, [])
		console.log(
			'PASS real task image insert, reject, remove, link and retained originals after deleting chat',
			width,
			engine,
		)
	} catch (error) {
		await page.screenshot({ path: join(evidence, `task-image-failure-${width}.png`) }).catch(() => {})
		throw error
	} finally {
		await context.close()
		await other.close()
	}
}

try {
	await journey(1440)
	await journey(390)
} finally {
	await browser.close()
}
