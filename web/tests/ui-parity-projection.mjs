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
const cardFor = (id) => p.locator('[data-open="' + id + '"]')
const getTask = (id) => request('/tasks/' + id)
function boardPath(project) {
	const view = project.views.find((v) => v.view_kind === 'kanban')
	assert.ok(view?.id)
	return '/projects/' + project.id + '/' + view.id
}

try {
	const source = await request('/projects/' + project)
	const target = await request('/projects', { title: 'Projection destination' })
	const sourceView = source.views.find(({ view_kind }) => view_kind === 'kanban')
	const lane = sourceView.default_bucket_id
	const laneTasks = '/projects/' + project + '/views/' + sourceView.id + '/tasks?filter=' +
		encodeURIComponent('bucket_id = ' + lane) + '&page=2&per_page=25'
	await request('/projects/' + project + '/tasks/bulk', {
		tasks: Array.from({ length: 28 }, (_, i) => ({ title: 'Source page fixture ' + (i + 1), bucket_id: lane })),
	})
	const { items: later } = await request(laneTasks)
	assert.equal(later.length, 3)
	const task = later.at(-1)
	const favor = await actor.ctx.request.patch(api + '/tasks/' + task.id, {
		headers: { ...actor.headers, 'Content-Type': 'application/merge-patch+json' },
		data: { is_favorite: true, priority: 3 },
	})
	assert.ok(favor.ok())
	const filter = await request('/filters', {
		title: 'Source projection',
		filters: { filter: 'project = ' + project + ' && priority = 3' },
	})
	const virtual = await request('/projects/' + (-filter.id - 1))
	const filterBoard = boardPath(virtual)
	const sourceBoard = boardPath(source)
	const card = cardFor(task.id)
	const detail = p.getByRole('dialog', { name: 'Task details' })
	const column = p.locator('[data-lane="' + lane + '"]')
	const load = column.getByRole('button', { name: 'Load more', exact: true })
	const tail = () => column.locator('[data-viewport]').evaluate((node) => (node.scrollTop = node.scrollHeight))
	const close = () => detail.getByRole('button', { name: 'Close', exact: true }).first().click()
	await p.goto(base + sourceBoard)
	const sidebar = p.getByRole('button', { name: 'Toggle sidebar' })
	if ((await sidebar.getAttribute('aria-expanded')) !== 'true') await sidebar.click()
	const rail = p.locator('#rail')
	const nav = (href) => rail.locator('a[href="' + href + '"]').first()
	const goFavorite = () => nav('/projects/-1').click()
	const goFilter = async () => {
		await nav('/filters').click()
		await p.getByRole('button', { name: 'Source projection', exact: true }).click()
	}
	const readBoard = async (target) => {
		const [pid, vid] = target.split('/').slice(-2)
		const result = await request('/projects/' + pid + '/views/' + vid + '/buckets/tasks')
		return result.items.flatMap((lane) => lane.tasks ?? []).find((item) => item.id === task.id)
	}
	const rename = async (title) => {
		await card.click()
		await detail.getByRole('button', { name: 'Rename', exact: true }).click()
		const field = detail.getByLabel('Task title')
		await field.fill(title)
		await field.press('Enter')
		await expect(detail.getByRole('heading', { name: title, exact: true })).toBeVisible()
		assert.equal((await getTask(task.id)).title, title)
		await close()
		await expect(card).toHaveText(title)
	}

	await expect(load).toBeVisible()
	await expect(card).toHaveCount(0)
	await load.click()
	await expect(load).toHaveCount(0)
	await tail()
	await expect(card).toHaveText(task.title)
	await goFavorite()
	await expect(card).toHaveText(task.title)
	await rename('Edited from Favorites')
	await goFilter()
	await expect(card).toHaveText('Edited from Favorites')
	await rename('Edited from saved projection')
	assert.equal((await readBoard(filterBoard)).title, 'Edited from saved projection')
	await goFavorite()
	await expect(card).toHaveText('Edited from saved projection')
	await nav(sourceBoard).click()
	await expect(load).toHaveCount(0)
	await tail()
	await expect(card).toHaveText('Edited from saved projection')
	assert.equal((await request(laneTasks)).items.find(({ id }) => id === task.id)?.title, 'Edited from saved projection')
	await card.click()
	await detail.getByRole('button', { name: 'Move to project', exact: true }).click()
	const move = p.getByRole('dialog', { name: 'Move to project' })
	await move.getByRole('searchbox', { name: 'Find destination' }).fill(target.title)
	await move.getByRole('radio', { name: new RegExp(target.title) }).check()
	await move.getByRole('button', { name: 'Move task', exact: true }).click()
	await expect(card).toHaveCount(0)
	assert.equal((await request(laneTasks)).items.some(({ id }) => id === task.id), false)
	assert.equal(await readBoard(sourceBoard), undefined)
	assert.equal(await readBoard(filterBoard), undefined)
	assert.equal((await readBoard(boardPath(target))).id, task.id)
	const stored = await getTask(task.id)
	assert.equal(stored.project_id, target.id)
	assert.equal(stored.is_favorite, true)
	await goFilter()
	await expect(p.locator('.ba-board')).toBeVisible()
	await expect(card).toHaveCount(0)
	await goFavorite()
	await expect(card).toHaveText('Edited from saved projection')
	await p.reload()
	await expect(card).toHaveText('Edited from saved projection')
	await p.screenshot({ path: folder + '/favorite-after-move.png' })
	await p.goto(base + sourceBoard)
	await expect(p.locator('.ba-board')).toBeVisible()
	await expect(card).toHaveCount(0)
	assert.deepEqual(errors, [])
	console.log('PASS', engine, 'edits through Favorites and saved filter refresh an already loaded source page 2; move keeps the favorite and drops old page and filter memberships')
} finally {
	await browser.close()
}
