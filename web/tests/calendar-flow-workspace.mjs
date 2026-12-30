import assert from 'node:assert/strict'

export async function workspace({ actor, go, shot, newProject, make, expect, legacy }) {
	const states = []
	let person
	for (const { width, theme } of [
		{ width: 320, theme: 'light' },
		{ width: 320, theme: 'dark' },
		{ width: 390, theme: 'light' },
		{ width: 390, theme: 'dark' },
	]) {
		const title = '湿地监测手机复核 ' + width
		if (theme === 'light') {
			person = await actor('calendar-workspace-' + width, width, 'zh-CN')
			await person.page.setViewportSize({ width, height: width === 320 ? 568 : 844 })
			const project = await newProject(person, '实地观察与值班记录')
			await make(person, project.id, { title, due_date: new Date(Date.now() - 1000).toISOString() })
			await make(person, project.id, {
				title: '超过原截止日期的检查记录',
				due_date: new Date(Date.now() - 86_400_000).toISOString(),
			})
		} else {
			// Exercise the first-run control again without another login to the legacy site.
			await person.page.evaluate(() => {
				for (const key of Object.keys(localStorage)) {
					if (key.startsWith('tcymc-guides:v1:')) localStorage.removeItem(key)
				}
			})
		}
		const { page } = person
		await page.emulateMedia({ colorScheme: theme === 'dark' ? 'light' : 'dark' })
		await person.settings({ frontend_settings: { color_schema: theme } })
		await go(person, '/')
		if (legacy) await expect(page.locator('html')).toHaveClass(new RegExp(`\\b${theme}\\b`))
		else await expect(page.locator('html')).toHaveAttribute('data-tone', theme)
		const welcome = page.locator(legacy ? '.guide-welcome' : '.desk .welcome')
		await expect(welcome).toBeVisible()
		const card = await welcome.boundingBox()
		const action = legacy ? welcome.locator('.guide-button.primary') : welcome.locator('button.learn')
		const hit = await action.boundingBox()
		assert.ok(card && hit && card.x >= 0 && card.x + card.width <= width + 1)
		assert.ok(hit.width > card.width * 0.6)
		if (legacy) {
			const intro = await welcome.locator(':scope > div').boundingBox()
			assert.ok(intro && intro.width > card.width * 0.6)
			assert.ok(hit.y >= intro.y + intro.height - 1)
		} else assert.ok(hit.height >= 44)
		await shot(page, width + '-' + theme + '-welcome')
		const dismissal = legacy ? '不再显示首次提示' : '收起指南提示'
		await welcome.getByRole('button', { name: dismissal, exact: true }).tap()
		await expect(welcome).toHaveCount(0)
		await expect(page.getByText(title, { exact: true }).first()).toBeVisible()
		const taskPanel = page.locator(legacy ? '.workspace-tasks' : '.agenda')
		await expect(taskPanel.getByText(/已逾期/).first()).toBeVisible()
		await expect(taskPanel.getByRole('button', { name: legacy ? '全部待办' : '全部', exact: true })).toHaveAttribute(
			'aria-pressed', 'true',
		)
		await expect(taskPanel.getByRole('button', { name: '今天', exact: true })).toBeVisible()
		const arona = legacy
			? page.locator('a[href="/ai"]:visible').first()
			: page.getByRole('button', { name: '打开阿罗娜浮窗', exact: true })
		await expect(arona).toBeVisible()
		assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
		await shot(page, width + '-' + theme + '-workspace')
		if (!legacy) {
			const row = page.locator('.agenda .item').filter({ hasText: title })
			const label = row.getByText('已过截止时间', { exact: true })
			await expect(label).toBeVisible()
			const lines = await label.evaluate((element) => {
				const range = document.createRange()
				range.selectNodeContents(element)
				return new Set([...range.getClientRects()].map((rect) => rect.y)).size
			})
			assert.equal(lines, 1, 'elapsed deadline label should stay on one line at ' + width)
			await expect(row.getByRole('button', { name: '标记完成 · ' + title })).toBeVisible()
		}

		const opener = legacy
			? page.locator('button.menu-show-button:visible')
			: page.getByRole('button', { name: '打开导航', exact: true })
		await opener.tap()
		const drawer = legacy
			? page.locator('.menu-container')
			: page.locator('dialog[open]').filter({ has: page.locator('a[href="/tasks/by/upcoming"]') })
		await expect(drawer.getByRole('link', { name: '工作台', exact: true })).toHaveAttribute(
			'aria-current',
			'page',
		)
		await expect(drawer.getByRole('link', { name: '近期', exact: true })).toBeVisible()
		if (legacy) {
			await expect(drawer.getByText('记录与回顾', { exact: true })).toBeVisible()
			await expect(drawer.getByText('整理', { exact: true })).toBeVisible()
		}
		await shot(page, width + '-' + theme + '-navigation')
		await page.keyboard.press('Escape')
		await expect(opener).toBeFocused()
		if (legacy) {
			await expect
				.poll(() => drawer.evaluate((element) => getComputedStyle(element).visibility))
				.toBe('hidden')
		} else await expect(drawer).toHaveCount(0)
		for (let press = 0; press < 8; press++) {
			await page.keyboard.press('Tab')
			assert.ok(
				await page.evaluate(
					() => !document.activeElement?.closest('.menu-container, dialog[open] [href="/tasks/by/upcoming"]'),
				),
			)
		}
		await opener.tap()
		await drawer.getByRole('link', { name: '近期', exact: true }).tap()
		await expect(page).toHaveURL(/\/tasks\/by\/upcoming/)
		assert.deepEqual(person.writes, [])
		assert.deepEqual(person.errors, [])
		states.push({ width, theme, oppositeSystemTheme: true, focusReturned: true, visitedUpcoming: true })
		if (theme === 'dark') await person.context.close()
	}
	return states
}

