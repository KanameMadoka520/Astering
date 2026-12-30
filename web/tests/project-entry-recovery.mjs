import assert from 'node:assert/strict'
import { join } from 'node:path'
import { chromium, firefox, webkit, expect as baseExpect } from '@playwright/test'

const {
	LAB_ORIGIN: base, LAB_DATABASE: database, APP_EVIDENCE: folder, APP_VERSION: version,
	PROJECT_ENTRY_OBSERVE: observe, PROJECT_ENTRY_LIFECYCLE: lifecycle,
	PROJECT_ENTRY_VIEW_RETURN: viewReturn,
	PROJECT_ENTRY_ARCHIVE: archive, PROJECT_ENTRY_CATALOGUE: catalogue,
	SYNTHETIC_LAB_LOGIN: password, BROWSER_PATH: executablePath, ENGINE: engine,
} = process.env
assert.match(base, /^http:\/\/127\.0\.0\.1:[1-9]\d+$/)
assert.match(database, /^rehearsal_[0-9a-f]{12}_b$/)
assert(password && !process.env.DATABASE_URL)
const api = base + '/api/v2'
const legacy = version === 'legacy'
const expect = baseExpect.configure({ timeout: 9000 })
const browser = await { chromium, firefox, webkit }[engine].launch({ executablePath })
const remote = []

async function actor(width, username = 'reader') {
	const phone = width === 390
	const ctx = await browser.newContext({ locale: 'en-US', viewport: { width, height: 844 },
		hasTouch: phone, isMobile: phone && engine !== 'firefox', serviceWorkers: 'block' })
	await ctx.route('**/*', (route) => {
		if (new URL(route.request().url()).origin === base) return route.continue()
		remote.push('outbound browser request')
		return route.abort()
	})
	const login = await ctx.request.post(api + '/login', { data: { username, password } })
	assert.equal(login.status(), 200)
	const { token } = await login.json()
	const send = (path, options = {}) => ctx.request.fetch(api + path, {
		...options, headers: { Authorization: 'Bearer ' + token, ...options.headers },
	})
	const who = await send('/user')
	assert.equal(who.status(), 200)
	const { id } = await who.json()
	await ctx.addInitScript(({ base, token, id }) => {
		localStorage.setItem('API_URL', base)
		localStorage.setItem('token', token)
		for (const suffix of ['auto', 'zh-CN', 'en'])
			localStorage.setItem('astering.ui.person.' + id + '.lang.' + suffix, 'en')
	}, { base, token: legacy ? token : '', id })
	const p = await ctx.newPage()
	p.setDefaultTimeout(9000)
	const press = (node) => phone ? node.tap() : node.click()
	const shot = (name) => p.screenshot({ path: join(folder, name + '-' + width + '.png') })
	return { ctx, p, send, press, shot, id }
}

async function ready(page, url, target) {
	await page.goto(base + url)
	const reload = page.getByRole('button', { name: /^(Reload( this)? page|重新加载)/ })
	await expect(target.or(reload).first()).toBeVisible()
	if (await reload.isVisible()) {
		console.log(version, 'asset recovery requested one reload')
		await reload.click()
	}
	await expect(target).toBeVisible()
}

async function projects(user, title) {
	const result = await user.send('/projects?is_archived=true&per_page=50')
	assert.equal(result.status(), 200)
	const list = await result.json()
	return (Array.isArray(list) ? list : list.items).filter((row) => row.title === title)
}

const createRoute = (url) => new URL(url).pathname === '/api/v2/projects'
const save = (p) => p.waitForResponse((response) => createRoute(response.url()) && response.request().method() === 'POST')

