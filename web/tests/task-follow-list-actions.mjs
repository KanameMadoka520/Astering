import assert from 'node:assert/strict'

const button = (parent, name) => parent.getByRole('button', { name, exact: true })
const apiPath = (resource) => '/api/v2' + resource

export async function listActions(ctx) {
	const { actor, project, openPage, taskPath, legacy, version, base, expect } = ctx
	for (const width of [1440, 390]) {
		const owner = await actor(width, 'reader')
		const { p, press, shot, create, read } = owner
		try {
			const { path, view } = await project(owner, 'List actions ' + width)
			const list = view('list')
			const oldInput = p.locator('.list-view .add-task-textarea')
			const addButton = button(p, 'New task')
			const drawer = p.getByRole('dialog', { name: 'New task', exact: true })
			const listTitle = p.locator(legacy ? '.list-view .tasks .tasktext .task-link' : '[data-view="list"] li[data-row] [data-open]')
			const createdPath = apiPath(path + '/tasks' + (legacy ? '/bulk' : ''))
			const writes = []
			p.on('request', (request) => {
				const uri = new URL(request.url()).pathname
				if ((uri === createdPath || /^\/api\/v2\/tasks\/\d+$/.test(uri)) && request.method() !== 'GET')
					writes.push({ uri, method: request.method() })
			})
			const receipt = (uri, methods) => p.waitForResponse((response) =>
				new URL(response.url()).pathname === uri && methods.includes(response.request().method()))

			await openPage(p, base + list, legacy ? oldInput : addButton)
			await expect(listTitle).toHaveCount(0)
			const clock = await p.evaluate(() => performance.timeOrigin)
			const add = async (name) => {
				if (!legacy) await press(addButton)
				await (legacy ? oldInput : drawer.getByRole('textbox', { name: /^Task title\b/ })).fill(name)
				const saved = receipt(createdPath, ['POST'])
				await press(legacy ? button(p.locator('.list-view__add-task'), 'Add') : button(drawer, 'New task'))
				const response = await saved
				assert.equal(response.status(), 201)
				const body = await response.json()
				const item = legacy ? body.tasks[0] : body
				await expect(listTitle.first()).toHaveText(name)
				assert.equal((await read(taskPath(item))).title, name)
				return item
			}
			const independent = await add('First list task ' + width)
			const task = await add('Next task belongs on top ' + width)
			await expect(listTitle).toHaveText([task.title, independent.title])
			const row = (item) => legacy
				? p.locator('.list-view .tasks .task').filter({ hasText: item.title })
				: p.locator('[data-view="list"] [data-row="' + item.id + '"]')
			const done = legacy ? row(task).locator('.fancy-checkbox') : button(row(task), 'Mark complete')
			const doneReceipt = receipt(apiPath(taskPath(task)), ['POST', 'PATCH'])
			await press(done)
			assert((await doneReceipt).ok())
			await expect.poll(async () => (await read(taskPath(task))).done).toBe(true)
			assert.equal((await read(taskPath(independent))).done, false)
			console.log(version, width, 'empty and existing lists create at the top; mark-complete writes only the intended task PASS')
			assert.deepEqual(writes.map(({ uri }) => uri), [createdPath, createdPath, apiPath(taskPath(task))])

			const star = legacy ? row(independent).locator('.favorite') : button(row(independent), 'Favorite task')
			if (!(await star.count())) await shot('list-row-missing-favorite')
			await expect(star).toBeVisible()
			await expect(star).toBeEnabled()
			const favoriteReceipt = receipt(apiPath(taskPath(independent)), ['PATCH'])
			if (width === 1440) {
				await star.focus()
				await star.press('Enter')
			} else await press(star)
			assert((await favoriteReceipt).ok())
			await expect.poll(async () => (await read(taskPath(independent))).is_favorite).toBe(true)
			await expect(p).toHaveURL(base + list)
			assert.equal(await p.evaluate(() => performance.timeOrigin), clock)
			await shot('list-favorite-toggled-in-place')
			const starred = legacy ? p.locator('.menu-container').getByRole('link', { name: 'Favorites', exact: true })
				: p.getByRole('link', { name: 'Starred', exact: true })
			if (width < 500 && !(await starred.isVisible()))
				await press(legacy ? p.locator('.menu-show-button') : button(p, 'Open navigation'))
			await press(starred)
			await expect(legacy ? p.locator('.list-view .tasks').getByText(independent.title, { exact: true })
				: p.locator('[data-view="list"] [data-open="' + independent.id + '"]')).toBeVisible()
			assert.deepEqual(writes.map(({ uri }) => uri), [createdPath, createdPath, apiPath(taskPath(task)), apiPath(taskPath(independent))])
			await shot('exact-favorite-in-starred-tasks')
			console.log(version, width, 'favorite from the task row persists and appears in starred tasks without opening task detail PASS')
		} finally {
			await owner.ctx.close()
		}
	}
}