export async function workspaceEmpty({ actor, go, shot, make, expect, legacy }) {
	const person = await actor('calendar-workspace-empty', 320)
	const { page } = person
	const catalog = await person.api('/projects')
	const projects = (Array.isArray(catalog) ? catalog : catalog.items).filter((project) => project.id > 0)
	for (const project of projects)
		assert.equal(project.title, 'Inbox', 'fresh account has only its empty inbox')
	if (projects.length) {
		await person.settings({ default_project_id: 0 })
		for (const project of projects) {
			const path = '/projects/' + project.id
			if (legacy) {
				await person.request(path, undefined, 'DELETE', [200, 204])
				await person.request(path, undefined, 'GET', [403, 404])
			} else {
				await person.request(path, [{ op: 'replace', path: '/is_archived', value: true }], 'PATCH')
				assert.equal((await person.api(path)).is_archived, true)
			}
		}
	}
	if (!legacy) {
		await go(person, '/calendar')
		await page.getByRole('button', { name: 'Schedule', exact: true }).tap()
		const editor = page.getByRole('dialog').filter({ hasText: 'You need a writable project' })
		await expect(editor).toBeVisible()
		await expect(editor.getByRole('button', { name: 'Save event' })).toHaveCount(0)
		await editor.getByRole('button', { name: 'Open projects', exact: true }).tap()
		await expect(page).toHaveURL(/\/projects$/)
		await expect(editor).toHaveCount(0)
	}
	await go(person, '/')
	const panel = legacy ? page.locator('[data-empty="no-projects"]') : page.locator('.desk')
	const newLink = panel.getByRole('link', { name: 'New project', exact: true })
	if (legacy) {
		const reload = page.getByRole('button', { name: 'Reload page', exact: true })
		await expect(newLink.or(reload)).toBeVisible()
		if (await reload.isVisible()) {
			console.log('legacy workspace app offered a reload before any writes')
			await reload.tap()
		}
	}
	await expect(newLink).toBeVisible()
	const welcome = page.getByRole('button', {
		name: legacy ? 'Dismiss this welcome message' : 'Dismiss tour tip',
		exact: true,
	})
	if (await welcome.isVisible()) await welcome.tap()
	await shot(page, '320-workspace-projectless')
	await newLink.tap()
	await expect(page).toHaveURL(/\/projects\/new$/)
	const dialog = page.getByRole('dialog')
	const name = legacy
		? dialog.locator('input[name="projectTitle"]')
		: dialog.getByLabel('Name', { exact: true })
	await expect(name).toBeVisible()
	const title = 'First observatory project'
	await name.fill(title)
	const [created] = await Promise.all([
		page.waitForResponse(
			(response) =>
				response.request().method() === 'POST' && new URL(response.url()).pathname === '/api/v2/projects',
		),
		dialog.getByRole('button', { name: legacy ? 'Create' : 'Create and open', exact: true }).tap(),
	])
	assert.equal(created.status(), 201)
	const project = await created.json()
	assert.equal(project.title, title)
	await expect(page).toHaveURL(new RegExp(`/projects/${project.id}(?:/\\d+)?$`))
	assert.equal((await person.api('/projects/' + project.id)).title, title)

	const importer = legacy
		? page.getByText('Import your projects and tasks from other services into Astering:', { exact: true })
		: page.locator('.agenda').getByRole('link', { name: 'Import projects', exact: true })
	await go(person, '/')
	await expect(importer).toBeVisible()
	await shot(page, '320-workspace-import-empty')
	const due = new Date(Date.now() + 3600000).toISOString()
	const task = await make(person, project.id, { title: 'First observatory task', due_date: due })
	await go(person, '/')
	await expect(page.getByText(task.title, { exact: true }).first()).toBeVisible()
	await expect(importer).toHaveCount(0)
	await shot(page, '320-workspace-after-first-task')
	assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true)
	assert.deepEqual(person.writes, [])
	assert.deepEqual(person.errors, [])
	await person.context.close()
	return {
		width: 320,
		fixtureInboxes: projects.length,
		projectCreated: true,
		importOnlyWhenEmpty: true,
	}
}

