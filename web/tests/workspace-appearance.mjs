import assert from 'node:assert/strict'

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
	if (!legacy) await recent.getByRole('button', { name: 'Recent', exact: true }).click()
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