async function creation(width) {
	const user = await actor(width)
	const { p, press, shot, send } = user
	try {
		const title = 'Unconfirmed training project ' + width
		const newProject = legacy ? p.locator('.action-buttons').getByRole('link', { name: /project/i })
			: p.getByRole('button', { name: 'New project', exact: true })
		const dialog = legacy ? p.locator('dialog[open]') : p.getByRole('dialog', { name: 'Create project', exact: true })
		const input = legacy ? p.locator('input[name=projectTitle]') : dialog.getByRole('textbox', { name: 'Name', exact: true })
		const submit = legacy ? p.getByRole('button', { name: 'Create', exact: true })
			: dialog.getByRole('button', { name: 'Create and open', exact: true })
		if (width === 1440) {
			await ready(p, '/projects', newProject)
			await press(newProject)
		} else await ready(p, '/projects/new', input)
		if (legacy) await expect(p).toHaveURL(base + '/projects/new')
		await input.fill(title)
		if (legacy) {
			const response = save(p)
			await press(submit)
			assert.equal((await response).status(), 201)
			const [created] = await projects(user, title)
			assert(created.id > 0)
			await expect(p).toHaveURL(new RegExp(`/projects/${created.id}/[0-9]+$`))
			await shot('original-created')
			console.log(version, width, 'directory or direct project form, actual creation and authorized destination PASS')
			return
		}
		let writes = 0
		let actual
		const countReviews = () => p.evaluate(() =>
			Object.keys(sessionStorage).filter((key) => key.startsWith('astering.review.v1.')).length)
		assert.equal(await countReviews(), 0)
		await p.route(createRoute, async (route) => {
			if (route.request().method() !== 'POST' || ++writes !== 1) return route.continue()
			if (observe === '0') assert.equal(await countReviews(), 1)
			const result = await route.fetch()
			assert.equal(result.status(), 201)
			actual = await result.json()
			await route.abort('failed')
		})
		await press(submit)
		await expect.poll(async () => (await projects(user, title)).length).toBe(1)
		if (observe === '1') {
			await expect(dialog.getByRole('alert')).toBeVisible()
			await expect(input).toHaveValue(title)
			await shot('old-project-can-resend')
			const repeated = save(p)
			await press(submit)
			assert.equal((await repeated).status(), 201)
			assert.equal((await projects(user, title)).length, 2)
			assert.equal(writes, 2)
			console.log(version, width, 'real creation and missing reply allowed another project with identical title')
			return
		}
		const check = dialog.getByRole('button', { name: 'Check the project list' })
		await expect(check).toBeVisible()
		await expect(submit).toHaveCount(0)
		await shot('project-awaiting-check')
		await press(dialog.getByRole('button', { name: 'Cancel', exact: true }))
		await expect(dialog).toHaveCount(0)
		await press(newProject)
		await input.fill(title)
		await press(submit)
		await expect(check).toBeVisible()
		assert.equal(writes, 1)
		await press(dialog.getByRole('button', { name: 'Cancel', exact: true }))
		await expect(dialog).toHaveCount(0)
		await p.reload()
		await press(newProject)
		await input.fill(title)
		if (observe === 'reload') {
			const repeated = save(p)
			await press(submit)
			assert.equal((await repeated).status(), 201)
			assert.equal((await projects(user, title)).length, 2)
			assert.equal(writes, 2)
			console.log(version, width, 'after lost reply and reload an identical project was created again')
			return
		}
		await press(submit)
		await expect(check).toBeVisible()
		assert.equal(writes, 1)
		let checks = 0
		await p.route(createRoute, (route) => {
			if (route.request().method() === 'GET' && ++checks === 1)
				return route.fulfill({ status: 503, json: { message: 'Temporary read failure' } })
			return route.fallback()
		})
		await press(check)
		await expect(dialog.getByRole('alert')).toContainText('Could not check the project list.')
		await press(check)
		const link = dialog.getByRole('link', { name: new RegExp(title + '.*#' + actual.id) })
		await expect(link).toBeVisible()
		const pending = user.ctx.waitForEvent('page')
		await press(link)
		const opened = await pending
		await expect(opened).toHaveURL(new RegExp(`/projects/${actual.id}/[0-9]+$`))
		await opened.close()
		assert.deepEqual((await projects(user, title)).map((row) => row.id), [actual.id])
		assert.equal(writes, 1)
		const outsider = await actor(width, 'mapper')
		assert.equal((await outsider.send('/projects/' + actual.id)).status(), 403)
		await outsider.ctx.close()
		await shot('project-checked')
		await press(dialog.getByRole('button', { name: 'Finish checking' }))
		await expect(dialog).toHaveCount(0)
		assert.equal(await countReviews(), 0)
		await press(newProject)
		await input.fill('New planned project ' + width)
		const newResponse = save(p)
		await press(submit)
		assert.equal((await newResponse).status(), 201)
		await expect.poll(countReviews).toBe(0)
		assert.equal(writes, 2)
		assert.equal((await projects(user, title)).length, 1)
		console.log(version, width, 'guarded across reopen and reload, read failure retry, real project link and authorized new draft PASS')
	} finally {
		await user.ctx.close()
	}
}

