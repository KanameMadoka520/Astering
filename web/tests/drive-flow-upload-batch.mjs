import assert from 'node:assert/strict'

export async function uploadBatch({
	owner,
	actor,
	button,
	row,
	shot,
	visit,
	expect,
	legacy,
	fixture,
	picture,
}) {
	const { page } = owner
	await visit(page, '/drive')
	const input = page.locator((legacy ? '.drive-browser' : '.drive-ui.browser') + ' input[type=file]')
	const question = (attachment = false) =>
		page.getByRole('dialog', {
			name: legacy
				? 'Choose how to upload images'
				: attachment
					? 'Upload task attachments'
					: 'Upload to Drive',
		})
	const uploads = []
	page.on('request', (request) => {
		if (request.method() !== 'POST') return
		const path = new URL(request.url()).pathname
		if (path === '/api/v2/drive/files' || /^\/api\/v2\/tasks\/\d+\/attachments$/.test(path))
			uploads.push(path)
	})
	const cancelled = [{ ...picture, name: 'first-photo-cancelled.png' }, fixture('must-not-upload.txt')]
	console.log('checking that one cancelled image choice leaves the entire selection unsent')
	await input.setInputFiles(cancelled)
	await expect(question()).toBeVisible()
	await button(question(), 'Cancel').click()
	await expect(question()).toHaveCount(0)
	if (legacy)
		await expect(page.locator('.drive-upload-status')).toContainText('Upload cancelled after 0 of 2 files')
	for (const file of cancelled) assert.equal((await owner.list(file.name)).total, 0)
	assert.deepEqual(uploads, [])

	console.log('checking a single image choice for two photos and one text file')
	const mixed = [
		{ ...picture, name: 'first-photo.png' },
		{ ...picture, name: 'second-photo.png' },
		fixture('notes.txt'),
	]
	await input.setInputFiles(mixed)
	await expect(question()).toBeVisible()
	await expect(question()).toContainText(legacy ? 'Applies to all 2 images' : 'Image processing · 2')
	await shot(page, '390-single-image-choice')
	await button(question(), legacy ? 'Upload images' : 'Start upload').click()
	if (legacy) await expect(page.locator('.drive-upload-status')).toContainText('Uploaded 3 of 3 files')
	else {
		await expect(question().getByRole('status')).toContainText('Uploaded 3 / 3')
		await button(question(), 'Done').click()
	}
	await expect(question()).toHaveCount(0)
	for (const file of mixed) {
		await expect(row(page, file.name)).toBeVisible()
		const listed = await owner.list(file.name)
		assert.equal(listed.total, 1)
		const original = await owner.request('/drive/files/' + listed.files[0].file_id + '/download')
		assert.deepEqual(await original.body(), file.buffer)
	}
	assert.deepEqual(uploads, Array(3).fill('/api/v2/drive/files'))
	await shot(page, '390-mixed-upload-complete')

	console.log('checking cancellation of an unsent image and text at the task attachment entry')
	const project = await owner.call('/projects', { title: 'Local upload validation' }, 'POST', [200, 201])
	const task = await owner.call(
		'/projects/' + project.id + '/tasks',
		{ title: 'Cancel attachment batch' },
		'POST',
		[200, 201],
	)
	await visit(page, '/tasks/' + task.id)
	const chooser = page.waitForEvent('filechooser')
	await button(page, legacy ? 'Add Attachments' : 'Upload').click()
	await (await chooser).setFiles(cancelled)
	await expect(question(true)).toBeVisible()
	await button(question(true), 'Cancel').click()
	await expect(question(true)).toHaveCount(0)
	assert.deepEqual((await owner.call('/tasks/' + task.id)).attachments ?? [], [])
	for (const file of cancelled) assert.equal((await owner.list(file.name)).total, 0)
	assert.deepEqual(uploads, Array(3).fill('/api/v2/drive/files'))
	console.log('PASS cancellation in Drive and task, one image question, three exact original files')

	console.log('checking an empty Arona entry without a selected conversation')
	const person = await actor('drive-parity-idle')
	const chats = []
	person.page.on('request', (request) => {
		const path = new URL(request.url()).pathname
		if (/^\/api\/v2\/ai\/conversations(?:\/|$)/.test(path)) chats.push([request.method(), path])
	})
	const received = person.page.waitForResponse(
		(response) =>
			new URL(response.url()).pathname === '/api/v2/ai/conversations' &&
			response.request().method() === 'GET',
	)
	await visit(person.page, '/ai')
	const state = legacy
		? person.page.locator('.live-connection').filter({ hasText: /connecting|polling/i })
		: person.page.getByText(/\b(?:connecting|polling)\b/i)
	if (legacy) {
		const history = button(person.page, 'Conversations')
		await expect(history).toBeVisible()
		await expect(state).toHaveCount(0)
		await history.tap()
		await expect(person.page.getByText('Your saved conversations will appear here.')).toBeVisible()
	}
	const catalog = await received
	assert.equal(catalog.status(), 200)
	assert.deepEqual((await catalog.json()).items ?? [], [])
	await expect(state).toHaveCount(0)
	await expect(person.page).not.toHaveURL(/[?&]chat=/)
	await shot(person.page, '390-assistant-without-conversation')
	assert.ok(chats.length > 0)
	assert.ok(chats.every(([method, path]) => method === 'GET' && path === '/api/v2/ai/conversations'))
	assert.deepEqual(person.external.size, 0)
	await person.context.close()
	console.log('PASS empty conversation list, no reconnect state, no conversation read or event stream')
}
