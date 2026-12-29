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

export async function descriptionAdjacent(ctx) {
	const { actor, project, openPage, taskPath, legacy, version, base, expect } = ctx
	assert(!legacy, 'The old detail had no adjacent card navigation buttons')
	for (const width of [390, 1440]) {
		const owner = await actor(width, 'reader')
		const { p, press, shot, create, read } = owner
		try {
			const { path, view } = await project(owner, 'Adjacent task editing ' + width)
			const boardPath = base + view('kanban')
			const before = 'The confirmed task description'
			const draft = 'Retain the original edited card'
			const onlineDraft = 'Save before visiting the adjacent card'
			const items = new Map()
			for (const suffix of ['A', 'B']) {
				const task = await create(path + '/tasks', { title: 'Board description ' + suffix, description: before })
				items.set(task.id, task)
			}
			const cards = p.locator('[data-board] [data-card] [data-open]')
			await openPage(p, boardPath, cards.first())
			await expect(cards).toHaveCount(2)
			const task = items.get(Number(await cards.first().getAttribute('data-open')))
			const neighbor = items.get(Number(await cards.last().getAttribute('data-open')))
			const ownCard = button(p, task.title)
			const adjacentCard = button(p, neighbor.title)
			const dialog = p.getByRole('dialog', { name: 'Task details', exact: true })
			const region = dialog.getByRole('region', { name: 'Description', exact: true })
			const edit = button(region, 'Edit description')
			const editor = region.getByRole('textbox', { name: 'Task description', exact: true })
			const close = button(dialog.locator('.inside > header'), 'Close')
			const next = button(dialog, 'Next task')
			const previous = button(dialog, 'Previous task')
			const showNavigation = () => dialog.locator('.inside > .content').evaluate((node) => (node.scrollTop = 0))
			const activeTask = () => new URL(p.url()).searchParams.get('task')
			const route = (url) => new URL(url).pathname === '/api/v2' + taskPath(task)
			const posts = []
			p.on('request', (request) => {
				if (route(request.url()) && request.method() === 'PATCH') posts.push(request.postDataJSON())
			})
			const opened = () => expect.poll(activeTask).toBe(String(task.id))

			await press(ownCard)
			await expect(next).toBeVisible()
			await press(edit)
			await expect(editor).toBeVisible()
			await editor.fill(draft)
			await expect(editor).toHaveText(draft)
			await p.route(route, async (intercept) => {
				if (intercept.request().method() !== 'PATCH') return intercept.fallback()
				await intercept.fulfill({ status: 503, json: { message: 'Rejected before the real server' } })
			})
			await press(button(region, 'Save description'))
			await expect(region.getByRole('alert')).toContainText('Save unconfirmed')
			await p.unroute(route)
			let promptType
			p.once('dialog', async (prompt) => {
				promptType = prompt.type()
				await prompt.dismiss()
			})
			await showNavigation()
			await press(next)
			await expect.poll(() => promptType, { timeout: 3500 }).toBe('confirm')
			await opened()
			await expect(editor).toHaveText(draft)
			assert.equal(posts.length, 1)
			assert.equal((await read(taskPath(task))).description, before)
			await shot('adjacent-rejected-save-keeps-current-card')
			await press(button(region, 'Save description'))
			await expect(region.getByText('Saved', { exact: true })).toBeVisible()
			await press(close)
			await expect(dialog).toBeHidden()
			const focus = await expect(ownCard).toBeFocused({ timeout: 2500 }).then(() => true, () => false)
			await shot(focus ? 'adjacent-cancel-returned-to-origin' : 'adjacent-cancel-returned-to-neighbor')
			assert(focus, 'Cancelling Next must keep the original card as the return target')
			assert.equal(posts.length, 2)

			await press(ownCard)
			await press(edit)
			await editor.fill(onlineDraft)
			await editor.dispatchEvent('compositionstart', { data: '近' })
			await showNavigation()
			await press(next)
			await opened()
			await expect(editor).toHaveText(onlineDraft)
			assert.equal(posts.length, 2)
			await editor.dispatchEvent('compositionend', { data: '' })
			const sent = Promise.withResolvers()
			const release = Promise.withResolvers()
			await p.route(route, async (intercept) => {
				if (intercept.request().method() !== 'PATCH') return intercept.fallback()
				sent.resolve()
				await release.promise
				return intercept.continue()
			})
			const receipt = p.waitForResponse((response) => route(response.url()) && response.request().method() === 'PATCH')
			await press(next)
			await Promise.race([sent.promise, receipt.then(() => assert.fail('Expected a pending save'))])
			try {
				await expect(next).toHaveAttribute('aria-busy', 'true')
				await expect(previous).toHaveAttribute('aria-disabled', 'true')
				await expect(close).toHaveAttribute('aria-disabled', 'true')
				const hit = await next.boundingBox()
				const x = hit.x + hit.width / 2, y = hit.y + hit.height / 2
				if (width < 500) await p.touchscreen.tap(x, y)
				else await p.mouse.click(x, y)
				await opened()
				assert.equal(posts.length, 3)
			} finally {
				release.resolve()
			}
			assert((await receipt).ok())
			await expect.poll(activeTask).toBe(String(neighbor.id))
			await expect(dialog.getByRole('heading', { name: neighbor.title, exact: true })).toBeVisible()
			assert.match((await read(taskPath(task))).description, new RegExp(onlineDraft))
			assert.equal((await read(taskPath(neighbor))).description, before)
			await shot('adjacent-after-current-body-saved')
			await expect(next).toHaveAttribute('aria-disabled', 'true')
			await press(previous)
			await opened()
			await expect(dialog.getByRole('heading', { name: task.title, exact: true })).toBeVisible()
			await expect(previous).toHaveAttribute('aria-disabled', 'true')
			await press(next)
			await expect.poll(activeTask).toBe(String(neighbor.id))
			await press(close)
			await expect(dialog).toBeHidden()
			await expect(adjacentCard).toBeFocused()
			assert.equal(posts.length, 3)
			console.log(version, width, 'cancelled navigation keeps the return card, one real save switches, IME and both ordering boundaries respected PASS')

			if (width !== 390) continue
			await p.unroute(route)
			const peer = await owner.ctx.newPage()
			await peer.goto(boardPath)
			await expect(button(peer, 'Account and display')).toBeVisible()
			await press(ownCard)
			await press(edit)
			const lastDraft = 'Already stored when the other tab signs out'
			await editor.fill(lastDraft)
			const accepted = Promise.withResolvers()
			const deliver = Promise.withResolvers()
			const delivered = Promise.withResolvers()
			await p.route(route, async (intercept) => {
				if (intercept.request().method() !== 'PATCH') return intercept.fallback()
				try {
					const response = await intercept.fetch()
					accepted.resolve(response.status())
					await deliver.promise
					// Signing out can abort the originating fetch before the real receipt is delivered.
					await intercept.fulfill({ response }).catch(() => {})
				} catch (error) {
					accepted.reject(error)
				} finally {
					delivered.resolve()
				}
			})
			const readsAfterNext = []
			p.on('request', (request) => {
				if (request.method() === 'GET' && new URL(request.url()).pathname === '/api/v2' + taskPath(neighbor))
					readsAfterNext.push(request)
			})
			await showNavigation()
			await press(next)
			try {
				await expect(next).toHaveAttribute('aria-busy', 'true')
				assert.equal(await accepted.promise, 200)
				const account = button(peer, 'Account and display')
				await account.tap()
				await button(peer, 'Sign out').tap()
				await expect(peer.locator('#password')).toBeVisible()
				await expect(p.locator('#password')).toBeVisible()
				await expect(dialog).toHaveCount(0)
			} finally {
				deliver.resolve()
			}
			const signedOutAddress = p.url()
			await delivered.promise
			await expect(p.locator('#password')).toBeVisible()
			await expect(p).toHaveURL(signedOutAddress)
			await expect(dialog).toHaveCount(0)
			assert.equal(readsAfterNext.length, 0)
			assert.equal(posts.length, 4)
			await shot('adjacent-late-receipt-after-sign-out')
			const confirmed = await actor(390, 'reader')
			try {
				assert.match((await confirmed.read(taskPath(task))).description, new RegExp(lastDraft))
				assert.equal((await confirmed.read(taskPath(neighbor))).description, before)
			} finally {
				await confirmed.ctx.close()
			}
			console.log(version, width, 'sign out in another tab stops a late real save receipt from opening the neighbor PASS')
		} finally {
			await owner.ctx.close()
		}
	}
}
