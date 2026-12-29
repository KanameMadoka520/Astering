import { base, api, account, browser, project, errors, folder, engine } from './ui-parity-context.mjs'
import { expect } from '@playwright/test'
import assert from 'node:assert/strict'

const actor = await account(1366, 'mapper', 910)
const { p } = actor
async function request(path, data) {
	const res = await actor.ctx.request.fetch(api + path, {
		headers: actor.headers,
		method: data ? 'POST' : 'GET',
		data,
	})
	assert.ok(res.ok(), path + ' ' + res.status())
	return res.json()
}
const path = '/projects/' + project
const make = (title, extra = {}) => request(path + '/tasks', { title, ...extra })
const relate = (parent, child) => request('/tasks/' + parent.id + '/relations', {
	relation_kind: 'subtask',
	other_task_id: child.id,
})
const byId = (id, page = p) => page.locator('[data-open="' + id + '"]')
const dimensions = new Map([
	[1366, { zh: false, language: 'en', viewport: 910 }],
	[320, { zh: true, language: 'zh-CN', viewport: 850 }],
])

try {
	const { views } = await request(path)
	const view = (kind) => views.find((v) => v.view_kind === kind)
	const to = (kind) => base + path + '/' + view(kind).id
	const kanban = view('kanban')
	const root = await make('Phase root')
	const stage = await make('Phase needle')
	await relate(root, stage)
	const children = (await request(path + '/tasks/bulk', {
		tasks: Array.from({ length: 26 }, (_, i) => ({ title: 'Calibration sequence ' + (i + 1) })),
	})).tasks
	for (const item of children) await relate(stage, item)
	await p.goto(to('kanban'))
	const groups = p.getByRole('button', { name: 'Groups', exact: true })
	await groups.click()
	const lane = p.locator('[data-lane="' + kanban.default_bucket_id + '"]')
	const before = lane.getByRole('button', { name: 'Collapse Phase needle', exact: true })
	await expect(before).toBeVisible()
	await expect(lane.getByText('Loaded 25/28')).toBeVisible()
	await expect(lane.locator('article.context')).toContainText('In column 0/25')
	await expect(lane.locator('article.context')).toContainText('Across board 0/25')
	await before.press('Enter')
	await expect(lane.getByRole('button', { name: 'Expand Phase needle', exact: true })).toBeVisible()
	await expect(lane.locator('[data-card]')).toHaveCount(0)
	await lane.getByRole('button', { name: 'Load more', exact: true }).click()
	const stageCard = lane.locator('[data-card="' + stage.id + '"]')
	await expect(stageCard).toContainText('In column 0/26')
	await expect(stageCard).toContainText('Across board 0/26')
	await expect(stageCard.getByRole('button', { name: 'Expand Phase needle' })).toHaveAttribute('aria-expanded', 'false')
	await expect(lane.getByRole('button', { name: 'Load more', exact: true })).toHaveCount(0)
	await p.screenshot({ path: folder + '/paged-collapse.png' })
	await stageCard.getByRole('button', { name: 'Expand Phase needle' }).press('Space')
	await expect(stageCard.getByRole('button', { name: 'Collapse Phase needle' })).toHaveAttribute('aria-expanded', 'true')
	await p.reload()
	await expect(groups).toHaveAttribute('aria-pressed', 'true')
	await expect(lane.getByRole('button', { name: 'Collapse Phase needle' })).toBeVisible()
	await lane.getByRole('button', { name: 'Collapse Phase needle' }).click()
	await p.getByRole('searchbox', { name: 'Search loaded tasks' }).fill(children[0].title)
	await expect(byId(children[0].id)).toBeVisible()
	await p.getByRole('searchbox', { name: 'Search loaded tasks' }).fill('')
	await expect(lane.getByRole('button', { name: 'Expand Phase needle' })).toBeVisible()
	console.log('PASS', engine, 'parent context becomes real card on next page and keeps collapsed state; search reveals a child')

	const matchingParent = await make('Relevant parent', { priority: 5 })
	const nestedChild = await make('Child outside rule', { priority: 1 })
	const outsideParent = await make('Parent outside rule', { priority: 1 })
	const matchingChild = await make('Relevant child', { priority: 5 })
	await relate(matchingParent, nestedChild)
	await relate(outsideParent, matchingChild)
	const privateProject = await request('/projects', { title: 'Private parent project' })
	const secret = await request('/projects/' + privateProject.id + '/tasks', { title: 'Private relation sentinel' })
	await relate(secret, matchingChild)

	const filter = await request('/filters', { title: 'Priority view', filters: { filter: 'priority = 5' } })
	const filteredPath = '/projects/' + (-filter.id - 1)
	const virtual = await request(filteredPath)
	const fList = virtual.views.find((v) => v.view_kind === 'list')
	await p.goto(base + filteredPath + '/' + fList.id)
	const row = (task, page = p) => page.locator('[data-row="' + task.id + '"]')
	const depth = (task) => row(task).evaluate((node) => node.style.getPropertyValue('--depth'))
	await expect(byId(matchingParent.id)).toHaveCount(1)
	await expect(byId(nestedChild.id)).toHaveCount(1)
	await expect(byId(matchingChild.id)).toHaveCount(1)
	await expect(byId(outsideParent.id)).toHaveCount(0)
	assert.equal(await depth(nestedChild), '1')
	assert.equal(await depth(matchingChild), '0')
	await p.screenshot({ path: folder + '/filter-hierarchy.png' })

	for (const [width, { zh, viewport }] of dimensions) {
		const writer = await account(width, 'mapper', viewport)
		const reader = await account(width, 'visitor', viewport)
		const { p } = writer
		const press = (node) => (zh ? node.tap() : node.click())
		const opened = p.getByRole('dialog', { name: zh ? '任务详情' : 'Task details' })
		const task = await make('Readouts ' + width)
		const child = await make('Core sample ' + width)
		await relate(task, child)
		function anchor(kind, page = p) {
			return page.locator(kind === 'kanban' ? '[data-card="' + task.id + '"]' : '[data-row="' + task.id + '"]')
		}
		for (const kind of ['kanban', 'table']) {
			await p.goto(to(kind))
			const summary = anchor(kind).locator('.subtasks-preview summary')
			await expect(summary).toContainText('0/1')
			await press(summary)
			await expect(anchor(kind).getByRole('button', { name: child.title, exact: true })).toBeVisible()
			await p.screenshot({ path: folder + '/' + width + '-' + kind + '.png' })
		}
		await p.goto(to('kanban'))
		await press(byId(task.id, p))
		await press(opened.getByRole('button', { name: (zh ? '解除关联 ' : 'Unlink ') + child.title, exact: true }))
		await press(opened.locator('.links').getByRole('button', { name: zh ? '确认' : 'Confirm', exact: true }))
		await expect(opened.locator('.links h4')).toContainText('0')
		await press(opened.getByRole('button', { name: zh ? '关闭' : 'Close', exact: true }).first())
		await expect(anchor('kanban').locator('.subtasks-preview')).toHaveCount(0)
		const stored = await request('/tasks/' + task.id)
		assert.equal(stored.related_tasks?.subtask?.length ?? 0, 0)
		await reader.p.goto(to('list') + '?s=' + encodeURIComponent(matchingChild.title))
		await expect(byId(matchingChild.id, reader.p)).toBeVisible()
		await expect(reader.p.locator('.views')).not.toContainText(secret.title)
		await writer.ctx.close()
		await reader.ctx.close()
		console.log('PASS', engine, width, 'subtask preview in cards and table, unlink updates live board, inaccessible parent is redacted')
	}
	assert.deepEqual(errors, [])
} finally {
	await browser.close()
}
