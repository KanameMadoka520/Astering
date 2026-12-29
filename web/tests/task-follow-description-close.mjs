import assert from 'node:assert/strict'

const button = (parent, name) => parent.getByRole('button', { name, exact: true })

export async function descriptionClose(ctx) {
	const { actor, project, openPage, taskPath, legacy, version, base, expect } = ctx
	const observed = []
	for (const width of [1440, 390]) {
		const owner = await actor(width, 'reader')
		const { p, press, shot, create, read } = owner
		try {
			const { path } = await project(owner, 'Save description before close ' + width)
			const before = 'Existing body at ' + width
			const draft = 'A new body entered just before leaving at ' + width
			const item = await create(path + '/tasks', { title: 'Leave after writing ' + width, description: before })
			const endpoint = taskPath(item)
			const requestMatches = (request) => new URL(request.url()).pathname === '/api/v2' + endpoint
				&& ['POST', 'PATCH'].includes(request.method())
			const posts = []
			p.on('request', (request) => {
				if (requestMatches(request)) posts.push(request.postDataJSON())
			})
			const description = legacy ? p.locator('.task-view .details.content.description')
				: p.getByRole('region', { name: 'Description', exact: true })
			const edit = legacy ? description.locator('.tiptap button.done-edit') : button(description, 'Edit description')
			const editor = legacy ? description.locator('.tiptap__editor .tiptap.ProseMirror')
				: description.getByRole('textbox', { name: 'Task description', exact: true })
			const closer = legacy ? p.locator('.task-view nav.subtitle a').first()
				: button(p.getByRole('dialog', { name: 'Task details', exact: true }).locator('.inside > header'), 'Close')

			await openPage(p, base + endpoint, edit)
			await expect(edit).toBeVisible()
			await press(edit)
			await editor.fill(draft)
			assert.deepEqual(posts, [])
			const receipt = p.waitForResponse((response) =>
				requestMatches(response.request()), { timeout: 10000 }).then((response) => ({ response }), (error) => ({ error }))
			const prompt = new Promise((resolve) => {
				p.once('dialog', async (dialog) => {
					const type = dialog.type()
					await dialog.dismiss()
					resolve({ prompt: type })
				})
			})
			await press(closer)
			const result = await Promise.race([prompt, receipt])
			if (result.error) throw result.error
			if (result.prompt) {
				assert.equal(result.prompt, 'confirm')
				assert.deepEqual(posts, [])
				await expect(editor).toHaveText(draft)
				assert.equal((await read(endpoint)).description, before)
				await shot('description-close-requires-discard-confirmation')
				observed.push(width)
				console.log(version, width, 'explicit close only offers to leave with a draft; zero writes at this point')
				continue
			}
			assert(result.response.ok())
			await expect(description).toBeHidden()
			await expect.poll(() => new URL(p.url()).pathname.startsWith(path + '/')).toBe(true)
			assert.equal(new URL(p.url()).searchParams.has('task'), false)
			assert.match((await read(endpoint)).description, new RegExp(draft))
			assert.equal(posts.length, 1)
			await openPage(p, base + endpoint, edit)
			await expect(description.getByText(draft, { exact: true })).toBeVisible()
			await shot('description-close-lands-and-exact-body-reopens')
			assert.equal(posts.length, 1)
			console.log(version, width, 'explicit close waits for one real write and reopen reads back exact body PASS')
		} finally {
			await owner.ctx.close()
		}
	}
	assert.deepEqual(observed, [], 'explicit close should save a current and editable online description')
}