async function projectLifecycle(width) {
	const { ctx, p, send, press, shot } = await actor(width)
	const create = async (title) => {
		const result = await send('/projects', { method: 'POST', data: { title } })
		assert.equal(result.status(), 201)
		return result.json()
	}
	const original = 'Original dock project ' + width
	const renamed = 'Renamed dock project ' + width
	const editedDirectly = 'Direct edit retained ' + width
	const neighbor = 'Neighbor project ' + width
	try {
		const { id } = await create(original)
		const other = await create(neighbor)
		const path = '/projects/' + id
		const writes = []
		p.on('response', (response) => {
			const method = response.request().method()
			if (new URL(response.url()).pathname === '/api/v2' + path && method !== 'GET')
				writes.push([method, response.status()])
		})
		const button = (where, name) => where.getByRole('button', { name, exact: true })
		const edit = p.getByRole('dialog', { name: legacy ? 'Edit This Project' : 'Edit project', exact: true })
		const deleteDialog = p.getByRole('dialog', {
			name: legacy ? /Delete “Renamed dock project/ : 'Permanently delete project', exact: !legacy,
		})
		const title = legacy ? edit.locator('input#title') : edit.getByRole('textbox', { name: 'Name', exact: true })
		const menu = legacy ? p.locator('.project-title-dropdown .project-title-button') : button(p, 'Project actions')
		const route = new RegExp(path + '/[0-9]+$')
		const showTitle = (name) =>
			p.locator(legacy ? '.project-title' : '.ba-project').filter({ hasText: name }).first()
		const read = async () => (await send(path)).json()
		async function expectClosed(dialog) {
			if (legacy) {
				const retry = button(p, 'Retry navigation')
				await Promise.race([p.waitForURL(route), retry.waitFor({ state: 'visible' })])
				if (await retry.isVisible()) {
					const reachable = await retry.evaluate((control) => {
						const { x, y, width, height } = control.getBoundingClientRect()
						return control.contains(document.elementFromPoint(x + width / 2, y + height / 2))
					})
					if (reachable) await press(retry)
					else await p.goto(base + path)
					console.log(version, width, reachable ? 'used old navigation retry once' : 'old navigation retry is covered by its previous modal, reopened by address', 'without submitting the form again')
				}
			}
			await expect(p).toHaveURL(route)
			await expect(dialog).toHaveCount(0)
		}
		async function openFromMenu(name) {
			await press(menu)
			const trigger = legacy ? p.getByRole('link', { name, exact: true })
				: name === 'Delete' ? p.getByRole('button', { name: /^Delete project/ })
					: p.getByRole('link', { name: 'Project information', exact: true })
			await press(trigger)
			if (!legacy && name === 'Edit') await press(p.getByRole('link', { name: 'Edit project', exact: true }))
		}

		await ready(p, path + '/settings/edit', title)
		await expect(title).toHaveValue(original)
		await press(button(edit, 'Cancel'))
		await expectClosed(edit)
		assert.deepEqual(writes, [])
		await ready(p, path + '/settings/edit', title)
		await title.fill('Unsaved words in the project editor')
		if (legacy) {
			const question = p.getByRole('dialog', { name: 'Leave without saving?', exact: true })
			await p.keyboard.press('Escape')
			await expect(question).toBeVisible()
			await press(button(question, 'Keep editing'))
			await expect(title).toHaveValue('Unsaved words in the project editor')
			await press(button(edit, 'Cancel'))
			await press(button(question, 'Discard and leave'))
		} else {
			p.once('dialog', (dialog) => {
				assert.equal(dialog.message(), 'Discard unsaved project changes?')
				return dialog.dismiss()
			})
			await p.keyboard.press('Escape')
			await expect(title).toHaveValue('Unsaved words in the project editor')
			await shot('project-editor-kept')
			p.once('dialog', (dialog) => dialog.accept())
			await press(button(edit, 'Cancel'))
		}
		await expectClosed(edit)
		assert.equal((await read()).title, original)
		assert.deepEqual(writes, [])

		await ready(p, path + '/settings/edit', title)
		await title.fill(editedDirectly)
		await press(button(edit, 'Save'))
		await expectClosed(edit)
		const editedTitle = showTitle(editedDirectly)
		const recoverPage = button(p, 'Reload this page')
		await expect(editedTitle.or(recoverPage).first()).toBeVisible()
		if (await recoverPage.isVisible()) {
			console.log(version, width, 'used asset recovery after the confirmed update, without submitting again')
			await press(recoverPage)
		}
		await expect(editedTitle).toBeVisible()
		assert.equal((await read()).title, editedDirectly)
		await openFromMenu('Edit')
		await title.fill(renamed)
		await press(button(edit, 'Save'))
		await expectClosed(edit)
		await expect(showTitle(renamed)).toBeVisible()
		assert.equal((await read()).title, renamed)
		assert.equal(writes.length, 2)
		assert.ok(
			writes.every(([method, status]) => ['POST', 'PUT', 'PATCH'].includes(method) && status === 200),
			JSON.stringify(writes),
		)
		if (legacy && width === 390) {
			const openMenu = button(p, 'Show the menu')
			if (await openMenu.isVisible()) await press(openMenu)
		} else if (!legacy) {
			const toggle = button(p, width === 390 ? 'Open navigation' : 'Toggle sidebar')
			if (await toggle.getAttribute('aria-expanded') === 'false') await press(toggle)
		}
		const rail = p.locator(legacy ? '.menu-container .menu-list' : '[data-rail-row="' + id + '"]')
		await expect(rail.getByRole('link').filter({ hasText: renamed }).first()).toBeVisible()
		await expect(rail.getByRole('link').filter({ hasText: editedDirectly })).toHaveCount(0)
		await shot('project-renamed-in-title-and-rail')
		await p.goto(base + '/')
		const recent = p.locator(legacy ? '.recent-projects' : '.catalog.compact')
		await expect(recent.getByRole('link').filter({ hasText: renamed })).toBeVisible()
		await expect(recent.getByRole('link').filter({ hasText: editedDirectly })).toHaveCount(0)

		// A cold direct entry has no previous route in the application's history.
		// The .81 router's Back would otherwise return to the manual navigation above.
		const direct = await ctx.newPage()
		try {
			const directDelete = direct.getByRole('dialog', { name: legacy ? /Delete “Renamed dock project/ : 'Permanently delete project' })
			await ready(direct, path + '/settings/delete', directDelete)
			await press(button(directDelete, 'Cancel'))
			await expect(direct).toHaveURL(route)
			await expect(directDelete).toHaveCount(0)
			await direct.screenshot({ path: join(folder, 'project-direct-delete-return-' + width + '.png') })
		} finally {
			await direct.close()
		}
		assert.equal((await read()).title, renamed)
		assert.equal(writes.length, 2)
		if (!legacy) {
			const duplicate = p.getByRole('dialog', { name: 'Duplicate project', exact: true })
			await ready(p, path + '/settings/duplicate', duplicate)
			await press(button(duplicate.locator('footer'), 'Close'))
			await expectClosed(duplicate)
			assert.equal((await read()).title, renamed)
		} else await ready(p, path, showTitle(renamed))
		await openFromMenu('Delete')
		const remove = button(deleteDialog, legacy ? 'Delete' : 'Delete permanently')
		if (!legacy) {
			await expect(remove).toBeDisabled()
			await deleteDialog.getByRole('textbox', { name: 'Confirm project name' }).fill(renamed)
			await expect(remove).toBeEnabled()
		}
		await shot('project-delete-confirmation')
		await press(remove)
		await expect(p).toHaveURL(base + (legacy ? '/' : '/projects'))
		await expect(deleteDialog).toHaveCount(0)
		await expect(p.getByRole('link').filter({ hasText: renamed })).toHaveCount(0)
		assert.ok([403, 404].includes((await send(path)).status()))
		assert.equal((await send('/projects/' + other.id)).status(), 200)
		assert.deepEqual(writes.slice(2), [['DELETE', 204]])
		console.log(version, width, 'direct edit/cancel, rename, sidebar/recent, direct deletion cancel and real scoped delete PASS')
	} finally {
		await ctx.close()
	}
}

