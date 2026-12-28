import { chromium, firefox, webkit, expect as baseExpect } from '@playwright/test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const config = JSON.parse(readFileSync(0, 'utf8'))
const { base, folder, password, enforce } = config
assert.match(base, /^https:\/\/127\.0\.0\.1:[1-9]\d+$/)
const api = base + '/api/v2'
const engine = process.env.ENGINE ?? 'chromium'
const browser = await { chromium, firefox, webkit }[engine].launch({ executablePath: process.env.BROWSER_PATH })
const expect = baseExpect.configure({ timeout: 12500 })
const external = []
const button = (root, name) => root.getByRole('button', { name, exact: true })
const projectPath = (row) => '/projects/' + row.id

async function actor(width, user = 'mapper') {
	const mobile = width < 500
	const ctx = await browser.newContext({
		ignoreHTTPSErrors: true,
		viewport: { width, height: 900 },
		hasTouch: mobile,
		isMobile: mobile && engine !== 'firefox',
		serviceWorkers: 'block',
		locale: 'en-US',
	})
	await ctx.route('**/*', (route) => {
		if (new URL(route.request().url()).origin === base) return route.continue()
		external.push('outbound browser request')
		return route.abort()
	})
	const login = await ctx.request.post(api + '/login', { data: { username: user, password } })
	assert.equal(login.status(), 200)
	const headers = { Authorization: 'Bearer ' + (await login.json()).token }
	async function send(path, options = {}) {
		const { status = 200, ...init } = options
		const response = await ctx.request.fetch(api + path, { headers, ...init })
		assert.equal(response.status(), status, (init.method ?? 'GET') + ' ' + path)
		return response
	}
	const read = async (path) => (await send(path)).json()
	const create = async (path, data) => (await send(path, { method: 'POST', status: 201, data })).json()
	const { id } = await read('/user')
	const p = await ctx.newPage()
	p.setDefaultTimeout(12500)
	await p.addInitScript((id) => {
		window.projectFixture = 1
		for (const suffix of ['auto', 'zh-CN', 'en']) {
			localStorage.setItem('astering.ui.person.' + id + '.lang.' + suffix, 'en')
			localStorage.setItem('astering.ui.person.' + id + '.theme.' + suffix, 'stars')
		}
	}, id)
	const press = (item) => mobile ? item.tap() : item.click()
	const nav = mobile ? p.getByRole('dialog', { name: 'Navigation' }) : p.locator('#rail')
	async function openRail() {
		if (mobile) {
			if (!await nav.isVisible()) await press(button(p, 'Open navigation'))
		} else {
			const toggle = button(p, 'Toggle sidebar')
			if (await toggle.getAttribute('aria-expanded') !== 'true') await toggle.click()
		}
		await expect(nav).toBeVisible()
		return nav
	}
	return { p, ctx, read, send, create, openRail, press }
}

async function fixture(owner, title, parent_project_id = 0) {
	const project = await owner.create('/projects', { title, parent_project_id })
	return owner.read(projectPath(project))
}

const viewURL = (project, kind) => base + projectPath(project) + '/' + project.views.find((view) => view.view_kind === kind).id

