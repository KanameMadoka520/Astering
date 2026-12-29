import { base, api, account, browser, project, errors, folder } from './ui-parity-context.mjs'
import { expect as playwrightExpect } from '@playwright/test'
import assert from 'node:assert/strict'
import { join } from 'node:path'

const expect = playwrightExpect.configure({ timeout: 15000 })
const source = '/projects/' + project
const button = (p, name) => p.getByRole('button', { name, exact: true })
const card = (p, id) => p.locator('[data-open="' + id + '"]')
const column = (p, id) => p.locator('[data-lane="' + id + '"]')

async function request(actor, path, body, method = body === undefined ? 'GET' : 'POST', status) {
	const response = await actor.ctx.request.fetch(api + path, {
		headers: {
			...actor.headers,
			...(method === 'PATCH' ? { 'Content-Type': 'application/merge-patch+json' } : {}),
		},
		method, data: body,
	})
	if (status) assert.equal(response.status(), status, method + ' ' + path)
	else assert.ok(response.ok(), method + ' ' + path + ' ' + response.status())
	return response.status() === 204 ? undefined : response.json()
}

function watchWrites(p) {
	const writes = []
	p.on('request', (request) => {
		const path = new URL(request.url()).pathname
		if (/^\/api\/v2\/(?:projects|tasks)\//.test(path) && request.method() !== 'GET')
			writes.push({ method: request.method(), path })
	})
	p.on('requestfailed', (request) => {
		if (['stylesheet', 'script', 'document'].includes(request.resourceType()))
			console.log('Resource load failure', request.resourceType(), request.failure()?.errorText)
	})
	return writes
}

async function reorder(p, lane, movingId, anchorId) {
	const handle = lane.locator('[data-move="' + movingId + '"]')
	const anchor = card(lane, anchorId).locator('xpath=ancestor::*[@data-row]')
	await expect(handle).toBeInViewport()
	await expect(anchor).toBeInViewport()
	const from = await handle.boundingBox()
	const to = await anchor.boundingBox()
	await p.mouse.move(from.x + from.width / 2, from.y + from.height / 2)
	await p.mouse.down()
	await p.mouse.move(to.x + to.width / 2, to.y + to.height / 4, { steps: 6 })
	await expect(p.locator('.ba-drop')).toBeVisible()
	await p.mouse.up()
	await expect(p.locator('.ba-drop')).toHaveCount(0)
}

async function scrollAfterHold(p, title, lane) {
	await expect(title).toBeInViewport()
	const viewport = lane.locator('[data-viewport]')
	const point = await title.boundingBox()
	const top = await viewport.evaluate((node) => node.scrollTop)
	const client = await p.context().newCDPSession(p)
	const event = (type, dy = 0) => client.send('Input.dispatchTouchEvent', {
		type, touchPoints: type === 'touchEnd' ? [] : [{ x: point.x + point.width / 2, y: point.y + point.height / 2 + dy }],
	})
	await event('touchStart')
	await p.waitForTimeout(600)
	await expect(p.locator('.ba-drop, dialog[open]')).toHaveCount(0)
	for (let i = 1; i <= 10; i++) await event('touchMove', -i * 17)
	await event('touchEnd')
	await expect.poll(() => viewport.evaluate((node) => node.scrollTop)).toBeGreaterThan(top + 50)
	await expect(p.locator('.ba-drop, dialog[open]')).toHaveCount(0)
	await client.detach()
}

async function groupMovement(owner, { primary, later, tasks, view, boardURL }) {
	const { p } = owner
	const parent = tasks[0]
	const children = [tasks[3], tasks[4]]
	for (const child of children)
		await request(owner, '/tasks/' + parent.id + '/relations', { other_task_id: child.id, relation_kind: 'subtask' })
	await p.goto(boardURL)
	const groups = button(p, 'Groups')
	await groups.click()
	const lane = column(p, primary.id)
	const review = column(p, later.id)
	const context = lane.locator('article.context')
	const parentCard = review.locator('[data-card="' + parent.id + '"]')
	const title = 'Edited after a different tab moved the task'
	await expect(context).toContainText(title)
	await expect(context).toContainText('In column 0/2')
	await expect(context).toContainText('Across board 0/2')
	await button(context, 'Collapse ' + title).press('Enter')
	for (const child of children) await expect(card(lane, child.id)).toHaveCount(0)
	await button(context, 'Expand ' + title).press('Space')
	await card(lane, children[0].id).press('Alt+m')
	await p.getByRole('dialog', { name: 'Move task' }).getByRole('button', { name: /Field review/ }).click()
	await expect(card(review, children[0].id)).toBeFocused()
	await expect(context).toHaveCount(0)
	await expect(parentCard).toContainText('In column 0/1')
	await expect(parentCard).toContainText('Across board 0/2')
	await card(lane, children[1].id).click({ modifiers: ['Control'] })
	await expect(parentCard).toContainText('Across board 1/2')
	assert.equal((await request(owner, '/tasks/' + children[1].id)).done, true)
	await expect(card(column(p, view.done_bucket_id), children[1].id)).toHaveCount(1)
	await button(parentCard, 'Focus this family').press('Enter')
	await expect(p.locator('.ba-banner').getByRole('heading', { name: title })).toBeFocused()
	await expect(p.locator('[data-card]')).toHaveCount(3)
	await p.screenshot({ path: join(folder, 'cross-column-family.png') })
	await p.keyboard.press('Escape')
	await expect(button(parentCard, 'Focus this family')).toBeFocused()
	console.log('PASS cross-column context and collapse, keyboard moving a child, global progress after completion, keyboard family focus and return')
}

async function scenario(owner, view) {
	const { p } = owner
	const boardPath = source + '/views/' + view.id
	const boardURL = base + source + '/' + view.id
	const list = boardPath + '/buckets/tasks'
	const initial = await request(owner, boardPath + '/buckets')
	const primary = initial.items.find(({ id }) => id === view.default_bucket_id) ?? initial.items[0]
	const later = await request(owner, boardPath + '/buckets', { title: 'Field review' })
	const bucketTasks = (id) => boardPath + '/buckets/' + id + '/tasks'
	const { tasks } = await request(owner, source + '/tasks/bulk', { tasks: Array.from({ length: 32 }, (_, i) => ({
		bucket_id: primary.id,
		title: i === 0 ? 'Read measured baseline' : 'Checkpoint ' + (i + 1),
	})) })
	const writes = watchWrites(p)
	let fault = 503
	const route = new RegExp(list + '(?:\\?|$)')
	await p.route(route, (route) => fault
		? route.fulfill({ status: fault, contentType: 'application/json', body: '{}' })
		: route.continue())
	await p.emulateMedia({ reducedMotion: 'reduce' })
	await p.goto(boardURL)
	await expect(button(p, 'Retry')).toBeVisible()
	await expect(p.locator('[data-board]')).toHaveCount(0)
	fault = 0
	await button(p, 'Retry').click()
	const lane = column(p, primary.id)
	const load = button(lane, 'Load more')
	await expect(load).toBeVisible()
	let failSecond = true
	await p.route(new RegExp(boardPath + '/tasks\\?.*page=2'), (route) => failSecond
		? route.fulfill({ status: 503, contentType: 'application/json', body: '{}' })
		: route.continue())
	await load.click()
	await expect(lane.getByRole('alert')).toContainText(/load/i)
	await expect(lane.getByText('Loaded 25/32')).toBeVisible()
	failSecond = false
	await button(lane, 'Retry').press('Enter')
	await expect(load).toHaveCount(0)
	await expect(lane.locator('[data-row="25"] [data-open]')).toBeFocused()
	await p.keyboard.press('End')
	const last = lane.locator('[data-row="31"] [data-open]')
	await expect(last).toBeFocused()
	await reorder(p, lane, tasks[31].id, tasks[28].id)
	const pageTwo = async () => (await request(owner, list + '?page=2&per_page=25')).items
		.find(({ id }) => id === primary.id).tasks.map(({ id }) => id)
	await expect.poll(pageTwo).toEqual([25, 26, 27, 31, 28, 29, 30].map((i) => tasks[i].id))
	assert.deepEqual(writes.splice(0), [{ method: 'PUT', path: '/api/v2' + bucketTasks(primary.id) }])
	await expect.poll(() => lane.locator('[data-row="28"] [data-open]').getAttribute('data-open')).toBe(String(tasks[31].id))
	await last.press('Home')
	await expect(lane.locator('[data-row="0"] [data-open]')).toBeFocused()

	const first = card(p, tasks[0].id)
	await first.press('F2')
	const edit = lane.locator('textarea[aria-label="Task title"]')
	await edit.fill('Draft title across a failed load')
	const control = card(p, tasks[1].id)
	await expect(control).toBeVisible()
	fault = 503
	await control.click({ modifiers: ['Control'] })
	const panel = p.locator('.recovery')
	await expect(panel).toBeVisible()
	await expect(p.locator('[data-board]')).toHaveAttribute('inert', '')
	await expect(edit).toHaveValue('Draft title across a failed load')
	await p.keyboard.press('Alt+n')
	await p.keyboard.press('Enter')
	assert.equal(writes.length, 1)
	await p.screenshot({ path: join(folder, 'draft-retained.png') })
	fault = 0
	await button(panel, 'Refresh').click()
	await expect(p.locator('[data-board]')).not.toHaveAttribute('inert', '')
	await expect(edit).toHaveValue('Draft title across a failed load')
	await edit.press('Enter')
	await expect(first).toHaveText('Draft title across a failed load')
	assert.equal((await request(owner, '/tasks/' + tasks[0].id)).title, 'Draft title across a failed load')
	assert.equal(writes.length, 2)

	const destination = column(p, later.id)
	const collapse = destination.locator('[data-fold]')
	await collapse.click()
	await expect(destination.locator('[data-viewport]')).toHaveCount(0)
	await first.press('Alt+m')
	const picker = p.getByRole('dialog', { name: 'Move task' })
	await expect(picker).toBeVisible()
	await picker.getByRole('button', { name: /Field review/ }).click()
	await expect(destination.locator('[data-viewport]')).toBeVisible()
	const moved = card(destination, tasks[0].id)
	await expect(moved).toBeFocused()
	assert.equal((await request(owner, list)).items.find(({ id }) => id === later.id).tasks[0].id, tasks[0].id)
	await p.screenshot({ path: join(folder, 'unfolded-destination.png') })

	let failRefresh = 503
	await p.unroute(route)
	await p.route(route, (route) => failRefresh
		? route.fulfill({ status: failRefresh, contentType: 'application/json', body: '{}' })
		: route.continue())
	await p.context().setOffline(true)
	await expect(panel).toBeVisible()
	await expect(button(panel, 'Refresh')).toBeDisabled()
	await p.context().setOffline(false)
	await expect(button(panel, 'Refresh')).toBeEnabled()
	failRefresh = 403
	await button(panel, 'Refresh').click()
	await expect(p.getByText('This account does not have access.')).toBeVisible()
	await expect(p.locator('[data-card]')).toHaveCount(0)
	await expect(p.getByText('Draft title across a failed load', { exact: true })).toHaveCount(0)
	failRefresh = 0
	await button(p, 'Retry').click()
	await expect(p.locator('[data-board]')).toBeVisible()
	await expect(p.locator('[data-board]')).not.toHaveAttribute('inert', '')
	await p.locator('[data-station="' + later.id + '"]').click()
	await moved.press('F2')
	await destination.locator('.inline-editor textarea').fill('Edited after a different tab moved the task')
	await request(owner, bucketTasks(primary.id), { task_id: tasks[0].id, from_bucket_id: later.id, before_task_id: tasks[2].id }, 'PUT')
	await p.context().setOffline(true)
	await expect(panel).toBeVisible()
	await p.context().setOffline(false)
	await expect(panel).toHaveCount(0)
	await p.locator('[data-station="' + primary.id + '"]').click()
	await card(lane, tasks[0].id).press('F2')
	await expect(edit).toHaveValue('Edited after a different tab moved the task')
	await edit.press('Enter')
	await expect(card(lane, tasks[0].id)).toHaveText('Edited after a different tab moved the task')
	assert.equal(writes.length, 4)
	assert.equal((await request(owner, '/tasks/' + tasks[0].id)).title, 'Edited after a different tab moved the task')
	await request(owner, bucketTasks(later.id), { task_id: tasks[0].id, from_bucket_id: primary.id }, 'PUT')
	console.log('PASS desktop scoped page retry focus and real dense reorder, edit retained across 503/offline and external move, blocked writes, denied data removal and keyboard movement to a folded destination')

	const mobile = await account(390, 'mapper')
	const mobileLane = column(mobile.p, primary.id)
	const mobileWrites = watchWrites(mobile.p)
	await mobile.p.goto(boardURL + '?bucket=' + primary.id)
	await scrollAfterHold(mobile.p, card(mobileLane, tasks[2].id), mobileLane)
	assert.deepEqual(mobileWrites, [])
	await mobile.p.screenshot({ path: join(folder, 'touch-hold-and-scroll-390.png') })
	await mobile.ctx.close()
	console.log('PASS native 390px title hold followed by scrolling without opening or reordering a card')

	const access = source + '/users/visitor'
	const grant = (permission) => request(owner, access, { username: 'visitor', permission }, 'PUT')
	await grant(1)
	const editor = await account(1366, 'visitor', 910)
	const editorCard = card(editor.p, tasks[0].id)
	const editorWrites = watchWrites(editor.p)
	await editor.p.goto(boardURL + '?bucket=' + later.id)
	await editorCard.press('F2')
	const editorDraft = editor.p.locator('.inline-editor textarea')
	await editorDraft.fill('Unsaved before access became read-only')
	let catalogUnavailable = true
	let failures = 0
	await editor.p.route(/\/api\/v2\/projects\?/, (route) => {
		if (!catalogUnavailable) return route.continue()
		failures++
		return route.fulfill({ status: 503, contentType: 'application/json', body: '{}' })
	})
	await editor.ctx.setOffline(true)
	const editorPanel = editor.p.locator('.recovery')
	await expect(editorPanel).toBeVisible()
	await editor.ctx.setOffline(false)
	await expect.poll(() => failures).toBeGreaterThan(0)
	await expect(button(editorPanel, 'Refresh')).toBeEnabled()
	await expect(editorDraft).toHaveValue('Unsaved before access became read-only')
	await expect(editor.p.locator('[data-board]')).toHaveAttribute('inert', '')
	await grant(0)
	catalogUnavailable = false
	await button(editorPanel, 'Refresh').click()
	await expect(editorPanel).toHaveCount(0)
	await expect(editorDraft).toHaveCount(0)
	await expect(editorCard).toHaveText('Edited after a different tab moved the task')
	await expect(editor.p.locator('[data-move]')).toHaveCount(0)
	assert.deepEqual(editorWrites, [])
	await editor.ctx.close()
	console.log('PASS isolated catalog 503 retains draft and genuine share downgrade removes write controls before resuming')

	const reader = await account(320, 'visitor', 790)
	await reader.p.emulateMedia({ reducedMotion: 'reduce' })
	await reader.p.goto(boardURL + '?bucket=' + later.id)
	await expect(card(reader.p, tasks[0].id)).toBeInViewport()
	await expect(reader.p.locator('[data-move]')).toHaveCount(0)
	await expect(reader.p.getByRole('button', { name: /新建任务|新建栏目/ })).toHaveCount(0)
	const readerWrites = watchWrites(reader.p)
	await card(reader.p, tasks[0].id).press('F2')
	await card(reader.p, tasks[0].id).press('Alt+m')
	await expect(reader.p.locator('.inline-editor, dialog[open]')).toHaveCount(0)
	assert.deepEqual(readerWrites, [])
	await request(reader, bucketTasks(primary.id), { task_id: tasks[0].id, from_bucket_id: later.id }, 'PUT', 403)
	assert.equal((await request(owner, list)).items.find(({ id }) => id === later.id).tasks[0].id, tasks[0].id)
	await reader.p.addStyleTag({ content: 'html { font-size: 200% !important }' })
	assert.equal(await reader.p.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true)
	await reader.p.screenshot({ path: join(folder, 'read-only-320-text-200.png') })
	await request(owner, access, undefined, 'DELETE', 204)
	await reader.p.reload()
	await expect(reader.p.locator('[data-board]')).toHaveCount(0)
	await expect(reader.p.getByText('Edited after a different tab moved the task', { exact: true })).toHaveCount(0)
	await reader.ctx.close()
	console.log('PASS mobile read-only destination, text enlargement and actual server permission revocation')
	await groupMovement(owner, { primary, later, tasks, view, boardURL })
}

try {
	const owner = await account(1366, 'mapper', 910)
	const { views } = await request(owner, source)
	await scenario(owner, views.find(({ view_kind }) => view_kind === 'kanban'))
	assert.deepEqual(errors, [])
} finally {
	await browser.close()
}