async function lastProjectView(width) {
	const owner = await actor(width)
	const { p, ctx, send, press, shot } = owner
	const title = 'Remember last authorized view ' + width
	const taskTitle = 'This task verifies the real table view'
	try {
		const made = await send('/projects', { method: 'POST', data: { title } })
		assert.equal(made.status(), 201)
		const { id } = await made.json()
		const path = '/projects/' + id
		const { views } = await (await send(path)).json()
		const view = (kind) => views.find((item) => item.view_kind === kind).id
		const write = await send(path + '/tasks', { method: 'POST', data: { title: taskTitle } })
		assert.equal(write.status(), 201)
		const task = await write.json()
		const board = path + '/' + view('kanban')
		const table = path + '/' + view('table')
		const row = p.getByRole('table').getByText(taskTitle, { exact: true })
		const boardTask = p.locator(legacy ? '.kanban .bucket' : '.ba-board').getByText(taskTitle, { exact: true }).first()
		await ready(p, board, boardTask)
		await ready(p, path, boardTask)
		await expect(p).toHaveURL(base + board)
		await shot('project-last-kanban-returned')
		await ready(p, table, row)
		await expect(p).toHaveURL(base + table)
		await shot('project-last-view-explicit')

		const coldRequests = []
		p.on('request', (request) => {
			const url = new URL(request.url())
			const match = url.pathname.match(/^\/api\/v2\/projects\/(\d+)(?:\/views)?\/(\d+)\/(tasks|buckets)/)
			if (match && Number(match[1]) === id) coldRequests.push(Number(match[2]))
		})
		await p.goto(base + path)
		if (await p.getByRole('button', { name: /Reload (?:this )?page/i }).isVisible()) {
			await p.getByRole('button', { name: /Reload (?:this )?page/i }).click()
		}
		await expect(p).toHaveURL(base + table)
		await expect(row).toBeVisible()
		if (!legacy) {
			assert.ok(coldRequests.length > 0)
			assert.ok(coldRequests.every((resolved) => resolved === view('table')), 'bare URL fetched a different view first')
			const taskLink = path + '?task=' + task.id + '#main-content'
			await p.goto(base + taskLink)
			await expect(p).toHaveURL(base + table + '?task=' + task.id + '#main-content')
			await expect(p.getByRole('dialog', { name: 'Task details', exact: true })).toContainText(taskTitle)
			await shot('project-last-view-and-task')
			await p.goBack()
			await expect(p).toHaveURL(base + table)
			await expect(row).toBeVisible()
		}
		await shot('project-last-view-returned')
		const projectMenu = legacy
			? p.locator('.project-title-dropdown .project-title-button')
			: p.getByRole('button', { name: 'Project actions', exact: true })
		await press(projectMenu)
		if (!legacy) await press(p.getByRole('link', { name: 'Project information', exact: true }))
		await press(p.getByRole('link', { name: legacy ? 'Edit' : 'Edit project', exact: true }))
		const edit = p.getByRole('dialog', { name: legacy ? 'Edit This Project' : 'Edit project', exact: true })
		await expect(edit).toBeVisible()
		await press(edit.getByRole('button', { name: 'Cancel', exact: true }))
		await expect(p).toHaveURL(base + table)
		await expect(row).toBeVisible()
		await shot('project-last-view-after-settings-cancel')
		if (!legacy && width === 1440) {
			const membership = await send(path + '/users', { method: 'POST', data: { username: 'visitor', permission: 0 } })
			assert.equal(membership.status(), 201)
			await p.evaluate(() => (window.lastProjectViewDocument = true))
			await press(p.getByRole('button', { name: 'Account and display', exact: true }))
			await press(p.getByRole('button', { name: 'Remember and switch', exact: true }))
			await p.locator('input[autocomplete=username]').fill('visitor')
			await p.locator('#password').fill(password)
			const login = p.waitForResponse((response) => new URL(response.url()).pathname === '/api/v2/login' && response.request().method() === 'POST')
			await press(p.locator('button[type=submit]'))
			assert.equal((await login).status(), 200)
			await expect(p.getByRole('button', { name: /^(Account and display|账户与显示)$/ })).toContainText('visitor')
			assert.equal(await p.evaluate(() => window.lastProjectViewDocument), true)
			await p.goto(base + path)
			await expect(p).toHaveURL(new RegExp(path + '/[0-9]+$'))
			assert.notEqual(p.url(), base + table, 'the second account should start with its own default view')
			await expect(p.getByText(taskTitle, { exact: true }).first()).toBeVisible()
			await shot('project-last-view-second-account')
			// The same account can choose the table independently while shared.
			await ready(p, table, row)
			assert.equal((await send(path + '/users/visitor', { method: 'DELETE' })).status(), 204)
			await p.goto(base + path)
			await expect(p.getByText(/^(Page not found or unavailable for this account\.|页面不存在或当前账号没有访问权限。)$/)).toBeVisible()
			await expect(p).toHaveURL(base + path)
			await expect(p.getByText(taskTitle, { exact: true })).toHaveCount(0)
			await shot('project-last-view-revoked')
		} else if (!legacy) {
			const deleted = view('table')
			assert.equal((await send(path + '/views/' + deleted, { method: 'DELETE' })).status(), 204)
			await p.addInitScript((address) => {
				const set = Storage.prototype.setItem
				Storage.prototype.setItem = function (key, value) {
					if (key === address) throw new DOMException('Preferences blocked', 'QuotaExceededError')
					return set.call(this, key, value)
				}
			}, 'astering.ui.person.' + owner.id + '.project-views')
			await p.goto(base + path)
			await expect(p).toHaveURL(new RegExp(path + '/[0-9]+$'))
			assert.notEqual(p.url(), base + table)
			await expect(p.getByText(taskTitle, { exact: true }).first()).toBeVisible()
			await shot('project-removed-view-fallback')
		}
		console.log(version, width, 'cold bare project and settings return preserve the selected authorized view PASS')
	} finally {
		await ctx.close()
	}
}

