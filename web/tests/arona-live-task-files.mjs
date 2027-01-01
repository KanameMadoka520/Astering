import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { expect as check } from '@playwright/test'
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

const expect = check.configure({ timeout: 15_000 })
const archive = {
	name: 'coast-archive.zip',
	mimeType: 'application/zip',
	buffer: Buffer.from(
		'UEsDBBQAAAAAAG52IV5XWy+QFgAAABYAAAAJAAAAY29hc3QudHh0U3ludGhldGljIGNvYXN0YWwgZGF0YVBLAQIUAxQAAAAAAG52IV5XWy+QFgAAABYAAAAJAAAAAAAAAAAAAACAAQAAAABjb2FzdC50eHRQSwUGAAAAAAEAAQA3AAAAPQAAAAAA',
		'base64',
	),
}
const report = {
	name: 'coast-report.pdf',
	mimeType: 'application/pdf',
	buffer: await readFile(new URL('./fixtures/test.pdf', import.meta.url)),
}
const notes = {
	name: 'coast-notes.txt',
	mimeType: 'text/plain',
	buffer: Buffer.from('TEXT_FIXTURE_MUST_STAY_PRIVATE'),
}
const expected = new Map([archive, report, notes].map((file) => [file.name, file.buffer]))
const width = engine === 'webkit' ? 390 : 1440
const context = await browser.newContext({
	baseURL: base,
	viewport: { width, height: 900 },
	hasTouch: width < 500,
	isMobile: width < 500,
	serviceWorkers: 'block',
})
const teammate = await browser.newContext({ baseURL: base })
const outsider = await browser.newContext({ baseURL: base })
const page = await context.newPage()
const faults = []
const button = (parent, name) => parent.getByRole('button', { name, exact: true })
const composer = page.getByRole('textbox', { name: 'Message Arona', exact: true })
const draft = page.locator('.ar-draft .ar-file')
const review = page.getByRole('dialog', { name: 'Review changes' })

async function json(response, ...allowed) {
	assert.ok(allowed.includes(response.status()), `${response.status()} ${new URL(response.url()).pathname}`)
	return response.json()
}
async function signInPage(page) {
	const form = page.locator('input[autocomplete=username]')
	await form.or(composer).first().waitFor()
	if (await form.isVisible()) {
		await form.fill(users[0].username)
		await page.locator('#password').fill(users[0].password)
		await page.locator('button[type=submit]').click()
	}
	await expect(composer).toBeVisible()
}

