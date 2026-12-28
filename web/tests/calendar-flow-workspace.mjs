import assert from 'node:assert/strict'

export async function workspace({ actor, go, shot, newProject, make, expect, legacy }) {
	const states = []
	for (const { width, theme } of [
		{ width: 320, theme: 'dark' },
		{ width: 390, theme: 'light' },
	]) {
		const person = await actor('calendar-workspace-' + width, width, 'zh-CN')
		const { page } = person
		await page.emulateMedia({ colorScheme: theme === 'dark' ? 'light' : 'dark' })
		await person.settings({ frontend_settings: { color_schema: theme } })
		const project = await newProject(person, '实地观察与值班记录')
		const title = '湿地监测手机复核 ' + width
		await make(person, project.id, { title, due_date: new Date(Date.now() - 1000).toISOString() })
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
		if (!legacy) assert.ok(hit.height >= 44)
		await shot(page, width + '-' + theme + '-welcome')
		const dismissal = legacy ? '不再显示首次提示' : '收起指南提示'
		await welcome.getByRole('button', { name: dismissal, exact: true }).tap()
		await expect(welcome).toHaveCount(0)
		await expect(page.getByText(title, { exact: true }).first()).toBeVisible()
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
		await person.context.close()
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