async function archiveProject(width) {
	const owner = await actor(width)
	const { p, ctx, send, press, shot } = owner
	const title = 'Archive a project in the browser ' + width
	const taskTitle = 'Task remains readable after archiving'
	try {
		const made = await send('/projects', { method: 'POST', data: { title } })
		assert.equal(made.status(), 201)
		const { id } = await made.json()
		const path = '/projects/' + id
		const current = async () => (await send(path)).json()
		const task = await send(path + '/tasks', { method: 'POST', data: { title: taskTitle } })
		assert.equal(task.status(), 201)
		const viewPath = path + '/' + (await current()).views.find(({ view_kind }) => view_kind === 'list').id
		const menu = legacy
			? p.locator('.project-title-dropdown .project-title-button')
			: p.getByRole('button', { name: 'Project actions', exact: true })
		const dialog = p.getByRole('dialog', { name: legacy ? 'Archive this project' : 'Edit project', exact: true })
		const writes = []
		p.on('response', (response) => {
			if (new URL(response.url()).pathname === '/api/v2' + path && response.request().method() !== 'GET')
				writes.push(response.status())
		})
		async function open() {
			await ready(p, viewPath, menu)
			await press(menu)
			if (!legacy) await press(p.getByRole('link', { name: 'Project information', exact: true }))
			await press(p.getByRole('link', { name: legacy ? 'Archive' : 'Archive project', exact: true }))
			await expect(dialog).toBeVisible()
		}
		await open()
		await press(dialog.getByRole('button', { name: 'Cancel', exact: true }))
		await expect(dialog).toHaveCount(0)
		assert.equal(!!(await current()).is_archived, false)
		assert.deepEqual(writes, [])
		await open()
		await shot('project-archive-confirmation')
		await press(dialog.getByRole('button', { name: legacy ? 'Archive' : 'Confirm', exact: true }))
		await expect(dialog).toHaveCount(0)
		await expect.poll(async () => !!(await current()).is_archived).toBe(true)
		assert.deepEqual(writes, [200])
		if (legacy) await expect(p.getByText('This project is archived. It is not possible to create new or edit tasks for it.', { exact: true })).toBeVisible()
		else await expect(p.getByText('Archived', { exact: true }).first()).toBeVisible()
		await ready(p, viewPath, p.getByText(taskTitle, { exact: true }).first())
		await expect(p.getByRole('button', { name: 'Add task', exact: true })).toHaveCount(0)
		await shot('project-archived-task-read-only')
		console.log(version, width, 'project archive cancel, one real write and archived task after reopening PASS')
	} finally {
		await ctx.close()
	}
}

