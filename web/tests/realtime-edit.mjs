import assert from 'node:assert/strict'
import { button, expect, legacy, log, pathOf, step, witness } from './realtime-fixture.mjs'

await witness(async (actor) => {
	const owner = await actor('mapper')
	const reader = await actor('reader', 390)
	const otherTab = await actor('reader')
	const { page } = reader
	const project = await owner.json('/projects', { title: 'Realtime editor fixture' })
	const projectPath = '/projects/' + project.id
	await owner.json(projectPath + '/users', { username: 'reader', permission: 1 })
	const title = 'Realtime comment editor'
	const task = await owner.json(projectPath + '/tasks', { title })
	const detail = '/tasks/' + task.id
	const original = 'Original text on both tabs'
	const local = 'My unsent revised comment'
	const remote = 'The other tab changed this comment'
	const mention = 'New mention while editing a draft'
	const created = await reader.json(detail + '/comments', { comment: `<p>${original}</p>` })
	const path = `${detail}/comments/${created.id}`
	const discussion = legacy ? page.locator('.comments') : page.getByRole('region', { name: 'Discussion' })
	const row = discussion.locator(legacy ? `#comment-${created.id}` : `[data-comment="${created.id}"]`)
	await reader.visit(detail, page.getByText(title, { exact: true }).first())
	await reader.ready()
	await expect(row.getByText(original, { exact: true })).toBeVisible()
	const writes = []
	page.on('response', (response) => {
		const method = response.request().method()
		if (pathOf(response) === path && ['POST', 'PUT', 'PATCH'].includes(method)) writes.push(response.status())
	})
	const stored = async () => {
		const list = await reader.json(detail + '/comments')
		return list.items.find((comment) => comment.id === created.id).comment
	}
	const edit = legacy ? button(row, 'Edit') : button(row, 'Edit comment')
	const editor = legacy
		? row.locator('.tiptap[contenteditable="true"]')
		: discussion.getByRole('textbox', { name: 'Comment text' })
	const save = legacy ? button(row, 'Save') : button(discussion, 'Save comment')

	step('incoming-notification-while-local-comment-draft-is-dirty')
	await edit.click()
	await editor.fill(local)
	await otherTab.json(path, { comment: `<p>${remote}</p>` }, 'PUT')
	assert.match(await stored(), new RegExp(remote))
	await owner.json(detail + '/comments', {
		comment: `<p>${mention} <mention-user data-id="reader">@reader</mention-user></p>`,
	})
	await expect(discussion.getByText(mention, { exact: false }).first()).toBeVisible()
	await expect(editor).toContainText(local)
	assert.deepEqual(writes, [])
	await reader.samePage()

	step('save-a-draft-whose-server-comment-changed')
	await save.click()
	await expect.poll(() => writes.length).toBe(1)
	if (legacy) {
		assert.equal(writes[0], 200)
		assert.match(await stored(), new RegExp(local))
		log(
			'An incoming mention retained the local draft. The explicit .81 save updated the changed comment with one unguarded write.',
		)
		return
	}
	assert.ok([409, 422].includes(writes[0]))
	await expect(discussion.getByText('This comment changed. Review the saved version first.')).toBeVisible()
	await expect(editor).toContainText(local)
	await expect(discussion.getByText(remote, { exact: true }).first()).toBeVisible()
	assert.match(await stored(), new RegExp(remote))
	assert.equal(writes.length, 1)
	await reader.shot('comment-conflict-390')
	page.once('dialog', (confirmation) => confirmation.dismiss())
	await save.click()
	assert.equal(writes.length, 1)
	page.once('dialog', (confirmation) => confirmation.accept())
	await save.click()
	await expect.poll(() => writes).toEqual([writes[0], 200])
	assert.match(await stored(), new RegExp(local))
	await reader.samePage()
	log(
		`One stale write returned ${writes[0]}; the saved version and local draft stayed visible. Dismissing wrote nothing, and explicit confirmation saved once.`,
	)
})
