import assert from 'node:assert/strict'

export async function workspaceProjectTitle({ page, api, base, expect, shot, finish, width, zh }) {
	const title = zh ? '月面实验任务' : 'Lunar test track'
	const project = await api('/projects', { title })
	const path = '/projects/' + project.id
	const task = await api(path + '/tasks', { title: 'Calibration sequence' })
	const href = '/?station=' + project.id
	const opener = page.locator('.desk .date a.primary[title]')
	const writes = []
	page.on('request', (request) => {
		if (request.method() !== 'GET' && /\/api\/v2\/(tasks|projects)(\/|$)/.test(new URL(request.url()).pathname))
			writes.push(request.url())
	})
	await page.goto(base + href)
	await expect(opener).toBeVisible()
	await expect(opener).toContainText(title)
	await opener.scrollIntoViewIfNeeded()
	const size = await opener.locator(':scope > span').evaluate((node) => [node.clientWidth, node.scrollWidth])
	console.log(width, zh ? 'zh' : 'en', 'project-title space/required', ...size)
	await shot('project-title-before-opening')
	assert.ok(size[1] <= size[0] + 1, 'project title should fit')
	const captionWidth = await opener.locator(':scope > small').evaluate((node) => node.offsetWidth)
	assert.equal(captionWidth > 1, width === 1440)
	assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), true)
	await page.evaluate(() => (window.workspaceTitleSameDocument = true))
	if (width < 840) {
		assert.ok((await opener.boundingBox()).height >= 44)
		await opener.tap()
	} else {
		await opener.focus()
		await page.keyboard.press('Enter')
	}
	await expect(page).toHaveURL(new RegExp(path + '/[1-9]\\d*$'))
	await expect(page.getByText(task.title, { exact: true }).first()).toBeVisible()
	await page.goBack()
	await expect(page).toHaveURL(base + href)
	await expect(opener).toContainText(title)
	assert.equal(await page.evaluate(() => window.workspaceTitleSameDocument), true)
	assert.deepEqual(writes, [])
	await finish('project title fits and actual project opens by keyboard or touch')
}

export async function workspaceRecent({ owner, member, base, expect, legacy, touch }) {
	const { page, context, headers, shot, finish } = member
	const activate = (locator) => touch ? locator.tap() : locator.click()
	const shared = await owner.api('/projects', { title: 'Shared night sky index' })
	const own = await member.api('/projects', { title: 'My personal sky index' })
	const privateTitle = 'The alder tree owner keeps private'
	await owner.api('/projects', { title: privateTitle })
	const sharedPath = '/projects/' + shared.id
	await owner.api(sharedPath + '/users', { username: member.username, permission: 0 })
	const past = await owner.api(sharedPath + '/tasks', { title: 'Compare markings in the sky index' })
	const openPage = async (id, taskTitle) => {
		const path = '/projects/' + id
		const project = await member.api(path)
		const list = project.views.find(({ view_kind }) => view_kind === 'list')
		await page.goto(base + path + '/' + list.id)
		await expect(page.getByText(taskTitle, { exact: true }).first()).toBeVisible()
	}
	const recent = page.locator(legacy ? '.recent-projects' : '.indexes .compact')
	const row = (title) => recent.getByRole('link', { name: new RegExp(title) })
	const main = page.locator(legacy ? '.workspace-tasks' : '.agenda')
	const privateRow = page.getByText(privateTitle, { exact: true })
	const writes = []
	page.on('request', (request) => {
		if (request.method() !== 'GET' && /\/api\/v2\/(tasks|projects)(\/|$)/.test(new URL(request.url()).pathname))
			writes.push(request.url())
	})
	await page.goto(base + '/')
	await expect(main).toBeVisible()
	await expect(privateRow).toHaveCount(0)
	if (!legacy) await expect(recent.getByRole('heading', { name: 'Project index', exact: true })).toBeVisible()
	await openPage(shared.id, past.title)
	await page.evaluate(() => (window.workspaceRecentSameDocument = true))
	if (touch)
		await activate(page.locator(legacy ? 'button.menu-show-button:visible' : 'button[data-open-navigation]:visible').first())
	const nav = page.locator(legacy ? 'nav.menu.top-menu' : touch ? '#mobile-menu[open]' : '#rail')
	await activate(nav.locator('a[href="/"]').first())
	await expect(page).toHaveURL(base + '/')
	await expect(main).toBeVisible()
	await shot('recent-first-home')
	if (!legacy) {
		await expect(recent.getByRole('heading', { name: 'Recent', exact: true })).toBeVisible()
		await expect(row(own.title)).toHaveCount(0)
	}
	await expect(row(shared.title)).toBeVisible()
	assert.equal(await page.evaluate(() => window.workspaceRecentSameDocument), true)
	if (touch) await activate(row(shared.title))
	else {
		await row(shared.title).focus()
		await page.keyboard.press('Enter')
	}
	await expect(page).toHaveURL(new RegExp(sharedPath + '(?:/[1-9]\\d*)?$'))
	await page.goBack()
	await expect(row(shared.title)).toBeVisible()
	if (!legacy) {
		if (!touch) await expect(row(shared.title)).toBeFocused()
		const index = recent.getByRole('button', { name: 'Index', exact: true })
		await activate(index)
		await expect(row(own.title)).toBeVisible()
		await page.reload()
		await expect(recent.getByRole('heading', { name: 'Project index', exact: true })).toBeVisible()
		await expect(row(own.title)).toBeVisible()
		await activate(recent.getByRole('button', { name: 'Recent', exact: true }))
		await expect(row(shared.title)).toBeVisible()
		await expect(row(own.title)).toHaveCount(0)
		await shot('recent-restored-from-index')
	}
	const revoke = await owner.context.request.delete(base + '/api/v2' + sharedPath + '/users/' + member.username, {
		headers: owner.headers,
	})
	assert.equal(revoke.status(), 204)
	const denied = await context.request.get(base + '/api/v2' + sharedPath, { headers })
	assert.ok([403, 404].includes(denied.status()), 'the member really lost project access')
	await page.reload()
	await expect(main).toBeVisible()
	await expect(row(shared.title)).toHaveCount(0)
	await expect(privateRow).toHaveCount(0)
	if (!legacy) await expect(row(own.title)).toBeVisible()
	assert.deepEqual(writes, [])
	await shot('recent-after-authority-revoked')
	await finish('default recent project with real read access, explicit browsing mode, and revoke')
	await owner.context.close()
}

