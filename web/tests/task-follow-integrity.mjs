import assert from 'node:assert/strict'

const button = (scope, name) => scope.getByRole('button', { name, exact: true })

export async function assigneePersistence({ actor, project, openPage, taskPath, taskChange, legacy, version, base, expect }) {
	const owner = await actor(390, 'reader')
	const kept = await actor(390, 'mapper')
	const removed = await actor(390, 'visitor')
	const { p, read, create, press, shot } = owner
	try {
		const keep = await kept.read('/user')
		const remove = await removed.read('/user')
		const { path } = await project(owner, 'Assignment while editing task properties')
		for (const person of [keep, remove])
			await create(path + '/users', { username: person.username, permission: 0 })
		const item = await create(path + '/tasks', { title: 'Keep other assignments intact' })
		const route = taskPath(item)
		await create(route + '/assignees', { user_id: remove.id })
		const writes = []
		p.on('request', (request) => {
			const path = new URL(request.url()).pathname
			if ((path === '/api/v2' + route || path.startsWith('/api/v2' + route + '/assignees')) && request.method() !== 'GET')
				writes.push(request.method())
		})
		const personName = (person) => legacy
			? 'Remove ' + person.username + ' as assignee'
			: 'Unassign ' + (person.name || person.username)
		const unassign = (person) => button(p, personName(person))
		await openPage(p, base + route, unassign(remove))
		await expect(unassign(remove)).toBeVisible()
		const search = legacy ? p.locator('.task-view .assignees .multiselect input')
			: p.getByRole('searchbox', { name: 'Search project members', exact: true })
		if (!legacy) await press(button(p, 'Assign people'))
		await press(search)
		await search.pressSequentially(keep.username, { delay: 20 })
		const result = p.locator(legacy ? '.assignees .search-result-button' : '.assignment .picker .person')
			.filter({ hasText: keep.username }).first()
		const assigning = taskChange(p, route + '/assignees', 'POST')
		await press(result)
		assert.equal((await assigning).status(), 201)
		await expect(unassign(keep)).toBeVisible()
		if (!legacy) await press(p.locator('.assignment').getByRole('button', { name: 'Close', exact: true }))
		const removal = taskChange(p, route + '/assignees/' + remove.id, 'DELETE')
		await press(unassign(remove))
		assert.equal((await removal).status(), 204)
		await expect(unassign(remove)).toHaveCount(0)
		const change = taskChange(p, route)
		if (legacy) {
			await press(p.locator('.task-view .action-buttons .button').filter({ hasText: 'Set Priority' }))
			const priority = p.locator('.task-view .columns.details .column').filter({ hasText: 'Priority' }).locator('select')
			await priority.selectOption('4')
		} else {
			await press(button(p, 'Edit task'))
			const edit = p.getByRole('dialog', { name: 'Edit task', exact: true })
			await edit.getByRole('combobox', { name: 'Priority', exact: true }).selectOption('4')
			await press(button(edit, 'Save'))
		}
		assert.equal((await change).status(), 200)
		const stored = await read(route)
		assert.equal(stored.priority, 4)
		assert.deepEqual(stored.assignees.map(({ id }) => id), [keep.id])
		await openPage(p, base + route, unassign(keep))
		await expect(unassign(keep)).toBeVisible()
		await expect(unassign(remove)).toHaveCount(0)
		assert.deepEqual(writes, ['POST', 'DELETE', 'PATCH'])
		await shot('task-priority-with-retained-assignment')
		console.log(version, '390 assignment, one removal, priority save, independent read and reload PASS')
	} finally {
		await Promise.all([owner.ctx.close(), kept.ctx.close(), removed.ctx.close()])
	}
}

export async function legacyChecklist({ actor, project, openPage, taskPath, taskChange, legacy, version, base, expect }) {
	for (const width of [1440, 390]) {
		const owner = await actor(width, 'reader')
		const { p, read, create, press, shot } = owner
		const names = ['Check the source', 'Check the destination', 'Check the handoff']
		const html = '<ul data-type="taskList">' + names.map((name) =>
			'<li data-type="taskItem" data-checked="false"><label><input type="checkbox"><span></span></label>' +
			'<div><p>' + name + '</p></div></li>',
		).join('') + '</ul>'
		try {
			const { path } = await project(owner, 'Read an earlier checklist ' + width)
			const item = await create(path + '/tasks', { title: 'Check one entry in the older checklist', description: html })
			const route = taskPath(item)
			let writes = 0
			p.on('request', (request) => {
				if (new URL(request.url()).pathname === '/api/v2' + route && request.method() !== 'GET') writes++
			})
			const list = p.locator(legacy ? '.task-view .details.content.description .tiptap__editor' : '.task-body')
			const entries = list.getByRole('checkbox')
			const persisted = (description) => p.evaluate((html) => {
				const template = document.createElement('template')
				template.innerHTML = html
				return [...template.content.querySelectorAll('li[data-type="taskItem"]')].map((row) => ({
					id: row.dataset.taskId, checked: row.dataset.checked, text: row.textContent.trim(),
				}))
			}, description)
			await openPage(p, base + route, entries.first())
			await expect(entries).toHaveCount(3)
			assert.equal((await read(route)).description, item.description)
			assert.ok(!item.description.includes('data-task-id'), 'the older input must start without item IDs')
			const saved = taskChange(p, route)
			await press(entries.nth(1))
			assert.equal((await saved).status(), 200)
			await expect(entries.nth(0)).not.toBeChecked()
			await expect(entries.nth(1)).toBeChecked()
			await expect(entries.nth(2)).not.toBeChecked()
			const stored = await read(route)
			const rows = await persisted(stored.description)
			assert.deepEqual(rows.map(({ text }) => text), names)
			assert.deepEqual(rows.map(({ checked }) => checked), ['false', 'true', 'false'])
			await openPage(p, base + route, entries.first())
			await expect(entries.nth(1)).toBeChecked()
			await shot('task-old-checklist-single-checked')
			assert.ok(rows.every(({ id }) => !!id), 'legacy checklist IDs are still missing after the first real write')
			assert.equal(new Set(rows.map(({ id }) => id)).size, rows.length)
			const second = taskChange(p, route)
			await press(entries.nth(2))
			assert.equal((await second).status(), 200)
			const followUp = await persisted((await read(route)).description)
			assert.deepEqual(followUp, rows.map((row, index) => index === 2 ? { ...row, checked: 'true' } : row))
			assert.equal(writes, 2)
			console.log(version, width, 'old checklist unique IDs, one checked row persisted through reload, IDs stable on follow-up PASS')
		} finally {
			await owner.ctx.close()
		}
	}
}

