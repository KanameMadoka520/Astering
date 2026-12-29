import assert from 'node:assert/strict'

const button = (parent, name) => parent.getByRole('button', { name, exact: true })

export async function taskLabelReceipts(ctx) {
	const { actor, project, openPage, taskPath, legacy, version, base, expect } = ctx
	for (const width of [1440, 390]) {
		const owner = await actor(width, 'reader')
		const { p, press, shot, create, read, send } = owner
		try {
			const { path, view } = await project(owner, 'Task label receipts ' + width)
			const item = await create(path + '/tasks', { title: 'Target with label ' + width })
			const neighbor = await create(path + '/tasks', { title: 'Unchanged adjacent task ' + width })
			const label = await create('/labels', { title: 'Follow-up tag ' + width, hex_color: 'a43b91' })
			const marker = await create('/labels', { title: 'Independent tag ' + width, hex_color: '7dae3a' })
			await send(taskPath(neighbor) + '/labels', { method: 'POST', status: [200, 201], data: { label_id: marker.id } })
			const boardPath = view('kanban')
			const card = (task) => legacy
				? p.locator('.bucket .task').filter({ hasText: task.title })
				: p.getByRole('article', { name: task.title, exact: true })
			const detail = legacy ? p.locator('.task-view') : p.getByRole('dialog', { name: 'Task details', exact: true })
			const heading = detail.getByRole('heading', { name: item.title, exact: true })
			const labelURI = (uri) => new URL(uri).pathname === '/api/v2' + taskPath(item) + '/labels'
			const removeURI = (uri) => new URL(uri).pathname === '/api/v2' + taskPath(item) + '/labels/' + label.id
			const apiLabels = async (target) => (await read(taskPath(target))).labels?.map((row) => row.id) ?? []
			const labelWrites = []
			p.on('request', (request) => {
				if (labelURI(request.url()) && request.method() === 'POST') labelWrites.push(request.postDataJSON().label_id)
				if (removeURI(request.url()) && request.method() === 'DELETE') labelWrites.push('removed')
			})

			await openPage(p, base + boardPath, card(item))
			await expect(card(neighbor)).toContainText(marker.title)
			const origin = await p.evaluate(() => performance.timeOrigin)
			const open = async () => {
				const target = legacy ? card(item) : card(item).locator('[data-open]')
				await press(target)
				await expect(heading).toBeVisible()
			}
			const pick = async () => {
				await press(legacy
					? p.locator('.task-view .action-buttons .button').filter({ hasText: 'Add Labels' })
					: button(p, 'Add label'))
				return legacy
					? p.locator('.task-view .details.labels-list .multiselect input')
					: p.getByRole('searchbox', { name: 'Find labels' })
			}
			const dismiss = async () => {
				await press(legacy
					? width < 500 ? detail.locator('.task-properties .close') : p.locator('dialog[open] .modal-container > .close')
					: button(detail.locator('.inside > header'), 'Close'))
				await expect(detail).toBeHidden()
				await expect(p).toHaveURL(base + boardPath)
			}
			const applied = () => legacy
				? p.locator('.labels-list .input-wrapper span.tag').getByText(label.title, { exact: true })
				: button(p, 'Unlink label ' + label.title)
			let reject = true
			await p.route(labelURI, async (route) => {
				if (route.request().method() !== 'POST' || !reject) return route.fallback()
				reject = false
				await route.fulfill({ status: 500, json: { message: 'Synthetic label write rejection' } })
			})
			await open()
			const input = await pick()
			const choose = async () => {
				if (legacy) {
					await input.fill('')
					await input.pressSequentially(label.title)
				} else await input.fill(label.title)
				const option = legacy
					? p.locator('.labels-list .search-results [role="option"]:not(.is-create-option)').filter({ hasText: label.title })
					: p.locator('.picker .choices').getByRole('button', { name: label.title, exact: true })
				await expect(option).toBeVisible()
				await input.press('ArrowDown')
				await expect(option).toBeFocused()
				await p.keyboard.press('Enter')
			}
			const receipt = (match, method) => p.waitForResponse((response) => match(response.url()) && response.request().method() === method)
			const [failed] = await Promise.all([receipt(labelURI, 'POST'), choose()])
			assert.equal(failed.status(), 500)
			await expect(legacy ? p.locator('.global-notification .vue-notification.error')
				: p.getByRole('alert').filter({ hasText: 'Could not confirm changes' })).toBeVisible()
			await expect(input).toBeFocused()
			await expect(applied()).toHaveCount(0)
			assert.deepEqual(await apiLabels(item), [])
			assert.deepEqual(labelWrites, [label.id])
			await shot('task-label-unapplied-after-rejected-write')

			const [attached] = await Promise.all([receipt(labelURI, 'POST'), choose()])
			assert(attached.ok())
			await expect(applied()).toBeVisible()
			await expect(input).toBeFocused()
			assert.deepEqual(await apiLabels(item), [label.id])
			await dismiss()
			try {
				await expect(card(item)).toContainText(label.title, { timeout: 3500 })
			} catch (error) {
				await shot('confirmed-label-absent-from-original-board-card')
				console.log(version, width, 'confirmed target label is stored but missing from the continuously open board')
				throw error
			}
			await shot('confirmed-label-shown-on-original-board-card')
			await open()
			if (legacy) await applied().hover()
			const unlink = button(p, (legacy ? 'Remove label ' : 'Unlink label ') + label.title)
			const unlinked = receipt(removeURI, 'DELETE')
			await press(unlink)
			assert((await unlinked).ok())
			await expect(applied()).toHaveCount(0)
			await dismiss()
			await expect(card(item)).not.toContainText(label.title)
			await expect(card(neighbor)).toContainText(marker.title)
			assert.deepEqual(await apiLabels(item), [])
			assert.deepEqual(await apiLabels(neighbor), [marker.id])
			assert.deepEqual(labelWrites, [label.id, label.id, 'removed'])
			assert.equal(await p.evaluate(() => performance.timeOrigin), origin)
			await shot('unlinked-label-cleared-on-original-board-card')
			console.log(version, width, '500 rolled back, keyboard retry attached once, verified original board and independent card after real unlink PASS')
		} finally {
			await owner.ctx.close()
		}
	}
}

