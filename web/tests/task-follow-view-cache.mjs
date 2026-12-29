import assert from 'node:assert/strict'

const button = (parent, name) => parent.getByRole('button', { name, exact: true })

export async function taskViewCache(ctx) {
	const { actor, project, openPage, taskPath, legacy, version, base, expect } = ctx
	for (const width of [1440, 390]) {
		const owner = await actor(width, 'reader')
		const { p, press, shot, create, read, send } = owner
		try {
			const name = 'View continuity project ' + width
			const { path, view } = await project(owner, name)
			const identifier = width === 1440 ? 'CHAINW' : 'CHAINM'
			await send(path, { method: 'PATCH', data: [{ op: 'replace', path: '/identifier', value: identifier }] })
			const oldTitle = 'Before task rename ' + width
			const newTitle = 'After task rename ' + width
			const body = 'Task content stays through the complete view journey.'
			const item = await create(path + '/tasks', { title: oldTitle, description: body })
			const neighbor = await create(path + '/tasks', { title: 'Independent card ' + width })
			const endpoint = taskPath(item)
			const writes = []
			const matches = (request) => new URL(request.url()).pathname === '/api/v2' + endpoint
			const receipt = (methods) => p.waitForResponse((response) =>
				matches(response.request()) && methods.includes(response.request().method()))
			p.on('request', (request) => {
				if (matches(request) && request.method() !== 'GET') writes.push(request.method())
			})
			const detail = legacy ? p.locator('.task-view') : p.getByRole('dialog', { name: 'Task details', exact: true })
			const heading = (title) => detail.getByRole('heading', { name: title, exact: true })
			const opened = (kind, task) => {
				if (legacy) {
					if (kind === 'kanban') return p.locator('.kanban .bucket .tasks .task').filter({ hasText: task.title })
					return p.locator(kind === 'table' ? 'tbody tr' : '.list-view .tasks .task')
						.getByRole('link', { name: task.title, exact: true })
				}
				if (kind === 'table') return p.locator('tr[data-row="' + task.id + '"]')
					.getByRole('button', { name: task.title, exact: true })
				return p.locator('[data-open="' + task.id + '"]').filter({ hasText: task.title })
			}
			const closeDetail = async (kind) => {
				const closer = legacy
					? kind === 'kanban' && width < 500 ? detail.locator('.task-properties .close')
						: kind === 'kanban' ? p.locator('dialog[open] .modal-container > .close')
							: detail.locator('.back-button')
					: button(detail.locator('.inside > header'), 'Close')
				await press(closer)
				await expect(detail).toBeHidden()
			}
			const switchView = async (kind) => {
				const target = view(kind)
				if (new URL(p.url()).pathname !== target) {
					if (legacy) {
						const inline = p.locator('.switch-view-button[href^="' + target + '"]')
						const menu = p.locator('.switch-view-dropdown-trigger')
						await expect(inline.or(menu).filter({ visible: true })).toHaveCount(1)
						if (await inline.isVisible()) await press(inline)
						else {
							await press(menu)
							await press(p.locator('.switch-view-dropdown .dropdown-item[href^="' + target + '"]'))
						}
					} else await p.getByRole('combobox', { name: 'Project view', exact: true }).selectOption(target.split('/').at(-1))
				}
				await expect.poll(() => new URL(p.url()).pathname).toBe(target)
			}

			await openPage(p, base + endpoint, heading(oldTitle))
			await expect(heading(oldTitle)).toBeVisible()
			const origin = await p.evaluate(() => performance.timeOrigin)
			await expect(detail.locator(legacy ? '.heading .task-id' : '.navigation .id')).toHaveText(identifier + '-' + item.index)
			await expect(detail.getByText(body, { exact: true })).toBeVisible()
			await expect(legacy ? detail.locator('nav.subtitle').getByText(name, { exact: true })
				: p.locator('.ba-project').filter({ hasText: name })).toBeVisible()
			await expect(legacy ? detail.locator('.action-buttons p.created') : detail.locator('[data-task-timestamps]')).toContainText('Created')
			const mark = legacy ? detail.locator('.task-primary-actions .button--mark-done').filter({ hasText: 'Mark task done!' })
				: button(detail, 'Mark complete')
			const completed = receipt(['POST', 'PATCH'])
			await press(mark)
			assert((await completed).ok())
			await expect(legacy ? detail.locator('.heading .is-done') : detail.locator('[data-task-status]'))
				.toHaveText(legacy ? 'Done' : 'Completed')
			await expect(legacy ? detail.locator('.action-buttons p.created') : detail.locator('[data-task-timestamps]'))
				.toContainText(legacy ? 'Done' : 'Completed')
			assert.equal((await read(endpoint)).done, true)
			const undo = legacy ? detail.locator('.task-primary-actions .button--mark-done').filter({ hasText: 'Mark as undone' })
				: button(detail, 'Reopen')
			const reopened = receipt(['POST', 'PATCH'])
			await press(undo)
			assert((await reopened).ok())
			await expect(mark).toBeVisible()
			assert.equal((await read(endpoint)).done, false)

			const renamed = receipt(['POST', 'PATCH'])
			const titleInput = legacy ? detail.locator('h1[contenteditable]') : detail.getByRole('textbox', { name: 'Task title', exact: true })
			if (!legacy) await press(button(detail, 'Rename'))
			await titleInput.fill(newTitle)
			await titleInput.press('Enter')
			assert((await renamed).ok())
			await expect(heading(newTitle)).toBeVisible()
			const current = { ...item, title: newTitle }
			if (legacy) await press(detail.locator('nav.subtitle a').first())
			else await closeDetail('list')
			await switchView('list')
			await expect(opened('list', current)).toBeVisible()
			await expect(opened('list', item)).toHaveCount(0)
			for (const kind of ['list', 'table']) {
				await switchView(kind)
				await press(opened(kind, current))
				await expect(heading(newTitle)).toBeVisible()
				await closeDetail(kind)
				const after = new URL(p.url())
				assert.ok(after.pathname.startsWith(path + '/'))
				if (!legacy) {
					assert.equal(after.pathname, view(kind))
					await expect(p.locator('[data-open="' + item.id + '"]').first()).toBeFocused()
				}
			}
			await switchView('kanban')
			await expect(opened('kanban', current)).toBeVisible()
			await expect(opened('kanban', item)).toHaveCount(0)
			assert.equal(await p.evaluate(() => performance.timeOrigin), origin)
			assert.equal((await read(endpoint)).title, newTitle)
			await shot('task-renamed-name-in-original-document')
			await p.reload()
			await expect(opened('kanban', current)).toBeVisible()
			const boardTime = await p.evaluate(() => performance.timeOrigin)
			await press(opened('kanban', current))
			await expect(heading(newTitle)).toBeVisible()
			if (legacy && width === 1440) await expect(detail.locator('.back-button')).toBeHidden()
			await closeDetail('kanban')
			await expect(p).toHaveURL(base + view('kanban'))
			await press(opened('kanban', current))
			await press(legacy ? button(detail.locator('.action-buttons'), 'Delete') : button(detail, 'Delete task'))
			const prompt = p.getByRole('dialog', { name: legacy ? 'Delete this task' : 'Delete this task?', exact: true })
			const removed = receipt(['DELETE'])
			await press(button(prompt, 'Delete task'))
			assert.equal((await removed).status(), 204)
			await expect(detail).toBeHidden()
			await switchView('kanban')
			await expect(opened('kanban', current)).toHaveCount(0)
			await expect(opened('kanban', neighbor)).toBeVisible()
			assert.equal(await p.evaluate(() => performance.timeOrigin), boardTime)
			assert.equal((await send(endpoint, { status: 404 })).status(), 404)
			assert.equal((await read(taskPath(neighbor))).title, neighbor.title)
			assert.equal(writes.length, 4)
			await shot('deleted-card-gone-with-neighbor-still-present')
			await p.reload()
			await expect(opened('kanban', neighbor)).toBeVisible()
			await expect(opened('kanban', current)).toHaveCount(0)
			console.log(version, width, 'read exact ID and status, complete and reopen, rename once through list/table/board, close and delete without reload PASS')
		} finally {
			await owner.ctx.close()
		}
	}
}