export async function descriptionCloseGuards(ctx) {
	const { actor, project, openPage, taskPath, legacy, version, base, expect } = ctx
	assert(!legacy)
	const owner = await actor(390, 'reader')
	const { p, press, shot, create, read } = owner
	try {
		const { path, view } = await project(owner, 'Protect a description while closing')
		const before = 'The confirmed description'
		const draft = 'Keep this description if close is not confirmed'
		const task = await create(path + '/tasks', { title: 'Unconfirmed close', description: before })
		const resource = taskPath(task)
		const routeMatches = (uri) => new URL(uri).pathname === '/api/v2' + resource
		const detail = p.getByRole('dialog', { name: 'Task details', exact: true })
		const region = detail.getByRole('region', { name: 'Description', exact: true })
		const edit = button(region, 'Edit description')
		const editor = region.getByRole('textbox', { name: 'Task description', exact: true })
		const close = button(detail.locator('.inside > header'), 'Close')
		const target = base + view('list') + '?task=' + task.id
		await openPage(p, target, edit)
		await press(edit)
		await editor.fill(draft)

		const writes = []
		p.on('request', (request) => {
			if (routeMatches(request.url()) && request.method() === 'PATCH') writes.push(request.postDataJSON())
		})
		const end = Promise.withResolvers()
		let reject = true
		await p.route(routeMatches, async (route) => {
			if (!reject || route.request().method() !== 'PATCH') return route.fallback()
			reject = false
			await end.promise
			return route.fulfill({ status: 503, json: { message: 'Rejected before the real server' } })
		})
		const receipt = () => p.waitForResponse((response) =>
			routeMatches(response.url()) && response.request().method() === 'PATCH')

		await editor.dispatchEvent('compositionstart', { data: '近' })
		await press(close)
		await expect(p).toHaveURL(target)
		await expect(editor).toHaveText(draft)
		assert.deepEqual(writes, [])
		await editor.dispatchEvent('compositionend', { data: '' })
		const rejected = receipt()
		await press(close)
		await expect(close).toHaveAttribute('aria-busy', 'true')
		const hit = await close.boundingBox()
		await p.touchscreen.tap(hit.x + hit.width / 2, hit.y + hit.height / 2)
		await expect.poll(() => writes.length).toBe(1)
		end.resolve()
		assert.equal((await rejected).status(), 503)
		await expect(region.getByRole('alert')).toContainText('Save unconfirmed')
		await expect(editor).toHaveText(draft)
		await expect(p).toHaveURL(target)
		assert.equal((await read(resource)).description, before)
		await shot('failed-close-retains-local-and-server-text')
		await p.waitForTimeout(5300)
		assert.equal(writes.length, 1)

		const saved = receipt()
		await press(button(region, 'Save description'))
		assert((await saved).ok())
		await expect(region.getByText('Saved', { exact: true })).toBeVisible()
		await press(close)
		await expect(p).toHaveURL(base + view('list'))
		assert.match((await read(resource)).description, new RegExp(draft))
		assert.equal(writes.length, 2)

		const offlineTask = await create(path + '/tasks', { title: 'Keep offline edits on close', description: before })
		const offlineRoute = base + view('list') + '?task=' + offlineTask.id
		await openPage(p, offlineRoute, edit)
		await press(edit)
		await expect(editor).toBeVisible()
		let offlineWrites = 0
		p.on('request', (request) => {
			if (new URL(request.url()).pathname === '/api/v2' + taskPath(offlineTask) && request.method() === 'PATCH')
				offlineWrites++
		})
		await owner.ctx.setOffline(true)
		await editor.fill(draft)
		const decline = p.waitForEvent('dialog').then((dialog) => dialog.dismiss())
		await press(close)
		await decline
		await expect(p).toHaveURL(offlineRoute)
		await expect(editor).toHaveText(draft)
		assert.equal(offlineWrites, 0)
		await shot('offline-close-keeps-current-draft')
		await owner.ctx.setOffline(false)
		assert.equal((await read(taskPath(offlineTask))).description, before)
		assert.equal(offlineWrites, 0)
		console.log(version, '390 keeps IME and offline drafts, ignores repeat close, shows rejected save, and never retries until asked PASS')
	} finally {
		await owner.ctx.close()
	}
}