export async function listFavoriteAccess(ctx) {
	const { actor, project, openPage, taskPath, legacy, version, base, expect } = ctx
	assert(!legacy)
	for (const width of [320, 390]) await exercise(width)

	async function exercise(width) {
		const owner = await actor(width, 'reader')
		const viewer = await actor(width, 'editor')
		const { p, press, shot, create, read } = owner
		try {
			const { path, view } = await project(owner, 'Favorite write boundary')
			const task = await create(path + '/tasks', { title: 'Star this only after confirmation' })
			const adjacent = await create(path + '/tasks', { title: 'Leave my favorite alone' })
			const target = apiPath(taskPath(task))
			const matches = (url) => new URL(url).pathname === target
			const star = (page, item) => button(page.locator('[data-row="' + item.id + '"]'), 'Favorite task')
			const state = star(p, task)
			const requests = []
			const reply = (page) => page.waitForResponse((response) => matches(response.url()) && response.request().method() === 'PATCH')
			await owner.create(path + '/users', { username: 'editor', permission: 0 })
			await openPage(viewer.p, base + view('list'), viewer.p.locator('[data-open="' + task.id + '"]'))
			await expect(star(viewer.p, task)).toHaveCount(0)
			await viewer.send(taskPath(task), {
				method: 'PATCH', status: 403, data: [{ op: 'replace', path: '/is_favorite', value: true }],
			})
			await openPage(p, base + view('list'), state)
			await expect(state).toHaveAttribute('aria-pressed', 'false')
			await press(button(p, 'Group by parent'))
			const reorder = button(p.locator('[data-row="' + task.id + '"]'), 'Reorder')
			await expect(reorder).toBeVisible()
			const starTarget = await state.boundingBox()
			const reorderTarget = await reorder.boundingBox()
			assert.ok(starTarget.height >= 44 && reorderTarget.height >= 44)
			assert.ok(starTarget.x + starTarget.width <= reorderTarget.x && reorderTarget.x + reorderTarget.width <= width)
			assert.ok(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
			p.on('request', (request) => {
				if (matches(request.url()) && request.method() === 'PATCH') requests.push(request.postDataJSON())
			})
			let reject = true
			let hold
			const delayed = new Promise((resolve) => (hold = resolve))
			await p.route(matches, async (route) => {
				if (route.request().method() !== 'PATCH') return route.fallback()
				if (!reject) return route.fallback()
				reject = false
				await delayed
				return route.fulfill({ status: 503, json: { message: 'Synthetic rejection before dispatch' } })
			})
			const failure = reply(p)
			await press(state)
			await expect(state).toBeDisabled()
			await expect(state).toHaveAttribute('aria-pressed', 'false')
			await p.touchscreen.tap(starTarget.x + starTarget.width / 2, starTarget.y + starTarget.height / 2)
			assert.equal(requests.length, 1)
			hold()
			assert.equal((await failure).status(), 503)
			await expect(p.locator('[data-row="' + task.id + '"] [role="alert"]')).toBeVisible()
			await expect(state).toBeEnabled()
			assert.equal(!!(await read(taskPath(task))).is_favorite, false)
			const saved = reply(p)
			await press(state)
			assert((await saved).ok())
			await expect(state).toHaveAttribute('aria-pressed', 'true')
			await expect(star(p, adjacent)).toHaveAttribute('aria-pressed', 'false')
			await expect.poll(async () => (await read(taskPath(task))).is_favorite).toBe(true)
			const removed = reply(p)
			await press(state)
			assert((await removed).ok())
			await expect(state).toHaveAttribute('aria-pressed', 'false')
			assert.equal(!!(await read(taskPath(task))).is_favorite, false)
			assert.equal(requests.length, 3)
			await shot('list-favorite-confirmed-and-removed')
			console.log(version, width, 'favorite beside reorder: read-only denial, repeat tap prevented, 503 preserves state, explicit retry and unstar PASS')
		} finally {
			await Promise.all([owner.ctx.close(), viewer.ctx.close()])
		}
	}
}
