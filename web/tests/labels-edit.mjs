import assert from 'node:assert/strict'

export async function editLabel({ owner, legacy, origin, button, shot, create, fixtures, expect }) {
	const { call, page } = owner
	const { target } = await fixtures(owner)
	const source = await create(owner, 'Inventories and catalogues', 'source')
	const endpoint = '/labels/' + source.id
	const edited = 'Portable field kit'
	const body = 'Collect the green and blue sample packets'
	await call('/tasks/' + target.id + '/labels', { label_id: source.id }, 'POST', [200, 201])
	const writes = []
	const small = page.viewportSize().width < 500
	const tap = (element) => (small ? element.tap() : element.click())
	const editor = page.locator(legacy ? '.label-editor' : 'dialog[open]').first()
	const title = legacy
		? editor.locator('input[type=text]').first()
		: editor.getByRole('textbox', { name: 'Name' })
	const rich = editor.locator('[contenteditable=true]:visible').first()
	const readName = async () => await call(endpoint)
	const find = (label) =>
		legacy
			? page.locator('li.label-row').filter({ hasText: label }).locator('.label-row__edit')
			: button(page, label)
	page.on('request', (req) => {
		const route = new URL(req.url()).pathname
		if (req.method() !== 'GET' && /^\/api\/v2\/(?:tasks|labels|projects)(?:\/|$)/.test(route))
			writes.push([req.method(), route])
	})
	async function open(label) {
		await tap(find(label))
		if (!legacy) await tap(button(editor, 'Edit label'))
		await expect(title).toHaveValue(label)
	}
	const deleteAction = legacy ? editor.locator('.label-editor__delete') : button(editor, 'Delete')
	const closeDelete = legacy
		? page.locator('dialog[open] .actions').getByText('Cancel', { exact: true })
		: button(editor, 'Cancel')
	const remove = legacy
		? page.locator('dialog[open] .actions').locator('button').last()
		: button(editor, 'Delete now')
	try {
		await page.goto(origin + '/labels')
		await open(source.title)
		if (legacy) await tap(editor.locator('.tiptap__editor-actions .done-edit'))
		await expect(rich).toContainText('Warehouse source')
		await title.fill(edited)
		await rich.fill(body)
		await expect(rich).toContainText(body)
		await shot(page, 'edit-visible')
		const save = legacy ? editor.locator('.label-editor__actions [type=submit]') : button(editor, 'Save')
		const [response] = await Promise.all([
			page.waitForResponse(
				(r) => new URL(r.url()).pathname === '/api/v2' + endpoint && r.request().method() !== 'GET',
			),
			tap(save),
		])
		assert.equal(response.status(), 200)
		await expect(find(edited)).toBeVisible()
		const stored = await readName()
		assert.equal(stored.title, edited)
		assert.ok(stored.description.includes(body))
		assert.equal(stored.hex_color, source.hex_color)
		assert.equal((await call('/tasks/' + target.id)).labels.find((l) => l.id === source.id)?.title, edited)
		await page.reload()
		if (legacy) await open(edited)
		else await tap(find(edited))
		await expect(editor).toContainText(body)
		await tap(deleteAction)
		await expect(closeDelete).toBeVisible()
		await tap(closeDelete)
		assert.equal((await readName()).title, edited)
		assert.equal(writes.length, 1)
		await tap(deleteAction)
		await expect(remove).toBeVisible()
		await shot(page, 'confirm-removal')
		const [removed] = await Promise.all([
			page.waitForResponse(
				(r) => new URL(r.url()).pathname === '/api/v2' + endpoint && r.request().method() === 'DELETE',
			),
			tap(remove),
		])
		assert.ok(removed.ok())
		await expect(find(edited)).toHaveCount(0)
		await page.reload()
		const kept = await call('/tasks/' + target.id)
		assert.equal(kept.title, target.title)
		assert(!(kept.labels ?? []).some((l) => l.id === source.id))
		assert.equal(writes.length, 2)
		assert.deepEqual(writes[1], ['DELETE', '/api/v2' + endpoint])
		assert.equal(writes[0][1], '/api/v2' + endpoint)
		console.log(
			'PASS',
			legacy ? 'legacy' : 'candidate',
			page.viewportSize().width,
			'edit name and rich text, keep colour, cancel then delete label only, preserve task',
		)
	} catch (error) {
		await shot(page, 'edit-interrupted').catch(() => {})
		throw error
	}
}