export async function leaveDeletedDraft({ actor, project, openPage, taskPath, legacy, version, base, expect }) {
	const owner = await actor(1440, 'reader')
	const other = await actor(1440, 'mapper')
	const { p, send, create, press, shot } = owner
	try {
		const { path } = await project(owner, 'Return after a task disappeared')
		const { username } = await other.read('/user')
		await create(path + '/users', { username, permission: 2 })
		const item = await create(path + '/tasks', { title: 'Deleted elsewhere', description: '<p>Saved description</p>' })
		const sibling = await create(path + '/tasks', { title: 'This task still belongs to this project' })
		const route = taskPath(item)
		const detail = legacy ? p.locator('.task-view') : p.getByRole('dialog', { name: 'Task details', exact: true })
		const edit = legacy ? detail.locator('.details.content.description .tiptap button.done-edit') : button(detail, 'Edit description')
		await openPage(p, base + route, edit)
		await press(edit)
		const editor = legacy ? detail.locator('.details.content.description .ProseMirror[contenteditable="true"]')
			: detail.getByRole('textbox', { name: 'Task description', exact: true })
		await editor.fill('Local words written before removal')
		await expect(editor).toContainText('Local words written before removal')
		const writes = [], receipts = []
		let denialObserved = false
		p.on('request', (request) => {
			if (new URL(request.url()).pathname === '/api/v2' + route && request.method() !== 'GET')
				writes.push({ method: request.method(), denialObserved })
		})
		p.on('response', (response) => {
			if (new URL(response.url()).pathname !== '/api/v2' + route) return
			if (response.request().method() !== 'GET') receipts.push(response.status())
			else if (response.status() === 404) denialObserved = true
		})
		await other.send(route, { method: 'DELETE', status: 204 })
		await send(route, { status: 404 })
		const prompts = []
		p.on('dialog', async (dialog) => {
			prompts.push(dialog.type())
			await dialog.dismiss()
		})
		if (legacy) {
			await press(p.locator('li[data-project-id="' + path.split('/').at(-1) + '"] a.list-menu-link').first())
		} else {
			const checked = p.waitForResponse((response) =>
				new URL(response.url()).pathname === '/api/v2' + route &&
				response.request().method() === 'GET' && response.status() === 404,
			)
			// Simulate returning to this headless tab. The browser performs the
			// real authenticated read on the still-mounted task detail.
			await p.evaluate(() => document.dispatchEvent(new Event('visibilitychange')))
			await checked
			const back = button(p, 'Back to board')
			await expect(back).toBeVisible()
			await expect(detail).toHaveCount(0)
			await expect(p.getByText('Local words written before removal', { exact: true })).toHaveCount(0)
			await press(back)
		}
		await expect(p).toHaveURL(new RegExp(path + '/[0-9]+$'))
		await expect(detail).toHaveCount(0)
		await expect(p.getByText(sibling.title, { exact: true }).first()).toBeVisible()
		await expect(p.getByText(item.title, { exact: true })).toHaveCount(0)
		assert.deepEqual(prompts, [])
		if (!legacy) {
			assert.equal(denialObserved, true)
			assert(writes.length <= 1 && writes.every((write) => write.method === 'PATCH' && !write.denialObserved),
				'no write may start after the page sees the denial')
			await expect.poll(() => receipts.length).toBe(writes.length)
			assert(receipts.every((status) => status === 403 || status === 404), 'the server must reject any in-flight auto-save')
		}
		await send(route, { status: 404 })
		await shot('task-draft-left-after-delete')
		console.log(version, '1440 real deletion elsewhere, draft exits without a prompt, sibling and deleted state verified, browser writes', receipts, 'PASS')
	} finally {
		await Promise.all([owner.ctx.close(), other.ctx.close()])
	}
}