export async function workspaceControls({ page, api, base, expect, legacy, shot, finish }) {
	const title = 'Garden archive'
	const project = await api('/projects', { title })
	const projectPath = '/projects/' + project.id
	const testTask = await api(projectPath + '/tasks', { title: 'Review the planting map' })
	const live = await api(projectPath)
	const list = projectPath + '/' + live.views.find(({ view_kind }) => view_kind === 'list').id
	const panel = page.locator(legacy ? '.workspace-tasks' : '.agenda')
	const rowTarget = legacy ? '.single-task .task-link' : '[data-agenda-id="' + testTask.id + '"]'
	const captureTarget = legacy ? '.add-task-textarea' : '.agenda .add'
	const rangeTarget = legacy ? '.segment' : '.agenda .range'
	const navigation = page.locator(legacy ? 'nav.menu.top-menu' : '#rail')
	const workspaceLink = navigation.locator('a[href="/"]').first()
	const writes = []
	let documents = 0
	let networkChanged = false
	page.on('requestfailed', (request) => {
		if (request.failure()?.errorText === 'net::ERR_NETWORK_CHANGED') networkChanged = true
	})
	page.on('request', (request) => {
		if (request.isNavigationRequest() && request.frame() === page.mainFrame()) documents++
		if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(request.method())) {
			const path = new URL(request.url()).pathname
			if (/^\/api\/v2\/(tasks|projects)(\/|$)/.test(path)) writes.push(path)
		}
	})
	const taskInProject = page.getByText(testTask.title, { exact: true }).first()
	try {
		await page.goto(base + list)
		await expect(taskInProject).toBeVisible()
	} catch (error) {
		if (!networkChanged) throw error
		console.log('First project read interrupted by the local network change. Retrying once.')
		await page.goto(base + list)
		await expect(taskInProject).toBeVisible()
	}
	const started = documents
	await workspaceLink.click()
	await expect(page).toHaveURL(base + '/')
	const welcome = page.getByRole('button', {
		name: legacy ? 'Dismiss this welcome message' : 'Dismiss tour tip',
		exact: true,
	})
	await expect(page.locator(captureTarget)).toBeVisible()
	if (await welcome.isVisible()) await welcome.click()
	await expect(panel.locator(rowTarget)).toBeVisible()

	const historyLink = page.locator('a[href="/projects/history"]:visible').first()
	const recent = page.locator(legacy ? '.recent-projects' : '.indexes .compact')
	const recentProject = recent.getByRole('link', { name: /Garden archive/ })
	await expect(recentProject.first()).toBeVisible()
	await expect(page.locator('a[href="/ai"]:visible').first()).toBeVisible()
	await expect(historyLink).toBeVisible()
	await shot('workspace-recent-and-review')
	await historyLink.click()
	await expect(page).toHaveURL(base + '/projects/history')
	await page.goBack()
	await expect(panel.locator(rowTarget)).toBeVisible()

	await page.locator('#main-content').focus()
	const reached = []
	for (let index = 0; index < 60 && reached.length < 3; index++) {
		await page.keyboard.press('Tab')
		const role = await page.evaluate(({ captureTarget, rangeTarget, rowTarget }) => {
			const node = document.activeElement
			if (node?.matches(captureTarget)) return 'capture'
			if (node?.matches(rangeTarget)) return 'range:' + node.textContent.trim()
			if (node?.matches(rowTarget)) return 'task'
			return ''
		}, { captureTarget, rangeTarget, rowTarget })
		if (role && !reached.some((entry) => entry.split(':')[0] === role.split(':')[0])) reached.push(role)
	}
	await shot('workspace-keyboard-order')
	assert.deepEqual(reached, ['capture', 'range:' + (legacy ? 'All open' : 'All'), 'task'])
	const capture = page.locator(captureTarget)
	await capture.focus()
	if (!legacy) {
		await page.keyboard.press('Enter')
		const draft = page.locator('dialog[open]').getByLabel('Task titles, one per line')
		await expect(draft).toBeFocused()
		await page.keyboard.press('Escape')
		await expect(draft).toHaveCount(0)
		await expect(capture).toBeFocused()
	} else await expect(capture).toBeFocused()
	const all = panel.getByRole('button', { name: legacy ? 'All open' : 'All', exact: true })
	const today = panel.getByRole('button', { name: 'Today', exact: true })
	await all.focus()
	await page.keyboard.press('ArrowRight')
	await expect(today).toBeFocused()
	await expect(today).toHaveAttribute('aria-pressed', 'false')
	await page.keyboard.press('Enter')
	await expect(today).toHaveAttribute('aria-pressed', 'true')

	await navigation.locator('a[href="/projects"]').first().click()
	await expect(page).toHaveURL(base + '/projects')
	await page.locator('#main-content').focus()
	await page.keyboard.press('g')
	await page.keyboard.press('o')
	await expect(page).toHaveURL(base + '/')
	await expect(today).toHaveAttribute('aria-pressed', 'true')
	assert.equal(documents, started, 'workspace navigation should stay in the same document')
	assert.deepEqual(writes, [])
	await finish('recent project, review link, capture-first tab order, range controls, and g o')
}

