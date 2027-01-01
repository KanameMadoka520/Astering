import assert from 'node:assert/strict'

export async function driveReferenceChain({
	owner,
	actor,
	button,
	row,
	shot,
	visit,
	expect,
	legacy,
	picture,
}) {
	const { page } = owner
	const projectTitle = 'Background reference laboratory'
	const taskTitle = 'Task retaining the reference image'
	const chatTitle = 'Private chat retaining the reference image'
	const usage = () => owner.call('/user/storage')
	const startUsage = await usage()
	const file = await owner.upload(picture)
	const original = '/drive/files/' + file.file_id
	const project = await owner.call('/projects', { title: projectTitle }, 'POST', 201)
	const projectPath = '/projects/' + project.id
	const background = projectPath + '/background'
	const task = await owner.call(projectPath + '/tasks', { title: taskTitle }, 'POST', 201)
	const taskPath = '/tasks/' + task.id
	const chat = await owner.call('/ai/conversations', { title: chatTitle }, 'POST', [200, 201])
	const chatPath = '/ai/conversations/' + chat.id
	const inUse = () => owner.call(original + '/usages')
	const readBytes = async (person, endpoint) => {
		assert.deepEqual(await (await person.request(endpoint)).body(), picture.buffer)
	}
	const detail = page.getByRole('dialog', { name: legacy ? 'Details and usages' : 'Details and references' })
	const inspect = async () => {
		const card = row(page, picture.name)
		await (legacy ? button(card, 'Details and usages') : card).tap()
		await expect(detail).toBeVisible()
	}
	const close = () => button(detail, legacy ? 'Close dialog' : 'Close').tap()
	const drive = async (recycled = false) => {
		await visit(page, '/drive')
		if (recycled) await button(page, legacy ? 'Recycle bin' : 'Trash').tap()
	}
	const listed = async (bin = false) => {
		const { files, total } = await owner.list(picture.name, bin)
		assert.equal(total, 1)
		assert.equal(files[0].file_id, file.file_id)
		return files[0]
	}
	const references = async (titles) => {
		const uses = await inUse()
		assert.equal(uses.length, titles.length)
		assert.deepEqual(uses.map(({ title }) => title).sort(), [...titles].sort())
		assert.ok(uses.every(({ restricted }) => !restricted))
	}

	await visit(page, projectPath + '/settings/background')
	const coverWrite = page.waitForResponse(
		(response) =>
			new URL(response.url()).pathname === '/api/v2' + original + '/cover' &&
			response.request().method() === 'POST',
	)
	await button(page, 'Choose from Drive').tap()
	const picker = page.getByRole('dialog', { name: 'Choose from Drive' })
	await expect(picker.locator(legacy ? '.drive-card img' : '[data-file] img')).toBeVisible()
	await button(picker, legacy ? 'Choose from Drive' : picture.name).tap()
	await expect(picker).not.toBeVisible()
	if (!legacy) {
		await expect(page.getByRole('img', { name: 'Selected image' })).toBeVisible()
		await references([])
		await shot(page, '390-drive-background-preview-before-apply')
		await button(page, 'Apply background').tap()
	}
	assert.equal((await coverWrite).status(), 200)
	await readBytes(owner, background)
	await references([projectTitle])
	const attachment = await owner.call(
		original + '/attach',
		{ task_id: task.id, revision: (await listed()).revision },
		'POST',
		[200, 201],
	)
	assert.equal(attachment.file.id, file.file_id)
	const attachmentPath = taskPath + '/attachments/' + attachment.id
	await owner.request(chatPath + '/attachments/from-drive', { file_id: file.file_id }, 'POST', [200, 201])
	await references([projectTitle, taskTitle, chatTitle])
	assert.equal((await owner.call('/drive/files')).total, 1)
	const threeReferences = await usage()
	assert.equal(threeReferences.original_file_bytes, startUsage.original_file_bytes + picture.buffer.length)
	assert.equal(threeReferences.independent_attachment_bytes, startUsage.independent_attachment_bytes)
	await readBytes(owner, original + '/download')

	const member = await actor('reader')
	const grant = projectPath + '/users'
	await owner.request(grant, { username: 'reader', permission: 0 }, 'POST', [200, 201])
	await readBytes(member, attachmentPath)
	await readBytes(member, background)
	await member.request(chatPath, undefined, 'GET', [403, 404])
	await member.request(original + '/download', undefined, 'GET', [403, 404])
	await member.request(original + '/usages', undefined, 'GET', [403, 404])
	await owner.request(grant + '/reader', undefined, 'DELETE', [200, 204])
	await member.request(attachmentPath, undefined, 'GET', [403, 404])
	await member.request(background, undefined, 'GET', [403, 404])
	await member.context.close()

	await drive()
	await inspect()
	for (const title of [projectTitle, taskTitle, chatTitle])
		await expect(detail.getByText(title, { exact: false })).toBeVisible()
	const protectedAction = button(detail, legacy ? 'Delete permanently' : 'Move to trash')
	if (!legacy) await expect(protectedAction).toBeDisabled()
	await shot(page, '390-three-references-same-original')
	await close()
	const checkTrash = async () => {
		const totals = await usage()
		assert.equal(totals.original_file_bytes, threeReferences.original_file_bytes)
		assert.equal(totals.trash_bytes, startUsage.trash_bytes + picture.buffer.length)
	}
	const moveToTrash = async () => {
		const bin = await owner.mutate(await listed(), 'trash', { confirm: true })
		await checkTrash()
		await owner.request(original + '/cover', { project_id: project.id, revision: bin.revision }, 'POST', 409)
		await owner.request(original + '/attach', { task_id: task.id, revision: bin.revision }, 'POST', 409)
	}
	const rejectTrash = async () => {
		const live = await listed()
		await owner.request(original, { action: 'trash', revision: live.revision, confirm: true }, 'PATCH', 409)
		assert.equal((await owner.list(picture.name, true)).total, 0)
		assert.equal((await usage()).trash_bytes, startUsage.trash_bytes)
	}
	if (legacy) {
		await moveToTrash()
		await drive(true)
		await inspect()
		await expect(protectedAction).toBeDisabled()
		await close()
	} else await rejectTrash()

	await visit(page, projectPath + '/settings/background')
	const removed = page.waitForResponse(
		(response) =>
			new URL(response.url()).pathname === '/api/v2' + background && response.request().method() === 'DELETE',
	)
	await button(page, legacy ? 'Remove Background' : 'Remove background').tap()
	if (!legacy)
		await button(page.getByRole('dialog', { name: 'Remove this background?' }), 'Confirm removal').tap()
	assert.ok((await removed).ok())
	await references([taskTitle, chatTitle])
	await readBytes(owner, attachmentPath)
	await readBytes(owner, original + '/download')
	await owner.request(attachmentPath, undefined, 'DELETE', [200, 204])
	await references([chatTitle])
	await drive(legacy)
	await inspect()
	await expect(detail.getByText(chatTitle, { exact: false })).toBeVisible()
	await expect(protectedAction).toBeDisabled()
	await shot(page, '390-chat-reference-alone-blocks-deletion')
	await close()
	if (!legacy) await rejectTrash()
	await owner.request(chatPath, undefined, 'DELETE', [200, 204])
	await references([])
	assert.equal((await usage()).original_file_bytes, threeReferences.original_file_bytes)
	await readBytes(owner, original + '/download')

	if (!legacy) await moveToTrash()
	await drive(true)
	await inspect()
	const purge = button(detail, 'Delete permanently')
	await purge.tap()
	const confirm = legacy ? purge : button(detail, 'Confirm permanent deletion')
	const name = detail.getByLabel('Type the full file name to confirm', { exact: false })
	await expect(confirm).toBeDisabled()
	await name.fill(picture.name + '.other')
	await expect(confirm).toBeDisabled()
	await name.fill(picture.name)
	await expect(confirm).toBeEnabled()
	await shot(page, '390-final-unreferenced-original-confirmed')
	await confirm.tap()
	await expect(detail).not.toBeVisible()
	assert.equal((await owner.list(picture.name, true)).total, 0)
	await owner.request(original + '/download', undefined, 'GET', 404)
	const final = await usage()
	assert.equal(final.original_file_bytes, startUsage.original_file_bytes)
	assert.equal(final.trash_bytes, startUsage.trash_bytes)
	console.log(
		'PASS background, task, and chat count as one original; final purge reclaimed original bytes:',
		picture.buffer.length,
	)
}