export async function workspaceAccess({
	actor,
	go,
	shot,
	newProject,
	make,
	grant,
	expect,
	legacy,
	password,
	step,
}) {
	const owner = await actor('mapper', 1440)
	const member = await actor('calendar-workspace-access', 390)
	const project = await newProject(owner, 'Laboratory project requiring an active grant')
	const task = await make(owner, project.id, { title: 'Private validation for the laboratory' })
	const homeProject = await newProject(member, 'Member’s personal workspace')
	const own = await make(member, homeProject.id, { title: 'Public-facing notebook preparation' })
	await grant(owner, project.id, 'calendar-workspace-access', 0)
	const { page } = member
	const grants = '/projects/' + project.id + '/users/calendar-workspace-access'
	const agenda = legacy ? page.locator('main') : page.locator('.desk .agenda')
	const entry = agenda.getByText(task.title, { exact: true })
	const ownEntry = agenda.getByText(own.title, { exact: true })
	const projectLabels = page.locator(
		`.desk [title*="${project.title}"], .desk [aria-label*="${project.title}"]`,
	)
	const path = legacy ? '/' : '/?station=' + project.id + '&view=current'
	await go(member, path)
	if (legacy) {
		const reload = page.getByRole('button', { name: 'Reload page', exact: true })
		await expect(entry.or(reload)).toBeVisible()
		if (await reload.isVisible()) {
			console.log('legacy workspace app offered a reload before access checks')
			await reload.tap()
		}
	}
	step('read-only shared task on a phone')
	await expect(entry).toBeVisible()
	if (!legacy) await expect(agenda.getByRole('button', { name: 'Mark done · ' + task.title })).toHaveCount(0)
	await member.request('/tasks/' + task.id, { done: true }, 'PATCH', [403, 404])
	await page.evaluate(() => (window.workspaceAccessDocument = true))
	await shot(page, '390-workspace-read-only-project')

	if (!legacy) {
		step('a foreground read fails transiently before a manual retry')
		const allTasks = agenda.getByRole('button', { name: 'All', exact: true })
		await allTasks.tap()
		const overview = await page.evaluate(() =>
			Object.keys(localStorage)
				.filter((key) => key.startsWith('astering.ui.person.') && key.endsWith('.agenda'))
				.map((key) => [key, localStorage.getItem(key)]),
		)
		assert.equal(overview.length, 1)
		assert.equal(overview[0][1], 'current')
		const scopedPath = '**/api/v2/projects/' + project.id + '/tasks?*'
		let release
		let reads = 0
		const pending = new Promise((resolve) => (release = resolve))
		const unavailable = async (route) => {
			reads++
			await pending
			return route.fulfill({ status: 503, contentType: 'application/problem+json', body: '{}' })
		}
		await page.route(scopedPath, unavailable)
		try {
			await page.evaluate(() => {
				document.dispatchEvent(new Event('visibilitychange'))
				window.dispatchEvent(new Event('online'))
			})
			await expect.poll(() => reads).toBe(1)
			await expect(entry).toHaveCount(0)
			await expect(page.locator('.desk')).not.toContainText(project.title)
			await expect(projectLabels).toHaveCount(0)
		} finally {
			release()
		}
		const retry = agenda.getByRole('button', { name: 'Retry', exact: true })
		await expect(retry).toBeVisible()
		await expect(entry).toHaveCount(0)
		await expect(page.locator('.desk')).not.toContainText(project.title)
		await shot(page, '390-workspace-transient-permission-check')
		await page.unroute(scopedPath, unavailable)
		await retry.tap()
		await expect(entry).toBeVisible()
		await expect(allTasks).toHaveAttribute('aria-pressed', 'true')
		await expect(page).toHaveURL(new RegExp(`/\\?station=${project.id}&view=current$`))
		assert.equal(reads, 1)
		assert.equal(await page.evaluate((key) => localStorage.getItem(key), overview[0][0]), 'current')
	}

	step('an independent owner withdraws workspace access')
	await owner.request(grants, undefined, 'DELETE', [200, 204])
	await member.request('/tasks/' + task.id, undefined, 'GET', [403, 404])
	if (legacy) await page.reload()
	else await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')))
	await expect(entry).toHaveCount(0)
	if (!legacy) {
		await expect(agenda.getByText('This project is no longer on the map.')).toBeVisible()
		await expect(page.locator('.desk')).not.toContainText(project.title)
		await expect(projectLabels).toHaveCount(0)
		assert.equal(await page.evaluate(() => window.workspaceAccessDocument), true)
		await shot(page, '390-workspace-revoked-station')
		await agenda.getByRole('button', { name: 'All open tasks', exact: true }).tap()
	}
	await expect(ownEntry).toBeVisible()
	await expect(entry).toHaveCount(0)
	await shot(page, '390-workspace-personal-after-revoke')
	if (!legacy) {
		step('same document switches accounts without retaining the prior viewer’s agenda')
		await page.locator('.identity').tap()
		await page.getByRole('button', { name: 'Remember and switch', exact: true }).tap()
		const username = page.locator('input[autocomplete=username]')
		await expect(username).toBeVisible()
		await expect(ownEntry).toHaveCount(0)
		await username.fill('mapper')
		await page.locator('#password').fill(password)
		await page.getByRole('button', { name: 'Sign in', exact: true }).tap()
		await expect(page.locator('.identity')).toBeVisible()
		assert.equal(await page.evaluate(() => window.workspaceAccessDocument), true)
		await expect(ownEntry).toHaveCount(0)
		await page
			.locator('.terrain')
			.getByRole('button', { name: new RegExp(project.title) })
			.tap()
		await expect(entry).toBeVisible()
		await expect(ownEntry).toHaveCount(0)
		await shot(page, '390-workspace-switched-to-owner')
	}
	assert.equal((await owner.api('/tasks/' + task.id)).done, false)
	assert.deepEqual(member.writes, [])
	assert.deepEqual(member.errors, [])
	await member.context.close()
	await owner.context.close()
	return { permission: 'read-only then denied', sameDocument: !legacy, switchedAccount: !legacy, writes: 0 }
}