try {
	await english(page, users[0].uid)
	await sameOrigin(context, faults)
	page.on('pageerror', (error) => faults.push(error.name))
	const headers = await login(context, users[0])
	const reader = await login(teammate, users[1])
	const stranger = await login(outsider, users[2])
	const get = (path) => context.request.get(path, { headers })
	const read = async (path) => json(await get(path), 200)
	const send = async (path, data) => json(await context.request.post(path, { headers, data }), 200, 201)
	const drive = api + '/drive/files'
	const project = await send(api + '/projects', { title: 'Coastal task files' })
	const task = await send(`${api}/projects/${project.id}/tasks`, { title: 'Coast inventory' })
	const team = await send(api + '/teams', { name: 'Coastal readers' })
	await send(`${api}/teams/${team.id}/members`, { username: users[1].username, admin: false })
	await send(`${api}/projects/${project.id}/teams`, { team_id: team.id, permission: 0 })
	const taskPath = `${api}/tasks/${task.id}`
	const prefs = api + '/ai/preferences'
	await send(prefs, {
		revision: (await read(prefs)).revision,
		default_profile: 'custom-task-files',
		profiles: [
			{
				id: 'custom-task-files',
				name: 'Review coastal files',
				options: {
					connection_id: 'arona-fixture',
					mode: 'write',
					approval: 'review',
					search_mode: 'off',
					enable_subagents: false,
					max_rounds: 16,
					max_operations: 16,
					timeout_seconds: 45,
					write_project_ids: [project.id],
					tool_modules: { notes: 'off', compass: 'off', project_tasks: 'write' },
				},
			},
		],
	})

	const startUsage = await read(api + '/user/storage')
	const cloud = await json(await context.request.post(drive, { headers, multipart: { file: archive } }), 200)
	// The Drive action stages IDs in this account. Confirming creates an unsent draft.
	await page.goto(`${base}/drive?file=${cloud.file_id}`)
	const signIn = page.locator('input[autocomplete=username]')
	const record = page.locator(`[data-file="${cloud.file_id}"]`)
	await signIn.or(record).first().waitFor()
	if (await signIn.isVisible()) {
		await signIn.fill(users[0].username)
		await page.locator('#password').fill(users[0].password)
		await page.locator('button[type=submit]').click()
	}
	const totalChats = (await read(chats)).total
	await record.click()
	await page.getByTestId('drive-handoff').click()
	await expect(page).toHaveURL(/\/ai\?source=drive$/)
	const confirmation = page.locator('.ar-modal[open]')
	await expect(confirmation).toContainText('The files stay in Drive')
	assert.equal((await read(chats)).total, totalChats)
	await button(confirmation, 'Add to draft').click()
	await expect(page).toHaveURL(/\/ai\?chat=[a-f0-9-]+$/)
	await expect(draft).toContainText(archive.name)
	await signInPage(page)
	const chat = { id: new URL(page.url()).searchParams.get('chat') }
	const detail = `${chats}/${chat.id}`
	const unsent = 'Keep this typed instruction while adding files.'
	await composer.fill(unsent)
	await button(page, 'Attach').click()
	await page.getByRole('menuitem', { name: 'Choose from Drive' }).click()
	const picker = page.getByRole('dialog', { name: 'Choose from Drive' })
	await picker.locator(`[data-file="${cloud.file_id}"]`).click()
	await button(picker, 'Use selection').click()
	await expect(picker).toBeHidden()
	await expect(draft).toHaveCount(1)
	await expect(draft).toContainText(archive.name)
	await expect(composer).toHaveValue(unsent)

	// Standard file input and drag/drop share the same transfer UI.
	await page.locator('.ar-draft input[type=file]').setInputFiles(report)
	await button(page.locator('.ar-modal[open]'), 'Upload originals').click()
	await expect(draft).toHaveCount(2)
	await composer.evaluate(
		(target, file) => {
			const transfer = new DataTransfer()
			transfer.items.add(new File([file.text], file.name, { type: 'text/plain' }))
			for (const type of ['dragenter', 'dragover', 'drop']) {
				const event = new Event(type, { bubbles: true, cancelable: true })
				Object.defineProperty(event, 'dataTransfer', { value: transfer })
				target.dispatchEvent(event)
			}
		},
		{ name: notes.name, text: notes.buffer.toString() },
	)
	await button(page.locator('.ar-modal[open]'), 'Upload originals').click()
	await expect(draft).toHaveCount(3)
	await expect(composer).toHaveValue(unsent)
	await expect(page.getByRole('checkbox', { name: notes.name })).not.toBeChecked()
	await expect(page.locator('[data-arona-file-metadata]')).toBeVisible()
	const before = await read(detail)
	assert.equal(before.turns.length, 0)
	assert.equal(
		before.draft_attachments.find((file) => file.name === archive.name).drive_file_id,
		cloud.file_id,
	)

	const linked = new Map(before.draft_attachments.map((file) => [file.name, file]))
	for (const [name, bytes] of expected) {
		const file = linked.get(name)
		const path = `${detail}/attachments/${file.id}`
		const response = await get(path)
		assert.equal(response.status(), 200)
		assert.match(response.headers()['cache-control'], /no-store/i)
		assert.deepEqual(await response.body(), bytes)
		assert.ok([403, 404].includes((await teammate.request.get(path, { headers: reader })).status()))
	}
	const persistedUsage = await read(api + '/user/storage')
	assert.equal(
		persistedUsage.original_file_bytes - startUsage.original_file_bytes,
		[...expected.values()].reduce((sum, file) => sum + file.length, 0),
	)
	assert.equal(persistedUsage.independent_attachment_bytes, startUsage.independent_attachment_bytes)

	async function approve(prompt, answer, count) {
		await composer.fill(prompt)
		await button(page, 'Send').click()
		await button(page, 'Review changes').click()
		const preview = review.locator('[data-task-file-review]')
		await expect(preview).toContainText('Anyone who can view this task can download')
		for (const name of expected.keys()) await expect(preview).toContainText(name)
		assert.equal((await read(taskPath)).attachments?.length ?? 0, count)
		await page.screenshot({ path: join(evidence, 'task-files-review-' + count + '.png') })
		await button(review, 'Approve').click()
		if (!count) {
			await expect(preview).toHaveCount(0)
			await button(page, 'Review changes').click()
			await expect(review).toContainText('Assign task')
			const member = review.locator('[data-assignment-review]')
			await expect(member).toContainText('@' + users[1].username)
			await expect(member).toContainText(task.title)
			const staged = await read(taskPath)
			assert.equal(staged.attachments?.length, 3)
			assert.equal(staged.assignees?.length ?? 0, 0)
			await button(review, 'Approve').click()
		}
		await expect(page.getByText(answer, { exact: true })).toBeVisible()
		await expect(page.locator('[data-receipt="files"]')).toHaveCount(count === 0 ? 1 : 2)
		assert.deepEqual((await read(taskPath)).assignees.map((user) => user.id), [users[1].uid])
	}

	await approve(
		`Attach the fixture files for task ${task.id}. Assign to @${users[1].username}.`,
		'The files are available and the task is assigned.',
		0,
	)
	const attached = (await read(taskPath)).attachments
	assert.deepEqual(
		attached.map((row) => row.file.id).sort(),
		[...linked.values()].map((file) => file.drive_file_id).sort(),
	)
	await approve(
		`Recheck the fixture files for task ${task.id}. The files are ${[...expected.keys()].join(', ')}.`,
		'The task already has these files.',
		3,
	)
	assert.deepEqual(
		(await read(taskPath)).attachments.map((file) => file.id).sort(),
		attached.map((file) => file.id).sort(),
	)
	assert.deepEqual(
		(await read(api + '/user/storage')).original_file_bytes,
		persistedUsage.original_file_bytes,
	)
	for (const file of attached) {
		const path = `${taskPath}/attachments/${file.id}`
		const response = await teammate.request.get(path, { headers: reader })
		assert.equal(response.status(), 200)
		assert.deepEqual(await response.body(), expected.get(file.file.name))
		assert.ok([403, 404].includes((await outsider.request.get(path, { headers: stranger })).status()))
		assert.ok(
			[403, 404].includes(
				(await teammate.request.get(`${drive}/${file.file.id}/download`, { headers: reader })).status(),
			),
		)
	}
	await page.locator('[data-receipt="files"]').first().getByRole('link').click()
	await expect(page).toHaveURL(new RegExp(`/tasks/${task.id}$`))
	for (const name of expected.keys()) await expect(page.getByText(name, { exact: true })).toBeVisible()
	const erased = await context.request.delete(detail, { headers })
	assert.ok([200, 204].includes(erased.status()))
	assert.equal((await get(detail)).status(), 404)
	for (const file of attached) {
		const path = `${taskPath}/attachments/${file.id}`
		const response = await teammate.request.get(path, { headers: reader })
		assert.equal(response.status(), 200)
		assert.deepEqual(await response.body(), expected.get(file.file.name))
		assert.equal((await get(`${drive}/${file.file.id}/download`)).status(), 200)
	}
	await page.goto(`${base}/drive`)
	await button(page, 'Select').click()
	const batch = page.getByTestId('drive-handoff')
	await expect(batch).toBeDisabled()
	for (const file of attached.slice(0, 2)) {
		await page.locator(`[data-file="${file.file.id}"]`).click()
	}
	await batch.click()
	await expect(page).toHaveURL(/\/ai\?source=drive$/)
	await expect(confirmation).toContainText('Files to add · 2')
	await button(confirmation, 'Add to draft').click()
	await expect(page).toHaveURL(/\/ai\?chat=[a-f0-9-]+$/)
	await expect(draft).toHaveCount(2)
	for (const file of attached.slice(0, 2)) await expect(draft.filter({ hasText: file.file.name })).toBeVisible()
	const batchDraft = await read(`${chats}/${new URL(page.url()).searchParams.get('chat')}`)
	assert.equal(batchDraft.turns.length, 0)
	assert.deepEqual(
		batchDraft.draft_attachments.map((file) => file.drive_file_id).sort(),
		attached.slice(0, 2).map((file) => file.file.id).sort(),
	)
	assert.equal((await read(api + '/user/storage')).original_file_bytes, persistedUsage.original_file_bytes)
	assert.deepEqual(faults, [])
	console.log(
		'PASS ordinary files, metadata-only send, reviewed task links, independent ACL and byte reuse',
		engine,
		width,
	)
} catch (error) {
	await page.screenshot({ path: join(evidence, 'task-files-failure.png') })
	throw error
} finally {
	await outsider.close()
	await teammate.close()
	await context.close()
	await browser.close()
}