export async function taskPriorityProgress(ctx) {
	const { actor, project, openPage, taskPath, legacy, version, base, expect } = ctx
	for (const width of [1440, 390]) {
		const owner = await actor(width, 'reader')
		const { p, press, shot, create, read } = owner
		try {
			const { path } = await project(owner, 'Priority and progress ' + width)
			const item = await create(path + '/tasks', { title: 'Update status fields ' + width })
			const endpoint = taskPath(item)
			const heading = (page) => page.getByRole('heading', { name: item.title, exact: true })
			const legacyAction = (title) => button(p.locator('.task-view .action-buttons'), title)
			const select = (name) => p.locator('.task-view .columns.details .column').filter({ hasText: name }).locator('select')
			const dialog = p.getByRole('dialog', { name: 'Edit task', exact: true })
			const show = async (label) => {
				if (legacy) await press(legacyAction('Set ' + label))
				else await press(button(p, 'Edit task'))
				return legacy ? select(label) : label === 'Priority'
					? dialog.getByRole('combobox', { name: 'Priority', exact: true })
					: dialog.getByRole('spinbutton', { name: 'Progress (%)', exact: true })
			}
			const writes = []
			const match = (request) => new URL(request.url()).pathname === '/api/v2' + endpoint
				&& ['POST', 'PATCH'].includes(request.method())
			p.on('request', (request) => { if (match(request)) writes.push(request.postDataJSON()) })
			const saving = () => p.waitForResponse((response) => match(response.request()))
			await openPage(p, base + endpoint, heading(p))
			await expect(heading(p)).toBeVisible()
			const original = await read(endpoint)
			assert.equal(original.priority ?? 0, 0)
			assert.equal(original.percent_done ?? 0, 0)
			const priority = await show('Priority')
			const committedPriority = saving()
			await priority.selectOption('4')
			if (!legacy) await press(button(dialog, 'Save'))
			assert((await committedPriority).ok())
			await expect.poll(async () => (await read(endpoint)).priority).toBe(4)
			assert.equal((await read(endpoint)).percent_done ?? 0, 0)

			const progress = await show('Progress')
			const committedProgress = saving()
			if (legacy) await progress.selectOption('0.5')
			else {
				await progress.fill('50')
				await press(button(dialog, 'Save'))
			}
			assert((await committedProgress).ok())
			await expect.poll(async () => (await read(endpoint)).percent_done).toBe(0.5)
			assert.equal((await read(endpoint)).priority, 4)
			await p.reload()
			await expect(heading(p)).toBeVisible()
			if (legacy) {
				await expect(select('Priority')).toHaveValue('4')
				await expect(select('Progress')).toHaveValue('0.5')
			} else {
				await expect(await show('Progress')).toHaveValue('50')
				await expect(dialog.getByRole('combobox', { name: 'Priority', exact: true })).toHaveValue('4')
			}
			assert.equal(writes.length, 2)
			await shot('saved-priority-and-progress-reloaded')

			await create(path + '/users', { username: 'editor', permission: 0 })
			const viewer = await actor(width, 'editor')
			try {
				await openPage(viewer.p, base + endpoint, heading(viewer.p))
				await expect(heading(viewer.p)).toBeVisible()
				await viewer.send(endpoint, { method: 'PATCH', status: 403,
					data: [{ op: 'replace', path: '/percent_done', value: 0.75 }],
				})
				if (!legacy) await expect(button(viewer.p, 'Edit task')).toHaveCount(0)
				assert.equal((await read(endpoint)).percent_done, 0.5)
			} finally {
				await viewer.ctx.close()
			}
			console.log(version, width, 'urgent and 50 percent stored with one distinct write each, real read-only denial and reload PASS')
		} finally {
			await owner.ctx.close()
		}
	}
}