async function rail() {
	const writer = await actor(1440)
	const kit = []
	for (let i = 0; i < 90; i++) {
		const parent = i % 5 ? kit[i - i % 5].id : 0
		kit.push(await writer.create('/projects', { title: 'Expedition ' + (i + 1), parent_project_id: parent }))
	}
	const [parent, child] = kit
	const childPath = projectPath(child)
	await writer.create(childPath + '/users', { username: 'visitor', permission: 0 })
	for (const width of [1440, 390, 320]) {
		const { p, ctx, openRail, press } = width === 1440 ? writer : await actor(width)
		await p.goto(base + '/')
		await expect(p.locator('.agenda')).toBeVisible()
		if (width < 500) await expect(p.locator('.shortcuts')).toHaveCount(0)
		const nav = await openRail()
		const pane = nav.getByRole('region', { name: 'Project shortcuts' })
		const row = (item) => pane.locator('[data-rail-row="' + item.id + '"]')
		const collapse = button(row(parent), 'Collapse subprojects · ' + parent.title)
		const expand = button(row(parent), 'Expand subprojects · ' + parent.title)
		await expect(pane.locator('[data-rail-row]')).toHaveCount(24)
		await expect(row(child)).toBeVisible()
		const labels = await Promise.all([parent, child].map((project) => row(project).locator('.project-link').boundingBox()))
		assert(labels[1].x > labels[0].x, 'a child name is indented to the right of its parent')
		const reads = []
		p.on('request', (entry) => {
			if (entry.method() === 'GET' && new URL(entry.url()).pathname === '/api/v2/projects' &&
				entry.headers()['x-astering-catalog'] === 'paged') reads.push(new URL(entry.url()).search)
		})
		await press(collapse)
		await expect(row(child)).toHaveCount(0)
		const find = button(pane, 'Focus project search')
		await press(find)
		const query = pane.getByRole('searchbox')
		await expect(query).toBeFocused()
		await query.fill(child.title)
		await expect(row(child)).toBeVisible()
		await expect(pane.locator('[data-order]')).toHaveCount(0)
		await query.fill('Expedition 89')
		await expect(pane.locator('[data-rail-row]')).toHaveCount(1)
		await expect(row(kit[88])).toBeVisible()
		await query.press('Escape')
		await expect(find).toBeFocused()
		await expect(query).toHaveValue('')
		await expect(row(child)).toHaveCount(0)
		if (width < 500) {
			await press(button(nav, 'Close'))
			await openRail()
			await expect(row(child)).toHaveCount(0)
		}
		await press(expand)
		await expect(row(child)).toBeVisible()
		const menu = button(row(child), 'Project actions · ' + child.title)
		await menu.focus()
		await menu.press('Enter')
		await expect(menu).toBeFocused()
		await expect(row(child).getByRole('link', { name: 'New subproject' })).toBeVisible()
		await menu.press('ArrowDown')
		await expect(row(child).getByRole('link', { name: 'Project information' })).toBeFocused()
		await p.keyboard.press('Escape')
		await expect(menu).toBeFocused()
		await expect(row(child).getByRole('link', { name: 'Project information' })).toHaveCount(0)
		await press(menu)
		await press(find)
		await expect(menu).toHaveAttribute('aria-expanded', 'false')
		assert.deepEqual(reads, [])
		assert(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
		await p.screenshot({ path: join(folder, width + '-projects.png') })
		if (width !== 1440) await ctx.close()
		console.log('PASS', width, '90 in 18 families, 24 mounted rows, branches, search across pages, keyboard and touch menus, zero catalogue refetch')
	}
	const reader = await actor(390, 'visitor')
	await reader.p.goto(base + '/')
	const nav = await reader.openRail()
	const row = nav.locator('[data-rail-row="' + child.id + '"]')
	const options = button(row, 'Project actions · ' + child.title)
	await reader.press(options)
	const info = row.getByRole('link', { name: 'Project information' })
	await expect(info).toBeVisible()
	await expect(row.locator('[data-order]')).toHaveCount(0)
	await expect(row.getByRole('link', { name: 'Edit project' })).toHaveCount(0)
	await reader.press(info)
	await expect(reader.p).toHaveURL(base + childPath + '/info')
	await reader.p.goBack()
	await expect(reader.p).toHaveURL(base + '/')
	await writer.send(childPath + '/users/visitor', { method: 'DELETE', status: 204 })
	await reader.p.reload()
	await reader.openRail()
	await expect(row).toHaveCount(0)
	await reader.ctx.close()
	await writer.ctx.close()
}

async function context() {
	const seed = await actor(1440)
	const all = (await seed.read('/projects?per_page=50')).items
	async function source(title, color) {
		const previous = all.find((item) => item.title === title)
		const row = previous ? await seed.read(projectPath(previous)) : await fixture(seed, title)
		if (!row.background_information) {
			const bytes = await seed.p.evaluate((color) => {
				const canvas = document.createElement('canvas')
				canvas.width = 120
				canvas.height = 44
				const fill = canvas.getContext('2d')
				fill.fillStyle = color
				fill.fillRect(0, 0, canvas.width, canvas.height)
				return canvas.toDataURL('image/png').split(',')[1]
			}, color)
			await seed.send(projectPath(row) + '/backgrounds/upload', { method: 'PUT',
				multipart: { background: { name: 'coloured-sky.png', mimeType: 'image/png', buffer: Buffer.from(bytes, 'base64') } },
			})
		}
		return row
	}
	const a = await source('Violet atlas', '#5745a7')
	const b = await source('Green harbour', '#154738')
	const taskTitle = 'Task with project context'
	const existing = (await seed.read(projectPath(a) + '/tasks?per_page=50')).items
	const task = existing.find((item) => item.title === taskTitle)
		?? await seed.create(projectPath(a) + '/tasks', { title: taskTitle })
	const aURL = viewURL(a, 'kanban')
	const assetA = api + projectPath(a) + '/background'
	const assetB = api + projectPath(b) + '/background'
	await seed.ctx.close()
	for (const width of [1440, 390]) {
		const person = await actor(width)
		const { p, ctx, openRail, press } = person
		const image = p.locator('.backdrop-picture img')
		const projectTitle = p.locator('.ba-project')
		const operations = button(p, 'Project actions')
		const backgrounds = []
		p.on('request', (entry) => {
			if (entry.url() === assetA || entry.url() === assetB) backgrounds.push(entry.url())
		})
		if (engine === 'chromium' && width < 500) {
			const cdp = await ctx.newCDPSession(p)
			await cdp.send('Emulation.setCPUThrottlingRate', { rate: 4 })
		}
		const clock = () => performance.now()
		const navigate = async (path) => {
			const shown = await openRail()
			await press(shown.locator('a[href="' + path + '"]').first())
			await expect.poll(() => new URL(p.url()).pathname).toBe(path)
		}
		const navigateProject = async (project) => {
			const shown = await openRail()
			await press(shown.locator('[data-rail-row="' + project.id + '"] a').first())
			await expect.poll(() => new URL(p.url()).pathname.startsWith(projectPath(project) + '/')).toBe(true)
		}
		const visible = async () => {
			await expect(image).toBeVisible()
			await expect.poll(() => image.evaluate((img) => img.naturalWidth)).toBeGreaterThan(0)
		}
		await p.goto(aURL)
		await visible()
		await expect(operations).toBeVisible()
		await expect(p).toHaveTitle(a.title + ' · Astering')
		await expect(projectTitle).toContainText(a.title)
		const origin = await p.evaluate(() => {
			window.projectFixture++
			return document.querySelector('.backdrop-picture img').src
		})
		// Record real reads with a predictable 180 ms response delay on re-entry.
		const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
		await p.route(assetA, async (route) => {
			const response = await route.fetch()
			await delay(180)
			await route.fulfill({ response }).catch(() => {})
		})
		const begin = clock()
		for (const kind of ['list', 'table', 'gantt', 'kanban']) {
			const desired = a.views.find((view) => view.view_kind === kind)
			await p.getByRole('combobox', { name: 'Project view' }).first().selectOption(String(desired.id))
			await expect(p).toHaveURL(viewURL(a, kind))
			await visible()
		}
		const reads = backgrounds.filter((value) => value === assetA).length
		console.log('Context', width, 'same-project background GETs', reads, 'four view selects and decoded background ms', Math.round(clock() - begin))
		if (enforce) {
			assert.equal(reads, 1)
			assert.equal(await image.getAttribute('src'), origin)
		}
		for (const path of ['/ai', '/drive', '/tasks/by/upcoming', '/compass']) {
			await navigate(path)
			await expect(operations).toHaveCount(0)
			await expect(image).toHaveCount(0)
			await expect(projectTitle.filter({ hasText: a.title })).toHaveCount(0)
			assert(!(await p.title()).includes(a.title))
			assert.equal(await p.evaluate(() => window.projectFixture), 2)
			await p.screenshot({ path: join(folder, width + '-global-' + path.split('/').at(-1) + '.png') })
			await p.goBack()
			await expect(p).toHaveURL(aURL)
			await visible()
		}
		const card = p.locator('[data-open="' + task.id + '"]')
		await press(card)
		await expect.poll(() => new URL(p.url()).searchParams.get('task')).toBe(String(task.id))
		await expect(p.getByRole('dialog', { name: 'Task details' }).getByRole('heading', { name: taskTitle })).toBeVisible()
		await expect(projectTitle).toContainText(a.title)
		await visible()
		await p.goBack()
		await expect(p).toHaveURL(aURL)
		await expect(projectTitle).toContainText(a.title)
		await press(operations)
		await expect(p.getByRole('dialog', { name: a.title }).getByRole('link', { name: 'Project background' })).toBeVisible()
		await p.keyboard.press('Escape')

		await p.unroute(assetA)
		let deliver
		const veto = new Promise((resolve) => { deliver = resolve })
		let requested = false
		await p.route(assetA, async (route) => {
			const response = await route.fetch()
			requested = true
			await veto
			await route.fulfill({ response }).catch(() => {})
		})
		await navigate('/')
		await navigateProject(a)
		try {
			await expect.poll(() => requested).toBe(true)
			await navigateProject(b)
			await visible()
			const before = await image.getAttribute('src')
			deliver()
			await delay(250)
			await expect(image).toHaveAttribute('src', before)
			await expect(p).toHaveTitle(b.title + ' · Astering')
			await expect(projectTitle).toContainText(b.title)
			assert(backgrounds.includes(assetB))
			await p.screenshot({ path: join(folder, width + '-late-background.png') })
		} finally {
			deliver()
		}
		await ctx.close()
	}
}

async function announcement() {
	const owner = await actor(1440)
	const { p, send, read } = owner
	const project = await fixture(owner, 'Sundial board')
	const path = projectPath(project)
	const endpoint = path + '/announcement'
	const update = async (content, title = '') => {
		const { revision } = await read(endpoint)
		return (await send(endpoint, { method: 'PUT', data: { title, content, revision } })).json()
	}
	await owner.create(path + '/users', { username: 'visitor', permission: 0 })
	await p.goto(viewURL(project, 'kanban'))
	const bar = p.locator('.announcement')
	const preview = bar.locator('.announcement-preview')
	const open = button(p, 'Announcement')
	await expect(open).toBeVisible()
	await expect(bar).toHaveCount(0)
	const noNotice = await actor(390, 'visitor')
	await noNotice.p.goto(viewURL(project, 'kanban'))
	await expect(noNotice.p.locator('.ba-project')).toContainText(project.title)
	await expect(button(noNotice.p, 'Announcement')).toHaveCount(0)
	await noNotice.ctx.close()
	const write = await update('<p>Trail closure through Monday.</p><p>Use the long route.</p>')
	await p.reload()
	await expect(preview).toContainText('Trail closure through Monday.')
	await expect(bar.getByRole('heading')).toHaveText('Announcement')
	await expect(bar.getByText('by you', { exact: true })).toBeVisible()
	await button(bar, 'Collapse announcement').click()
	await expect(button(bar, 'Expand announcement')).toHaveAttribute('aria-expanded', 'false')
	await expect(preview).toHaveCount(0)
	await expect(bar.getByRole('heading')).toHaveText('Trail closure through Monday.')
	await p.getByRole('combobox', { name: 'Project view' }).first().selectOption(String(project.views.find((v) => v.view_kind === 'list').id))
	await expect(p).toHaveURL(viewURL(project, 'list'))
	await expect(preview).toHaveCount(0)
	await p.reload()
	await expect(button(bar, 'Expand announcement')).toHaveAttribute('aria-expanded', 'false')
	await expect(preview).toHaveCount(0)
	const updated = await update('<p style="color: red">Trail closure through Wednesday.</p><p><strong>Use the long route.</strong></p>')
	assert.equal(updated.revision, write.revision + 1)
	assert.doesNotMatch(updated.content, /style=/)
	await p.reload()
	await expect(preview).toContainText('Trail closure through Wednesday.')
	await expect(button(bar, 'Collapse announcement')).toHaveAttribute('aria-expanded', 'true')
	await button(bar, 'Collapse announcement').click()
	await button(bar, 'Edit announcement').click()
	const editor = p.getByRole('dialog', { name: 'Announcement' })
	const title = editor.getByRole('textbox', { name: 'Title' })
	const publish = button(editor, 'Publish')
	await expect(publish).toBeDisabled()
	await title.fill('Route advisory')
	await publish.click()
	await button(editor, 'Close').click()
	await expect(bar.getByRole('heading')).toHaveText('Route advisory')
	await expect(preview).toContainText('Trail closure through Wednesday.')
	assert.equal((await read(endpoint)).revision, updated.revision + 1)
	await p.screenshot({ path: join(folder, 'announcement-expanded-1440.png') })

	const reader = await actor(390, 'visitor')
	const readBar = reader.p.locator('.announcement')
	await reader.p.route(api + endpoint, async (route) => {
		const response = await route.fetch()
		if (route.request().method() !== 'GET' || !response.ok()) return route.fulfill({ response })
		const source = await response.json()
		source.content = '<p>Read while this notice is active.</p><svg><title>Nonformat content</title></svg>'
			+ '<p style="color: red" class="notice" id="irrelevant">Review the next report.</p>'
			+ '<a href="https://example.invalid/docs" rel="opener" target="_self">Further notes</a>'
		await route.fulfill({ response, json: source })
	})
	await reader.p.goto(viewURL(project, 'kanban'))
	await expect(readBar.getByText('Read while this notice is active.')).toBeVisible()
	await expect(readBar.locator('svg title, .prose [style], .prose .notice, #irrelevant')).toHaveCount(0)
	await expect(readBar.getByRole('link', { name: 'Further notes' })).toHaveAttribute('target', '_blank')
	await expect(readBar.getByRole('link', { name: 'Further notes' })).toHaveAttribute('rel', 'noopener noreferrer nofollow')
	await expect(readBar.getByText('by you', { exact: true })).toHaveCount(0)
	await expect(button(readBar, 'Edit announcement')).toHaveCount(0)
	assert(await reader.p.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
	assert((await readBar.locator('.announcement-preview').boundingBox()).height <= 78)
	await reader.press(button(readBar, 'Announcement'))
	const readonly = reader.p.getByRole('dialog', { name: 'Announcement' })
	await expect(readonly).toBeVisible()
	await expect(button(readonly, 'Edit')).toHaveCount(0)
	await reader.send(endpoint, { method: 'PUT', status: 403, data: { title: 'Denied', revision: updated.revision + 1, content: '' } })
	await reader.press(button(readonly, 'Close'))
	await reader.press(button(readBar, 'Collapse announcement'))
	await expect(readBar.locator('.announcement-preview')).toHaveCount(0)
	await p.reload()
	await expect(preview).toBeVisible()
	await reader.p.screenshot({ path: join(folder, 'announcement-reader-390.png') })
	await owner.send(path + '/users/visitor', { method: 'DELETE', status: 204 })
	await reader.p.reload()
	await expect(readBar).toHaveCount(0)
	await expect(reader.p.getByText('Read while this notice is active.')).toHaveCount(0)
	await reader.ctx.close()
	await owner.ctx.close()
	console.log('PASS project announcement collapse across view and reload, reopens on revision, real reader denied, stored and served formats cleaned')
}

try {
	await { rail, context, announcement }[config.case]()
	assert.deepEqual(external, [])
} finally {
	await browser.close()
}