export async function workspaceAgenda({ page, api, base, expect, legacy, shot, finish }) {
	const project = await api('/projects', { title: 'Field work' })
	const tasksPath = '/projects/' + project.id + '/tasks'
	const zone = 'Asia/Shanghai'
	await api('/user/settings/general', { timezone: zone, default_project_id: project.id }, 'PATCH')
	const start = Date.parse(new Intl.DateTimeFormat('sv-SE', {
		timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit',
	}).format(Date.now()) + 'T00:00:00+08:00')
	const due = (offset, hour = 12) => new Date(start + (offset * 24 + hour) * 3_600_000).toISOString()
	const late = await api(tasksPath, { title: 'Pay the invoice', due_date: due(-2) })
	const todayTitle = 'Call the plumber'
	await api(tasksPath, { title: todayTitle, due_date: due(0, 23) })
	const soon = await api(tasksPath, { title: 'Water the plants', due_date: due(3) })
	await api(tasksPath, { title: 'Renew the passport', due_date: due(20) })
	const undated = await api(tasksPath, { title: 'Read a book' })
	await api(tasksPath, { title: 'Already finished', done: true, due_date: due(0) })
	const label = await api('/labels', { title: 'Errands' })
	for (const task of [soon, undated]) await api('/tasks/' + task.id + '/labels', { label_id: label.id })
	const writes = []
	page.on('request', (request) => {
		if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(request.method())) {
			const path = new URL(request.url()).pathname
			if (/^\/api\/v2\/(tasks|projects)(\/|$)/.test(path)) writes.push([request.method(), path])
		}
	})
	const panel = page.locator(legacy ? '.workspace-tasks' : '.agenda')
	const tasks = panel.locator(legacy ? '.single-task' : '[data-agenda-id]')
	const range = (name) => panel.getByRole('button', { name, exact: true })
	const all = range(legacy ? 'All open' : 'All')
	const today = range('Today')
	const overdue = range('Overdue')
	const total = panel.locator(legacy ? '.workspace-tasks-count' : '.count')
	const taskOrder = () => tasks.locator(legacy ? '.task-link' : 'strong')
	await page.goto(base + '/')
	const welcome = page.getByRole('button', {
		name: legacy ? 'Dismiss this welcome message' : 'Dismiss tour tip', exact: true,
	})
	await expect(tasks).toHaveCount(5)
	if (await welcome.isVisible()) await welcome.click()
	await expect(taskOrder()).toHaveText([
		late.title, todayTitle, soon.title, 'Renew the passport', undated.title,
	])
	const groupNames = ['Overdue', 'Today', 'Next 7 days', 'Later', legacy ? 'No due date' : 'Undated']
	await expect(panel.locator(legacy ? '.task-group-heading' : 'h3')).toHaveText(
		legacy ? groupNames.map((name) => new RegExp('^' + name + '\\s*1$')) : groupNames,
	)
	await expect(total).toHaveText(legacy ? '5 tasks' : '5')
	await expect(panel).not.toContainText('Already finished')
	await expect(page).toHaveTitle(/Workspace/)
	await today.click()
	await expect(taskOrder()).toHaveText([todayTitle])
	await overdue.click()
	await expect(taskOrder()).toHaveText([late.title])
	await page.reload()
	await expect(overdue).toHaveAttribute('aria-pressed', 'true')
	await expect(taskOrder()).toHaveText([late.title])
	if (legacy) await tasks.locator('.fancy-checkbox').click()
	else await range('Mark done · ' + late.title).click()
	await expect(panel.getByText(legacy ? 'Nothing is overdue' : 'No overdue tasks', { exact: false })).toBeVisible()
	assert.equal((await api('/tasks/' + late.id)).done, true)

	await today.click()
	const captured = 'Buy oat milk'
	if (legacy) {
		const editor = page.locator('.add-task-textarea')
		await editor.fill(captured)
		await editor.press('Enter')
	} else {
		await range('Quick add task').click()
		const editor = page.locator('dialog[open]').getByLabel('Task titles, one per line')
		await editor.fill(captured)
		await page.getByRole('button', { name: 'Preview tasks', exact: true }).click()
		await page.locator('dialog.drive-ui[open]').getByRole('button', { name: /^Create ·/ }).click()
	}
	const receipt = page.locator(legacy ? '.capture-feedback' : '.agenda .confirmation')
	const savedLink = receipt.getByRole('link', { name: captured, exact: true })
	await expect(receipt).toContainText('Added 1 task')
	await expect(receipt).toContainText(
		legacy ? 'It isn\'t shown in this view.' : 'New tasks are outside the current results.',
	)
	await expect(today).toHaveAttribute('aria-pressed', 'true')
	await expect(taskOrder()).toHaveText([todayTitle])
	await receipt.getByRole('button', { name: legacy ? 'Show all open tasks' : 'Show all', exact: true }).press('Enter')
	await expect(all).toHaveAttribute('aria-pressed', 'true')
	await expect(savedLink).toBeFocused()
	const href = new URL(await savedLink.getAttribute('href'), base)
	const id = legacy ? href.pathname.split('/').pop() : href.searchParams.get('task')
	assert.match(id, /^\d+$/)
	assert.equal((await api('/tasks/' + id)).title, captured)
	await shot('workspace-capture-receipt')

	await overdue.click()
	await page.goto(base + '/?labels=' + label.id)
	await expect(all).toHaveAttribute('aria-pressed', 'true')
	await expect(taskOrder()).toHaveText([soon.title, undated.title])
	await today.click()
	await expect(panel.getByText(legacy ? 'Nothing is due today.' : 'No open tasks due today', { exact: true })).toBeVisible()
	await panel.locator('a[href="/tasks/by/upcoming"]').first().click()
	await expect(page).toHaveURL(base + '/tasks/by/upcoming')

	await api(tasksPath + '/bulk', { tasks: Array.from({ length: 50 }, (_, index) => ({
		title: 'Review dated item ' + String(index + 1).padStart(2, '0'), due_date: due(index + 25),
	})) })
	await page.goto(base + '/?view=current')
	if (legacy) await all.click()
	await expect(total).toHaveText(legacy ? '55 tasks' : '55')
	const size = legacy ? 50 : 8
	const status = panel.locator(legacy ? '.workspace-page-status' : 'footer [aria-live]')
	const next = range(legacy ? 'Next' : 'Next page')
	await expect(tasks).toHaveCount(size)
	await next.focus()
	await page.keyboard.press('Enter')
	await expect(status).toHaveText(legacy ? '51–55 of 55' : '9–16 / 55')
	await expect(tasks).toHaveCount(legacy ? 5 : size)
	await expect(next).toBeFocused()
	if (!legacy) {
		for (let index = 3; index <= 7; index++) {
			await page.keyboard.press('Enter')
			await expect(status).toHaveText((index * size - size + 1) + '–' + Math.min(index * size, 55) + ' / 55')
		}
		await expect(tasks).toHaveCount(7)
	}
	await expect(taskOrder().filter({ hasText: undated.title })).toHaveCount(1)
	await shot('workspace-last-page')
	assert.deepEqual(writes.map(([method]) => method), ['PATCH', 'POST'])
	await finish('real grouped tasks, persisted filters, two writes, label isolation and 55-task pagination')
}
