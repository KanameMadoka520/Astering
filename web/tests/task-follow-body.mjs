import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const jpeg = readFileSync(new URL('../../frontend/tests/fixtures/image.jpg', import.meta.url))
const checklist = `
<h1>Field observations</h1><p>First line of the saved notes</p>
<ul data-type="taskList">
	<li data-type="taskItem" data-checked="false"><label><input type="checkbox"><span></span></label>
		<div><p>First observation</p></div></li>
	<li data-type="taskItem" data-checked="false"><label><input type="checkbox"><span></span></label>
		<div><p>Second observation</p></div></li>
</ul>`

export async function taskBody(ctx) {
	const { actor, project, openPage, taskPath, legacy, version, base, expect } = ctx
	const width = Number(process.env.APP_FOLLOW_WIDTH)
	assert([1440, 320].includes(width))
	const owner = await actor(width, 'reader')
	const { p, press, shot, create, send, read } = owner
	try {
		const { path } = await project(owner, 'Verify stored description rendering ' + width)
		const empty = await create(path + '/tasks', { title: 'No body yet' })
		const plain = await create(path + '/tasks', { title: 'Plain format', description: 'Literal text only' })
		const rich = await create(path + '/tasks', { title: 'Saved formatting', description: '<p>A <strong>formatted</strong> paragraph</p>' })
		const checks = await create(path + '/tasks', { title: 'Saved checkboxes', description: checklist })
		const media = await create(path + '/tasks', { title: 'Private attachment note' })
		const mediaPath = taskPath(media)
		const uploaded = await send(mediaPath + '/attachments', {
			method: 'POST', status: [200, 201],
			multipart: { files: { name: 'observation.jpg', mimeType: 'image/jpeg', buffer: jpeg } },
		})
		const attachment = (await uploaded.json()).success[0].id
		const attachmentPath = mediaPath + '/attachments/' + attachment
		const html = `<p>Private image description</p><img src="${base}/api/v2${attachmentPath}" alt="Original field photo">`
		const updated = await send(mediaPath, {
			method: 'PATCH', data: [{ op: 'replace', path: '/description', value: html }],
		})
		assert(updated.ok())
		assert.match((await read(mediaPath)).description, /Original field photo/)
		assert.deepEqual(await (await send(attachmentPath)).body(), jpeg)

		const writes = []
		const taskReads = new Map()
		p.on('request', (request) => {
			const pathname = new URL(request.url()).pathname
			if (!pathname.startsWith('/api/v2/tasks/')) return
			if (request.method() !== 'GET') writes.push(pathname)
			else taskReads.set(pathname, (taskReads.get(pathname) ?? 0) + 1)
		})
		const description = legacy ? p.locator('.task-view .details.content.description')
			: p.getByRole('region', { name: 'Description', exact: true })
		const edit = legacy ? description.locator('.tiptap button.done-edit')
			: description.getByRole('button', { name: 'Edit description', exact: true })
		const body = legacy ? description.locator('.tiptap__editor .ProseMirror') : description.locator('.task-body')
		const open = (item) => openPage(p, base + taskPath(item), description)

		await open(empty)
		if (legacy) {
			await expect(body.locator('p[data-placeholder]')).toBeVisible()
			await expect(edit).toBeHidden()
		} else {
			await expect(edit).toBeVisible()
			const textbox = description.getByRole('textbox', { name: 'Task description', exact: true })
			await expect(textbox).toHaveCount(0)
			await press(edit)
			await expect(textbox).toHaveAttribute('contenteditable', 'true')
			await expect(textbox).toHaveText('')
		}
		await shot('empty-description')

		await open(plain)
		await expect(edit).toBeVisible()
		await expect(body).toHaveText('Literal text only')
		await expect(body.locator('p[data-placeholder]')).toHaveCount(0)
		await open(rich)
		await expect(edit).toBeVisible()
		await expect(body.locator('p')).toHaveText('A formatted paragraph')
		await expect(body.locator('strong')).toHaveText('formatted')

		await open(checks)
		await expect(body.getByRole('heading', { name: 'Field observations', level: 1 })).toBeVisible()
		await expect(body.getByText('First line of the saved notes', { exact: true })).toBeVisible()
		await expect(body.getByRole('checkbox')).toHaveCount(2)
		await expect(body.getByRole('checkbox').first()).not.toBeChecked()
		await expect(body.getByText('Second observation', { exact: true })).toBeVisible()
		await shot('structured-description-with-two-checkboxes')

		await open(media)
		if (!legacy) await body.locator('.task-image').scrollIntoViewIfNeeded()
		const img = body.getByRole('img', { name: 'Original field photo' })
		await img.scrollIntoViewIfNeeded()
		await expect(img).toBeVisible()
		await expect.poll(() => img.evaluate((node) => node.naturalWidth)).toBeGreaterThan(0)
		await expect(img).toHaveAttribute('src', /^blob:/)
		const preview = new RegExp('^/api/v2' + attachmentPath + '(?:/preview)?$')
		assert([...taskReads.keys()].some((path) => preview.test(path)))
		await shot('authenticated-legacy-attachment-image')

		const missingPath = '/tasks/999999888'
		const missing = p.getByText(legacy ? /Not found/i : 'Record not found.', { exact: !legacy }).first()
		const missingRead = p.waitForResponse((response) =>
			new URL(response.url()).pathname === '/api/v2' + missingPath)
		await openPage(p, base + missingPath, missing)
		assert.equal((await missingRead).status(), 404)
		await expect(missing).toBeVisible()
		await expect(p.getByText('Private image description', { exact: true })).toHaveCount(0)
		await expect(img).toHaveCount(0)
		assert.equal(taskReads.get('/api/v2' + missingPath), 1)
		assert.deepEqual(writes, [])

		const other = await actor(width, 'mapper')
		try {
			await other.send(mediaPath, { status: [403, 404] })
			await other.send(attachmentPath, { status: [403, 404] })
			const denied = other.p.waitForResponse((response) => new URL(response.url()).pathname === '/api/v2' + mediaPath)
			const requested = []
			other.p.on('request', (request) => {
				if (preview.test(new URL(request.url()).pathname)) requested.push(request.url())
			})
			await other.p.goto(base + mediaPath)
			assert([403, 404].includes((await denied).status()))
			await expect(other.p.getByText(legacy ? /not found|forbidden|do not have access|页面不存在|无权/i
				: /Record not found|This account does not have access/).first()).toBeVisible()
			await expect(other.p.getByText('Private image description', { exact: true })).toHaveCount(0)
			await expect(other.p.getByRole('img', { name: 'Original field photo' })).toHaveCount(0)
			assert.deepEqual(requested, [])
		} finally {
			await other.ctx.close()
		}
		console.log(version, width, 'empty and saved body, semantic heading and two checks, authorized original image, actual 404 and denied account PASS')
	} finally {
		await owner.ctx.close()
	}
}