async function catalogueProjects(width) {
	const { p, ctx, send, shot } = await actor(width)
	const names = Array.from({ length: 10 }, (_, index) => 'Directory project ' + width + ' · ' + (index + 1))
	try {
		for (const name of names) {
			const response = await send('/projects', { method: 'POST', data: { title: name } })
			assert.equal(response.status(), 201)
		}
		const list = p.locator(legacy ? '.project-grid' : 'main .catalog')
		const link = (name) => legacy
			? list.getByRole('link', { name, exact: true })
			: list.getByRole('link').filter({ has: p.getByText(name, { exact: true }) })
		await ready(p, '/projects', link(names[0]))
		for (const name of names) await expect(link(name)).toBeVisible()
		await link(names.at(-1)).scrollIntoViewIfNeeded()
		await expect(link(names.at(-1))).toBeInViewport()
		await shot('project-directory-complete')
		console.log(version, width, 'directory displays all ten newly created projects PASS')
	} finally {
		await ctx.close()
	}
}

try {
	for (const width of [1440, 390]) {
		if (lifecycle === '1') await projectLifecycle(width)
		else if (viewReturn === '1') await lastProjectView(width)
		else if (archive === '1') await archiveProject(width)
		else if (catalogue === '1') await catalogueProjects(width)
		else await creation(width)
	}
	assert.deepEqual(remote, [])
} finally {
	await browser.close()
}
