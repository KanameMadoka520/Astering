import assert from 'node:assert/strict'
import { join } from 'node:path'
import { chromium, expect } from '@playwright/test'

const {
	LAB_ORIGIN: base, LAB_DATABASE: database, APP_EVIDENCE: folder,
	APP_VERSION: version, BOARD_HIERARCHY_CASE: suite, BOARD_FIXTURE: raw, SYNTHETIC_LAB_LOGIN: password,
} = process.env
assert.match(base, /^http:\/\/127\.0\.0\.1:[1-9]\d+$/)
assert.match(database, /^rehearsal_[0-9a-f]{12}_b$/)
assert(password && !process.env.DATABASE_URL)
const fixture = JSON.parse(raw)
assert(Object.values(fixture).every(Number.isSafeInteger))
const legacy = version === 'legacy'
const api = base + '/api/v2'
const browser = await chromium.launch({ executablePath: process.env.BROWSER_PATH })
const outside = []

async function actor(width, username = 'reader', lang = 'en') {
	const phone = width < 500
	const ctx = await browser.newContext({ viewport: { width, height: 900 }, hasTouch: phone, isMobile: phone, serviceWorkers: 'block' })
	await ctx.route('**/*', (route) => {
		if (new URL(route.request().url()).origin === base) return route.continue()
		outside.push('outbound browser request')
		return route.abort()
	})
	const login = await ctx.request.post(api + '/login', { data: { username, password } })
	assert.equal(login.status(), 200)
	const { token } = await login.json()
	const headers = { Authorization: 'Bearer ' + token }
	async function apiCall(path, options = {}, expected = [200]) {
		const response = await ctx.request.fetch(api + path, { ...options, headers: { ...headers, ...options.headers } })
		assert(expected.includes(response.status()), `${options.method ?? 'GET'} ${path} returned ${response.status()}`)
		return response
	}
	const read = async (path) => (await apiCall(path)).json()
	const { id } = await read('/user')
	const page = await ctx.newPage()
	await page.addInitScript(({ base, token, id, lang }) => {
		localStorage.setItem('API_URL', base)
		if (token) localStorage.setItem('token', token)
		for (const hint of ['auto', 'en', 'zh-CN']) localStorage.setItem('astering.ui.person.' + id + '.lang.' + hint, lang)
	}, { base, token: legacy ? token : '', id, lang })
	return { ctx, page, apiCall, read, press: (locator) => phone ? locator.tap() : locator.click() }
}

function card(root, id) {
	return root.locator(legacy ? `.kanban-tree-row[data-tree-task="${id}"]` : `[data-card="${id}"]`)
}

function lane(page, title) {
	return legacy
		? page.locator('.kanban .bucket').filter({ has: page.locator('.bucket-header', { hasText: title }) })
		: page.getByRole('region', { name: title, exact: true })
}

async function waitForBoard(page, visible, press) {
	const recovery = page.getByRole('button', { name: /Reload (this )?page|重新加载/ })
	await expect(visible.or(recovery).filter({ visible: true }).first()).toBeVisible()
	if (await recovery.isVisible()) {
		console.log(version, 'startup reported unavailable resources; reloaded once with the page control')
		await press(recovery)
	}
	await expect(visible).toBeVisible()
}

async function groups({ page, press }, project, view) {
	const control = page.getByRole('button', { name: 'Groups', exact: true })
	const display = page.getByRole('button', { name: 'Display settings', exact: true })
	await page.goto(base + `/projects/${project}/${view}`)
	const recovery = page.getByRole('button', { name: /Reload (this )?page|重新加载/ })
	await expect(control.or(display).or(recovery).filter({ visible: true }).first()).toBeVisible()
	if (await recovery.isVisible()) {
		console.log(version, 'startup reported missing resources; clicked its reload control once')
		await press(recovery)
		await expect(control.or(display).filter({ visible: true }).first()).toBeVisible()
	}
	if (await control.isVisible()) {
		if (await control.getAttribute('aria-pressed') !== 'true') await press(control)
		await expect(control).toHaveAttribute('aria-pressed', 'true')
	} else {
		await press(display)
		const dialog = page.getByRole('dialog', { name: 'Display settings', exact: true })
		const grouped = dialog.getByRole('checkbox', { name: 'Group by parent', exact: true })
		if (!await grouped.isChecked()) await press(grouped)
		await expect(grouped).toBeChecked()
		await press(dialog.getByRole('button', { name: 'Close', exact: true }))
	}
}

const task = (id) => `/tasks/${id}`
const buckets = (id, view) => `/projects/${id}/views/${view}/buckets/tasks`
const reopen = (owner, id) => owner.apiCall(task(id), {
	method: 'PATCH',
	headers: { 'Content-Type': legacy ? 'application/json-patch+json' : 'application/merge-patch+json' },
	data: legacy ? [{ op: 'replace', path: '/done', value: false }] : { done: false },
})

async function overlapping() {
	const owner = await actor(1440)
	const { page, read, press } = owner
	const { source, view, active, finished, parent } = fixture
	const membership = await read(buckets(source, view))
	assert(membership.items.find((column) => column.title === 'Open').tasks.some(({ id }) => id === active))
	assert(membership.items.find((column) => column.title === 'All').tasks.some(({ id }) => id === active))
	assert((await read(task(finished))).done)
	await groups(owner, source, view)
	const open = lane(page, 'Open')
	const all = lane(page, 'All')
	await expect(card(open, active)).toHaveCount(1)
	await expect(card(all, active)).toHaveCount(1)
	await expect(card(open, finished)).toHaveCount(0)
	await expect(card(all, finished)).toHaveCount(1)
	await expect(card(all, parent)).toContainText(legacy ? '1 of 2 direct subtasks done' : 'Across board 1/2')
	await expect(page.locator(legacy ? '.kanban-tree-row select' : '[data-card] [data-move]')).toHaveCount(0)
	const complete = card(open, active).getByRole('checkbox')
	await expect(complete).toBeVisible()
	await page.screenshot({ path: join(folder, 'overlapping-groups-1440.png') })
	await press(complete)
	await expect.poll(async () => (await read(task(active))).done).toBe(true)
	if (legacy && await card(open, active).count()) {
		console.log(version, 'completed card still visible in open column until the next board read')
		await page.reload()
	}
	await expect(card(open, active)).toHaveCount(0)
	await expect(card(all, active)).toHaveCount(1)
	await expect(card(all, parent)).toContainText(legacy ? '2 of 2 direct subtasks done' : 'Across board 2/2')
	await owner.ctx.close()
	console.log(version, 'overlapping filters keep both cards and recompute cross-column membership after actual completion PASS')
}

async function sourcePermissions() {
	const owner = await actor(390)
	const friend = await actor(390, 'editor')
	const { page, read, press } = owner
	const { active, shared, virtual, saved, auxiliary } = fixture
	const membership = await read(buckets(virtual, saved))
	assert(membership.items.some((column) => column.tasks.some(({ id }) => id === active)))
	assert(membership.items.some((column) => column.tasks.some(({ id }) => id === shared)))
	await groups(owner, virtual, saved)
	const editable = card(page, active)
	const readonly = card(page, shared)
	await expect(editable.getByRole('checkbox')).toBeVisible()
	await expect(readonly).toBeVisible()
	await expect(readonly.getByRole('checkbox')).toHaveCount(0)
	if (legacy) await expect(readonly.locator('.kanban-tree-check')).toHaveAttribute('aria-label', 'Not completed')
	else await expect(readonly.locator('.status')).toHaveAttribute('title', 'Open')
	await page.screenshot({ path: join(folder, 'mixed-source-groups-390.png') })
	await press(editable.getByRole('checkbox'))
	await expect.poll(async () => (await read(task(active))).done).toBe(true)
	if (legacy && await editable.count()) {
		console.log(version, 'completed card still visible in the personal open filter until the next board read')
		await page.reload()
		await expect(readonly).toBeVisible()
	}
	await expect(editable).toHaveCount(0)
	assert.equal((await friend.read(task(shared))).done, false)
	await friend.apiCall(`/projects/${auxiliary}/users/reader`, { method: 'DELETE' }, [204])
	const refresh = page.waitForResponse((response) => new URL(response.url()).pathname === '/api/v2' + buckets(virtual, saved))
	await page.reload()
	assert((await refresh).ok())
	await expect(readonly).toHaveCount(0)
	await expect(page.getByText('Matching read-only child', { exact: true })).toHaveCount(0)
	await owner.apiCall(task(shared), {}, [403, 404])
	assert.equal((await friend.read(task(shared))).done, false)
	// Restore the writable fixture for the separate overlap workflow.
	await reopen(owner, active)
	await owner.ctx.close()
	await friend.ctx.close()
	console.log(version, 'personal group completion honors the real source role and removes the revoked task PASS')
}

async function relationLinks() {
	for (const width of [1440, 390]) {
		const owner = await actor(width)
		const { page, read, press } = owner
		const { source, view, board, table, primary, alternate, active, leaf, plain, hidden } = fixture
		const list = base + `/projects/${source}/${view}`
		const direct = (id) => legacy
			? page.locator('.tasks [data-task-id="' + id + '"]')
			: page.locator('.views [data-row="' + id + '"]')
		const names = (row, title) => legacy
			? row.getByRole('link', { name: title, exact: true })
			: row.getByRole('button', { name: title, exact: true })
		const child = direct(active)
		const visible = names(child, 'Design work')
		const descendants = direct(leaf)
		await page.goto(list)
		const recovery = page.getByRole('button', { name: /Reload (this )?page|重新加载/ })
		await expect(visible.or(recovery).filter({ visible: true }).first()).toBeVisible()
		if (await recovery.isVisible()) await press(recovery)
		await expect(visible).toBeVisible()
		await expect(visible).toHaveCount(1)
		await expect(descendants).toBeVisible()
		await expect(direct(plain)).toBeVisible()
		const fold = (closed) => direct(primary).getByRole('button', {
			name: (closed ? 'Expand' : 'Collapse') + (legacy ? ' subtasks of Launch plan' : ' Launch plan'), exact: true,
		})
		if (!legacy) {
			const groups = page.getByRole('button', { name: 'Group by parent', exact: true })
			if (await groups.getAttribute('aria-pressed') !== 'true') await press(groups)
		}
		const parent = (title) => names(child, 'Parent: ' + title)
		await page.screenshot({ path: join(folder, 'parents-in-list-' + width + '.png') })
		if (!legacy) {
			const group = child.locator('[data-parents] summary')
			await expect(group).toBeVisible()
			if (width === 1440) await group.press('Enter')
			else await press(group)
		}
		await expect(parent('Launch plan')).toBeVisible()
		await expect(parent('Second parent plan')).toBeVisible()
		await expect(page.getByText('Private parent sentinel', { exact: false })).toHaveCount(0)
		await owner.apiCall(task(hidden), {}, [403, 404])
		assert.deepEqual((await read(task(active))).related_tasks.parenttask.map(({ id }) => id).sort(), [primary, alternate].sort())
		if (width === 1440) await parent('Second parent plan').press('Enter')
		else await press(parent('Second parent plan'))
		await expect(page.getByRole('heading', { name: 'Second parent plan', exact: true })).toBeVisible()
		assert.match(page.url(), new RegExp(`(?:/tasks/${alternate}\\b|[?&]task=${alternate}(?:&|$))`))
		if (legacy) await page.goto(list)
		else {
			await page.keyboard.press('Escape')
			await expect(visible).toBeFocused()
		}
		await press(fold(false))
		await expect(visible).toHaveCount(0)
		await expect(direct(plain)).toBeVisible()
		await press(fold(true))
		await expect(visible).toHaveCount(1)
		await expect(descendants).toBeVisible()
		const leaves = descendants.locator(legacy ? '.fancy-checkbox' : 'button.state')
		await press(leaves)
		await expect.poll(async () => (await read(task(leaf))).done).toBe(true)
		await expect(child).toContainText(legacy ? 'Subtasks 1/1 done' : '1 / 1')
		assert.equal((await read(task(active))).done, false)
		await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width + 1)
		const preview = (row) => row.locator('.subtasks-preview')
		const boardPath = base + `/projects/${source}/${board}`
		await page.goto(boardPath)
		const boardChild = legacy ? page.locator(`.kanban .task[data-task-id="${active}"]`) : card(page, active)
		await expect(boardChild).toBeVisible()
		if (legacy) await expect(boardChild).toContainText('Parent: Launch plan')
		else await expect(boardChild.getByRole('button', { name: 'Launch plan', exact: true })).toBeVisible()
		await press(preview(boardChild).locator('summary'))
		await expect(preview(boardChild)).toContainText('Review draft')
		await expect(page).toHaveURL(boardPath)
		await page.screenshot({ path: join(folder, 'hierarchy-board-' + width + '.png') })
		const tablePath = base + `/projects/${source}/${table}`
		const tableChild = legacy ? page.locator('tbody tr').filter({ has: names(page, 'Design work') })
			: page.locator(`tbody tr[data-row="${active}"]`)
		await page.goto(tablePath)
		await expect(tableChild).toBeVisible()
		if (legacy) await expect(tableChild).toContainText('Parent: Launch plan')
		else await expect(tableChild.locator('button.title small')).toContainText('Launch plan')
		await press(preview(tableChild).locator('summary'))
		await expect(preview(tableChild)).toContainText('Review draft')
		await expect(page).toHaveURL(tablePath)
		await page.reload()
		await expect(preview(tableChild).locator('summary')).toContainText(legacy ? 'Subtasks 1/1 done' : '1/1')
		await page.screenshot({ path: join(folder, 'hierarchy-table-' + width + '.png') })
		await reopen(owner, leaf)
		await owner.ctx.close()
		console.log(version, width, 'two visible parent destinations, private parent omitted; completed grandchild expands across list, board, and table PASS')
	}
}

async function detachOnBoard() {
	for (const width of [1440, 390]) {
		const owner = await actor(width)
		const { ctx, page, read, press, apiCall } = owner
		const { project, board, table, parent, child, other, member } = fixture
		const address = base + `/projects/${project}/${board}`
		const root = page.locator(legacy ? '.kanban' : '[data-track]')
		const item = (id) => legacy ? root.locator(`.task[data-task-id="${id}"]`) : card(root, id)
		const parentCard = item(parent)
		const childCard = item(child)
		const title = parentCard.getByRole(legacy ? 'link' : 'button', { name: 'Parent work', exact: true })
		const parentMarker = legacy ? '.task-hierarchy-summary' : '[data-parent-hint]'
		const preview = (row) => row.locator('.subtasks-preview')
		const modal = legacy ? page.locator('.task-view') : page.getByRole('dialog', { name: 'Task details', exact: true })
		const path = `/api/v2/tasks/${parent}/relations/subtask/${child}`
		const writes = []
		const replies = []
		function businessWrite(request) {
			return ['POST', 'PUT', 'PATCH', 'DELETE'].includes(request.method())
				&& /^\/api\/v2\/(tasks|projects)(\/|$)/.test(new URL(request.url()).pathname)
		}
		page.on('request', (request) => {
			if (businessWrite(request)) writes.push([request.method(), new URL(request.url()).pathname])
		})
		page.on('response', (response) => {
			if (new URL(response.url()).pathname === path && response.request().method() === 'DELETE')
				replies.push(response.status())
		})
		const links = (entry, kind) => (entry.related_tasks?.[kind] ?? []).map(({ id }) => id)
		async function checkStored(detached) {
			const [rootTask, childTask, unrelated, nearby] = await Promise.all([parent, child, other, member].map((id) => read(task(id))))
			assert.deepEqual(links(rootTask, 'subtask'), detached ? [] : [child])
			assert.deepEqual(links(childTask, 'parenttask'), detached ? [] : [parent])
			assert.deepEqual(links(unrelated, 'subtask'), [member])
			assert.deepEqual(links(nearby, 'parenttask'), [other])
			assert.deepEqual([rootTask, childTask, unrelated, nearby].map(({ id }) => id), [parent, child, other, member])
			assert([rootTask, childTask, unrelated, nearby].every(({ done, project_id }) => !done && project_id === project))
		}
		async function ready(locator) {
			const retry = page.getByRole('button', { name: /Reload (this )?page|重新加载/ })
				.or(page.locator('.kanban-view > .load-error').getByRole('button', { name: /^(Retry|重试)$/ }))
				.filter({ visible: true }).first()
			await expect(locator.or(retry).filter({ visible: true }).first()).toBeVisible()
			if (await retry.isVisible()) await press(retry)
			await expect(locator).toBeVisible()
		}
		try {
			if (width === 390) {
				await apiCall(task(parent) + '/relations', {
					method: 'POST', data: { other_task_id: child, relation_kind: 'subtask' },
				}, [201])
			}
			await checkStored(false)
			const tableRow = page.locator('tbody tr').filter({
				has: page.getByRole(legacy ? 'link' : 'button', { name: 'Parent work', exact: true }),
			})
			await page.goto(base + `/projects/${project}/${table}`)
			await ready(tableRow)
			await press(preview(tableRow).locator('summary'))
			await expect(preview(tableRow)).toContainText('Child work')
			await page.screenshot({ path: join(folder, 'table-subtask-before-unlink-' + width + '.png') })
			await page.goto(address)
			await ready(title)
			await expect(childCard.locator(parentMarker)).toContainText('Parent work')
			const summary = preview(parentCard).locator('summary')
			await press(legacy ? summary : summary.locator('svg'))
			await expect(preview(parentCard)).toContainText('Child work')
			await expect(modal).toHaveCount(0)
			await expect(page).toHaveURL(address)
			if (width === 1440) {
				await summary.click({ modifiers: ['ControlOrMeta'] })
				await expect(preview(parentCard)).not.toHaveAttribute('open', '')
				await summary.press('Enter')
				await expect(preview(parentCard)).toHaveAttribute('open', '')
				if (!legacy) await summary.locator('svg').dispatchEvent('click', { bubbles: true, ctrlKey: true })
				assert.deepEqual(writes, [])
				await expect(modal).toHaveCount(0)
			}
			await page.evaluate(() => (window.boardUnlinkDocument = true))
			await title.evaluate((node) => (node.dataset.unlinkOrigin = 'original'))
			await press(title)
			await expect(modal).toBeVisible()
			const remove = legacy ? modal.locator('.task-relations .remove') : modal.getByRole('button', { name: 'Unlink Child work', exact: true })
			const prompt = legacy ? page.getByRole('dialog', { name: 'Delete Task Relation', exact: true }) : modal.locator('.links .composer')
			await press(remove)
			await expect(prompt).toContainText('Child work')
			await press(prompt.getByRole('button', { name: 'Cancel', exact: true }))
			await expect(prompt).toHaveCount(0)
			assert.deepEqual(writes, [])
			await checkStored(false)
			await press(remove)
			await expect(prompt).toContainText('Child work')
			await page.screenshot({ path: join(folder, 'unlink-preview-' + width + '.png') })
			const confirm = prompt.getByRole('button', { name: legacy ? 'Remove relation' : 'Confirm', exact: true })
			if (width === 1440) {
				await confirm.focus()
				await confirm.press('Enter')
			} else await press(confirm)
			await expect.poll(() => replies).toEqual([204])
			await expect(prompt).toHaveCount(0)
			await expect(modal).toBeVisible()
			await page.keyboard.press('Escape')
			await expect(modal).toHaveCount(0)
			await expect(page).toHaveURL(address)
			assert(await page.evaluate(() => window.boardUnlinkDocument))
			await expect(title).toBeVisible()
			await expect(preview(parentCard)).toHaveCount(0)
			await expect(childCard).toBeVisible()
			await expect(childCard.locator(parentMarker)).toHaveCount(0)
			await expect(preview(item(other))).toBeVisible()
			if (!legacy) {
				await expect(title).toHaveAttribute('data-unlink-origin', 'original')
				await expect(title).toBeFocused()
			}
			await checkStored(true)
			await page.screenshot({ path: join(folder, 'board-after-unlink-' + width + '.png') })
			await page.reload()
			await ready(title)
			await expect(preview(parentCard)).toHaveCount(0)
			await expect(childCard.locator(parentMarker)).toHaveCount(0)
			await expect(preview(item(other))).toBeVisible()
			await page.goto(base + `/projects/${project}/${table}`)
			await ready(tableRow)
			await expect(preview(tableRow)).toHaveCount(0)
			assert.deepEqual(writes, [['DELETE', path]])
			console.log(version, width, 'confirmed one actual unlink; both original records and unrelated relation persist, same-document board and reloaded table reflect the change')
		} finally {
			await ctx.close()
		}
	}
}

async function boardParentHints() {
	for (const width of [1440, 390]) {
		const owner = await actor(width)
		const { page, read, press } = owner
		const { source, board, primary, alternate, active, hidden } = fixture
		const address = base + `/projects/${source}/${board}`
		await groups(owner, source, board)
		const grouped = card(page, active)
		await expect(grouped).toBeVisible()
		await page.screenshot({ path: join(folder, 'board-alternate-parent-' + width + '.png') })
		await expect(grouped.getByText('Also a subtask of Second parent plan', { exact: true })).toBeVisible()
		await expect(grouped).toHaveCount(1)
		await expect(page.getByText('Private parent sentinel', { exact: false })).toHaveCount(0)
		await owner.apiCall(task(hidden), {}, [403, 404])
		assert.deepEqual((await read(task(active))).related_tasks.parenttask.map(({ id }) => id).sort(), [primary, alternate].sort())

		const display = page.getByRole('button', { name: 'Display settings', exact: true })
		async function setHints(enabled) {
			if (legacy) {
				const toggle = page.getByRole('button', { name: 'Show parent tasks', exact: true })
				if ((await toggle.getAttribute('aria-pressed') === 'true') !== enabled) await press(toggle)
				await expect(toggle).toHaveAttribute('aria-pressed', String(enabled))
				return
			}
			await press(display)
			const dialog = page.getByRole('dialog', { name: 'Display settings', exact: true })
			const toggle = dialog.getByRole('checkbox', { name: 'Show parents', exact: true })
			if (await toggle.isChecked() !== enabled) await press(toggle)
			await expect(toggle).toBeChecked({ checked: enabled })
			await press(dialog.getByRole('button', { name: 'Close', exact: true }))
		}
		if (legacy) {
			const cards = page.getByRole('button', { name: 'Cards', exact: true })
			await press(cards)
			await expect(cards).toHaveAttribute('aria-pressed', 'true')
		}
		const child = legacy ? page.locator('.kanban .task[data-task-id="' + active + '"]') : grouped
		const hint = child.locator(legacy ? '.parent-task-link' : '[data-parent-hint]').first()
		await expect(hint).toBeVisible()
		const initialHeight = (await child.boundingBox()).height
		await setHints(false)
		await expect(hint).toHaveCount(0)
		await expect(child).toBeVisible()
		assert((await child.boundingBox()).height < initialHeight)
		await page.reload()
		await expect(page).toHaveURL(address)
		await expect(child).toBeVisible()
		await expect(hint).toHaveCount(0)
		assert.deepEqual((await read(task(active))).related_tasks.parenttask.map(({ id }) => id).sort(), [primary, alternate].sort())
		await setHints(true)
		await expect(hint).toBeVisible()
		await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width + 1)
		await owner.ctx.close()
		console.log(version, width, 'authorized alternate parent named in the group, hints reversible and persisted, relationships unchanged')
	}
}

const phaseTitle = '【第三阶段·角色剧情】全部视频与配乐整理'
const chinese = [
	'【第三阶段·角色剧情】视频制作：第十二集 结局分支 A（夜之章）',
	'【第三阶段·角色剧情】视频制作：第十二集 结局分支 B（晨之章）',
]

async function wideGroups() {
	const owner = await actor(1440)
	const { ctx, page, press, read } = owner
	const { project, view, phase, review_parent: reviewParent, visual_review: visualReview, loop_x: loopX, loop_y: loopY, movable } = fixture
	const production = lane(page, 'Production')
	const review = lane(page, 'Review')
	const published = lane(page, 'Published')
	const context = production.locator(legacy ? '.kanban-tree-context' : 'article.context').filter({ hasText: phaseTitle })
	const family = legacy ? page.locator('.kanban-focus-bar') : page.locator('.ba-banner').filter({ hasText: 'Phase B' })
	const rows = (column) => column.locator(legacy ? '.kanban-tree-row' : '[data-card]')
	const count = async (column, n, contextRows = 0) => {
		if (legacy || n === 0) await expect(rows(column)).toHaveCount(n)
		else await expect(column.locator(`[aria-setsize="${n + contextRows}"]`).first()).toBeVisible()
	}
	const namedButton = (root, verb) => root.getByRole('button', { name: new RegExp('^' + verb + ' ') })
	try {
		await groups(owner, project, view)
		await expect(context.getByText(phaseTitle, { exact: true })).toBeVisible()
		await expect(context).toContainText(legacy ? 'Progress unavailable' : 'Across board 2/26')
		if (!legacy) await expect(context).toContainText('In column 2/25')
		await count(production, 25, 1)
		await namedButton(context, 'Collapse').press('Enter')
		await count(production, 0)
		await press(production.getByRole('button', { name: 'Load more', exact: true }))
		const actualPhase = card(production, phase)
		await expect(actualPhase).toBeVisible()
		await expect(actualPhase).toContainText(legacy ? '2 of 28 direct subtasks done' : 'Across board 2/28')
		if (!legacy) await expect(actualPhase).toContainText('In column 2/27')
		await expect(actualPhase).toContainText('Total goal')
		await expect(namedButton(actualPhase, 'Expand')).toHaveAttribute('aria-expanded', 'false')
		await namedButton(actualPhase, 'Expand').press('Space')
		await count(production, 28)
		await expect(card(published, loopX)).toHaveCount(1)
		await expect(card(published, loopY)).toHaveCount(1)
		await expect(lane(page, 'Later').getByRole('button', { name: legacy ? 'Add a task' : 'New task', exact: true }).last()).toBeVisible()
		await page.screenshot({ path: join(folder, 'long-groups-1440.png') })
		await press(card(review, visualReview).getByRole('checkbox'))
		await expect(card(review, reviewParent)).toContainText(legacy ? '2 of 3 direct subtasks done' : 'Across board 2/3')
		await expect(card(published, visualReview)).toBeVisible()
		assert((await read(task(visualReview))).done)
		assert.equal((await read(task(reviewParent))).done, false)
		const trigger = card(review, reviewParent).getByRole('button', { name: legacy ? 'Focus on Phase B' : 'Focus this family', exact: true })
		await press(trigger)
		await expect(family.getByRole('heading', { name: /Phase B/ })).toBeFocused()
		await count(review, 2)
		await count(published, 2, 1)
		await count(production, 0)
		await page.screenshot({ path: join(folder, 'long-family-scope-1440.png') })
		const scopeShown = /4 of 37 loaded cards shown/.test(await family.textContent())
		const exclusionsShown = /28 loaded cards (are )?outside/.test(await production.textContent())
		if (scopeShown) await expect(production).toContainText(legacy ? 'No loaded card of this group is in this column.' : 'No loaded card in this column belongs to this family')
		const openFamily = family.getByRole(legacy ? 'link' : 'button', { name: 'Phase B', exact: true })
		const openAvailable = await openFamily.isVisible()
		if (openAvailable) {
			await press(openFamily)
			await expect(page.getByRole('dialog')).toBeVisible()
			await expect(page).toHaveURL(new RegExp(`/tasks/${reviewParent}\\b|[?&]task=${reviewParent}(?:&|$)`))
			await page.keyboard.press('Escape')
			await page.keyboard.press('Escape')
			await expect(page).toHaveURL(new RegExp(`/projects/${project}/${view}$`))
			await expect(page.getByRole('dialog')).toHaveCount(0)
			await expect(family).toBeVisible()
			if (!legacy) await expect(openFamily).toBeFocused()
		}
		await family.getByRole('heading', { name: /Phase B/ }).focus()
		await page.keyboard.press('Escape')
		await expect(family).toHaveCount(0)
		await expect(trigger).toBeFocused()
		await count(production, 28)
		await namedButton(actualPhase, 'Collapse').press('Enter')
		await count(production, 1)
		await page.goto(base + `/projects/${project}/${view}?s=Step%200`)
		await count(production, 7, 1)
		await expect(context.getByText(phaseTitle, { exact: true })).toBeVisible()
		await expect(card(production, phase)).toHaveCount(0)
		await page.goto(base + `/projects/${project}/${view}`)
		await waitForBoard(page, namedButton(context, 'Expand'), press)
		await expect(namedButton(context, 'Expand')).toHaveAttribute('aria-expanded', 'false')
		await count(production, 0)
		await press(namedButton(context, 'Expand'))
		await press(production.getByRole('button', { name: 'Load more', exact: true }))
		// A plain cross-column move reuses the saved order instead of reordering the view.
		const previous = (await read(buckets(project, view))).items.find(({ title }) => title === 'Review').tasks.find(({ id }) => id === movable)
		assert(Number.isFinite(previous?.position))
		const source = card(review, movable)
		if (legacy) await source.getByRole('combobox', { name: /^Move .* to another column$/ }).selectOption({ label: 'Production' })
		else {
			await source.getByRole('button', { name: 'Move task Review child of production', exact: true }).click()
			await page.getByRole('dialog', { name: 'Move task', exact: true }).getByRole('button', { name: /^Production(?: |$)/ }).click()
		}
		const destination = card(production, movable)
		await expect(destination.locator(legacy ? '.kanban-tree-row__title' : '[data-open]')).toBeFocused()
		await expect(source).toHaveCount(0)
		const next = (await read(buckets(project, view) + '?per_page=50')).items.find(({ title }) => title === 'Production').tasks.find(({ id }) => id === movable)
		assert.equal(next?.position, previous.position)
		await page.reload()
		await waitForBoard(page, namedButton(context, 'Collapse'), press)
		await expect(namedButton(context, 'Collapse')).toHaveAttribute('aria-expanded', 'true')
		await press(production.getByRole('button', { name: 'Load more', exact: true }))
		if (!legacy) await production.locator('[data-viewport]').evaluate((element) => { element.scrollTop = element.scrollHeight })
		await expect(destination).toBeVisible()
		await page.screenshot({ path: join(folder, 'moved-and-reloaded-1440.png') })
		console.log(version, '1440 verified actual paging, collapse, completion, cycles, focus, search restoration and task move with persisted order', { scopeShown, exclusionsShown, openAvailable })
		return { scopeShown, exclusionsShown, openAvailable }
	} finally {
		await ctx.close()
	}
}

async function mobileGroupTitles() {
	const owner = await actor(390)
	const { ctx, page, press } = owner
	const { project, view, phase, chinese_one: first, chinese_two: second } = fixture
	const production = lane(page, 'Production')
	const context = production.locator(legacy ? '.kanban-tree-context' : 'article.context').filter({ hasText: phaseTitle })
	try {
		await groups(owner, project, view)
		await expect(context).toBeVisible()
		for (const [index, id] of [first, second].entries()) {
			const row = card(production, id)
			const title = row.locator(legacy ? '.kanban-tree-row__title' : '[data-open]')
			await expect(title).toHaveText(chinese[index])
			const fits = await title.evaluate((node) =>
				node.scrollHeight <= node.clientHeight + 1 && node.scrollWidth <= node.clientWidth + 1)
			assert(fits)
			const face = await row.boundingBox()
			const text = await title.boundingBox()
			assert(face && text && text.x + text.width <= face.x + face.width + 0.5)
		}
		const controls = [card(production, first).getByRole('checkbox'),
			card(production, first).locator(legacy ? '.kanban-move' : '[data-move]'),
			context.getByRole('button', { name: /^Collapse / })]
		for (const control of controls) {
			const box = await control.boundingBox()
			assert(box && box.width >= 43.5 && box.height >= 43.5)
		}
		assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
		await page.screenshot({ path: join(folder, 'long-chinese-titles-390.png') })
		const contextFocus = context.getByRole('button', { name: legacy ? /^Focus on/ : 'Focus this family' })
		await press(contextFocus)
		const family = legacy ? page.locator('.kanban-focus-bar') : page.locator('.ba-banner').filter({ hasText: phaseTitle })
		await expect(family.getByRole('heading', { name: new RegExp(phaseTitle.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')) })).toBeVisible()
		assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
		await expect(card(production, phase)).toHaveCount(0)
		await page.screenshot({ path: join(folder, 'long-chinese-focus-390.png') })
		console.log(version, '390 common-prefix Chinese titles have complete text, three 44px targets, clear context and no page overflow')
	} finally {
		await ctx.close()
	}
}

async function longGroups() {
	await mobileGroupTitles()
	const scope = await wideGroups()
	assert.deepEqual(scope, { scopeShown: true, exclusionsShown: true, openAvailable: true })
}

async function recurringDrop() {
	const owner = await actor(1440)
	const reader = await actor(1440, 'editor')
	const { page, read, apiCall } = owner
	const { project, view, default: backlog, done, weekly } = fixture
	const title = 'Weekly field check'
	const path = `/projects/${project}/views/${view}/buckets/${done}/tasks`
	const address = base + `/projects/${project}/${view}`
	const targetColumn = (p, id) =>
		p.locator(legacy ? `.kanban [data-bucket-id="${id}"] .tasks` : `[data-viewport="${id}"]`)
	const before = await read(task(weekly))
	assert.equal(before.done, false)
	assert.equal(before.repeat_after, 604800)
	assert.equal(before.repeat_mode, 2)

	await page.goto(address)
	const source = targetColumn(page, backlog)
	const destination = targetColumn(page, done)
	const original = legacy ? source.locator('.task').filter({ hasText: title }) : source.locator(`[data-card="${weekly}"]`)
	await waitForBoard(page, original, owner.press)
	await expect(destination).toBeVisible()
	const writes = []
	await page.route(base + '/api/v2' + path, async (route) => {
		if (route.request().method() === 'PUT') writes.push(route.request().postDataJSON())
		await route.continue()
	})
	await page.evaluate(() => { window.recurringBoardSession = true })
	const draggedAt = Date.now()
	const moved = page.waitForResponse((response) => response.request().method() === 'PUT' && response.url() === base + '/api/v2' + path)
	if (legacy) await original.dragTo(destination)
	else {
		const handle = source.locator(`[data-move="${weekly}"]`)
		const from = await handle.boundingBox()
		const to = await destination.boundingBox()
		assert(from && to)
		await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2)
		await page.mouse.down()
		await page.mouse.move(to.x + to.width / 2, to.y + 44, { steps: 14 })
		await expect(page.locator('.ba-drop')).toBeVisible()
		await page.screenshot({ path: join(folder, 'recurring-done-drag.png') })
		await page.mouse.up()
	}
	const response = await moved
	const acceptedAt = Date.now()
	assert.equal(response.status(), 200)
	const receipt = await response.json()
	assert.equal(receipt.task_id, weekly)
	assert.equal(receipt.project_view_id, view)
	assert.equal(receipt.bucket_id, backlog)
	assert.equal(receipt.task.id, weekly)
	assert.equal(receipt.task.done, false)
	assert.equal(writes.length, 1)
	await expect(original).toBeVisible()
	await expect(destination.getByText(title)).toHaveCount(0)
	await expect(page).toHaveURL(address)
	assert(await page.evaluate(() => window.recurringBoardSession))

	const after = await read(task(weekly))
	const shift = (key) => Date.parse(after[key]) - Date.parse(before[key])
	if (legacy) assert(Math.abs(Date.parse(after.due_date) - Date.parse(receipt.task.due_date)) < 1000)
	else assert.equal(after.due_date, receipt.task.due_date)
	assert.equal(after.done, false)
	const occurrence = Date.parse(after.due_date) - 604800000
	assert(occurrence >= draggedAt - 1000 && occurrence <= acceptedAt + 1000)
	if (!legacy) {
		assert.notEqual(after.done_at, before.done_at)
		assert(Math.abs(occurrence - Date.parse(after.done_at)) < 1000)
	}
	assert.equal(shift('start_date'), shift('due_date'))
	assert.equal(shift('end_date'), shift('due_date'))
	const columns = (await read(buckets(project, view))).items
	const stores = (column) => (columns.find(({ id }) => id === column).tasks ?? []).map(({ id }) => id)
	assert(stores(backlog).includes(weekly))
	assert(!stores(done).includes(weekly))
	await page.screenshot({ path: join(folder, 'recurring-back-in-default.png') })

	await reader.page.goto(address)
	await waitForBoard(reader.page, targetColumn(reader.page, backlog).getByText(title), reader.press)
	if (!legacy) {
		await expect(reader.page.locator(`[data-move="${weekly}"]`)).toHaveCount(0)
		assert.equal(writes[0].expected_done_at, before.done_at)
		await apiCall(path, { method: 'PUT', data: writes[0] }, [409])
		console.log(version, 'replaying the exact pre-completion observation returns actual 409')
	}
	await reader.apiCall(path, { method: 'PUT', data: writes[0] }, [403, 404])
	const final = await read(task(weekly))
	assert.equal(final.due_date, after.due_date)
	assert.equal(final.done_at, after.done_at)
	assert.equal(final.done, false)
	await reader.ctx.close()
	await owner.ctx.close()
	console.log(version, 'actual recurring move returns the task to Backlog, date offsets preserved, read-only write rejected PASS')
}

async function boardSpeech() {
	for (const width of [390, 1440]) {
		const owner = await actor(width)
		const { page, press, read } = owner
		const { project, view, default: first, review, waiting, final } = fixture
		const anchor = !legacy && width === 390 ? `?bucket=${first}` : ''
		const address = base + `/projects/${project}/${view}` + anchor
		const written = []
		const spent = []
		page.on('request', (request) => {
			const path = new URL(request.url()).pathname
			if (request.method() !== 'GET' && /\/api\/v2\/(projects|tasks)\//u.test(path)) written.push(request.method())
			if (path === '/api/v2/ai/navigation/intent') spent.push(request.method())
		})
		const column = (id) => page.locator(legacy ? `.kanban [data-bucket-id="${id}"] .tasks` : `[data-viewport="${id}"]`)
		const station = (id) => page.locator(`[data-station="${id}"]`)
		const mic = legacy
			? page.locator('[data-navigation-trigger]:visible').first()
			: page.getByRole('button', { name: /^(Voice control|语音控制)$/ }).filter({ visible: true }).first()
		const input = legacy ? page.locator('[data-navigation-input]')
			: page.locator('dialog.voice-unit input[aria-label]').filter({ visible: true }).first()
		const panel = page.locator('dialog.voice-unit[open]')
		const board = legacy ? page.locator('.kanban') : page.locator('main [data-board]')
		const top = (id) => column(id).evaluate((element) => element.scrollTop)
		await page.emulateMedia({ reducedMotion: 'reduce' })
		await page.goto(address)
		await waitForBoard(page, column(first), press)
		assert((await read(buckets(project, view))).items.length >= 6)
		await board.evaluate((element) => { window.stationBoard = element })

		async function say(text, keyboard = false) {
			if (keyboard && !legacy) await page.keyboard.press('Alt+j')
			else await press(mic)
			await expect(input).toBeVisible()
			if (keyboard && !legacy) await expect(input).toBeFocused()
			await input.fill(text)
			await input.press('Enter')
			if (legacy) await expect(input).toHaveCount(0)
			else await expect(panel.locator('.v-output')).toBeVisible()
		}
		async function clear() {
			if (legacy) return
			await page.keyboard.press('Escape')
			await expect(panel).toBeHidden()
		}
		async function reached(id, index) {
			await expect(column(id)).toBeInViewport({ ratio: 0.8 })
			if (legacy) await expect(page.locator('.arrival-message')).toContainText(String(index))
			else await expect(station(id)).toHaveAttribute('aria-current', 'true')
		}

		await say('往下翻一屏', width >= 1000)
		await page.screenshot({ path: join(folder, `voice-column-down-${width}.png`) })
		await expect.poll(() => top(first)).toBeGreaterThan(100)
		await clear()
		await say('回到顶部')
		await expect.poll(() => top(first)).toBe(0)
		await clear()
		await say('翻到最后一列')
		await reached(final, 6)
		await clear()
		await say('previous column')
		await reached(waiting, 5)
		await clear()
		await say('跳到 Review 那一列')
		await reached(review, 4)
		await page.screenshot({ path: join(folder, `voice-column-review-${width}.png`) })
		await clear()

		if (!legacy) {
			await say('往下翻一屏')
			await expect.poll(() => top(review)).toBeGreaterThan(100)
			assert.equal(await top(first), 0)
			await clear()
			await press(station(waiting))
			await reached(waiting, 5)
			await say('next column')
			await reached(final, 6)
			await clear()
			await say('next column')
			await reached(final, 6)
			await clear()
		}
		await say('第一列')
		await reached(first, 1)
		await clear()
		if (!legacy) {
			await say('previous column')
			await reached(first, 1)
			await clear()
		}
		await expect(page).toHaveURL(address)
		assert(await board.evaluate((element) => window.stationBoard === element))
		assert.deepEqual(written, [])
		assert.deepEqual(spent, [])
		await owner.ctx.close()
		console.log(version, width, 'typed board commands scroll the active station and navigate in the same page without writes PASS')
	}
}

async function cardIndicators() {
	for (const width of [1440, 390]) {
		const owner = await actor(width)
		const { page, press, read, apiCall } = owner
		const { project, view, first, limited, full, placeholder, empty } = fixture
		const address = base + `/projects/${project}/${view}`
		const prefs = '/user/settings/general'
		const attribute = 'always_show_bucket_task_count'
		const get = async () => (await read(prefs)).frontend_settings ?? {}
		const update = (frontend_settings) => apiCall(prefs, {
			method: 'PATCH', headers: { 'Content-Type': 'application/merge-patch+json' }, data: { frontend_settings },
		})
		const rest = ({ [attribute]: ignored, ...other }) => other
		const header = (id) => legacy
			? page.locator(`.kanban [data-bucket-id="${id}"] .bucket-header .limit`)
			: page.locator(`[data-lane="${id}"] header .count`)
		const icon = (id) => legacy
			? page.locator(`.kanban .task[data-task-id="${id}"] .footer [aria-label="Description"]`)
			: page.locator(`[data-card="${id}"] [title="Description"]`)
		await update({ [attribute]: null, comment_sort_order: 'desc', minimum_priority: 2, time_format: '12h' })
		assert(!Object.hasOwn(await get(), attribute), 'seed an absent preference through the actual API')
		await page.goto(address)
		await waitForBoard(page, icon(full), press)
		await expect(icon(full)).toBeVisible()
		await page.screenshot({ path: join(folder, `column-indicators-initial-${width}.png`) })
		console.log(version, width, 'visible description icon, empty paragraph icon, unset count',
			await icon(full).count(), await icon(placeholder).count(), await header(first).count())
		await expect(icon(placeholder)).toHaveCount(0)
		await expect(icon(empty)).toHaveCount(0)
		await expect(header(first)).toHaveCount(0)
		await expect(header(limited)).toHaveText(/2\s*\/\s*10/)

		await update({ [attribute]: false })
		assert.equal((await get())[attribute], false)
		await page.reload()
		await waitForBoard(page, icon(full), press)
		await expect(header(first)).toHaveCount(0)
		await expect(header(limited)).toHaveText(/2\s*\/\s*10/)

		await update({ [attribute]: null })
		const initial = await get()
		assert(!Object.hasOwn(initial, attribute))
		const writes = []
		let release
		const held = new Promise((resolve) => (release = resolve))
		await page.route(base + '/api/v2' + prefs, async (route) => {
			if (route.request().method() === 'PATCH') {
				writes.push(route.request().postDataJSON())
				if (!legacy && writes.length === 1) await held
			}
			await route.continue()
		})
		const show = page.getByRole('button', { name: 'Display settings', exact: true })
		const dialog = page.getByRole('dialog', { name: 'Display settings', exact: true })
		const toggle = (legacy ? page : dialog).getByRole('checkbox', { name: /Always show .*count/i })
		await page.goto(legacy ? base + prefs : address)
		if (!legacy) {
			await waitForBoard(page, icon(full), press)
			await press(show)
		}
		await expect(toggle).not.toBeChecked()
		try {
			if (width === 1440) await toggle.press('Space')
			else await press(toggle)
			if (legacy) await press(page.locator('.general-settings-form .sticky-save__actions').getByRole('button').last())
			await expect.poll(() => writes.length).toBe(1)
			if (!legacy) {
				await expect(toggle).toHaveAttribute('aria-disabled', 'true')
				await toggle.press('Space')
				await update({ comment_sort_order: 'asc' })
			}
		} finally {
			release()
		}
		await expect.poll(async () => (await get())[attribute]).toBe(true)
		assert.deepEqual(rest(await get()), legacy ? rest(initial) : { ...rest(initial), comment_sort_order: 'asc' })
		if (!legacy) {
			assert.deepEqual(writes, [{ frontend_settings: { [attribute]: true } }])
			await expect(toggle).toBeChecked()
			await expect(toggle).toHaveAttribute('aria-disabled', 'false')
			await press(dialog.getByRole('button', { name: 'Close', exact: true }))
			await expect(header(first)).toHaveText('3')
		}
		await page.goto(address)
		await waitForBoard(page, icon(full), press)
		await expect(header(first)).toHaveText('3')
		await expect(header(limited)).toHaveText(/2\s*\/\s*10/)
		await page.screenshot({ path: join(folder, `column-indicators-enabled-${width}.png`) })

		if (!legacy) {
			await press(show)
			await expect(toggle).toBeChecked()
			await toggle.press('Space')
			await expect.poll(async () => (await get())[attribute]).toBe(false)
			await expect(toggle).not.toBeChecked()
			assert.deepEqual(writes, [
				{ frontend_settings: { [attribute]: true } },
				{ frontend_settings: { [attribute]: false } },
			])
			await press(dialog.getByRole('button', { name: 'Close', exact: true }))
			await expect(header(first)).toHaveCount(0)
			await expect(header(limited)).toHaveText(/2\s*\/\s*10/)
		}
		await owner.ctx.close()
		console.log(version, width, 'blank description and absent or disabled counts stay hidden, explicit opt-in persists PASS')
	}
}

async function cardClicks() {
	const { project, view, first, second, parent } = fixture
	const owner = await actor(1440)
	const { page, read, press } = owner
	const route = base + `/projects/${project}/${view}`
	const source = lane(page, 'To-Do')
	const item = (root, id) => legacy ? root.locator(`.task[data-task-id="${id}"]`) : card(root, id)
	const leading = item(source, first)
	const draft = item(source, second)
	const destination = lane(page, 'Done')
	const details = legacy ? page.locator('.task-view-container') : page.getByRole('dialog', { name: 'Task details', exact: true })
	const writes = []
	page.on('request', (request) => {
		const path = new URL(request.url()).pathname
		if (path.startsWith('/api/v2/') && ['PATCH', 'PUT', 'DELETE'].includes(request.method()))
			writes.push([request.method(), path])
	})
	await page.goto(route)
	await waitForBoard(page, leading, press)
	await page.evaluate(() => (window.boardCardOrigin = true))
	const body = leading.locator(legacy ? '.kanban-card__body' : '.metadata')
	const rect = await body.boundingBox()
	await body.click({ position: { x: rect.width - 6, y: rect.height - 4 } })
	const opened = await details.waitFor({ timeout: 2400 }).then(() => true, () => false)
	console.log(version, 'task detail opened by clicking card body', opened)
	await page.screenshot({ path: join(folder, 'card-body-click.png') })
	if (opened) {
		await page.keyboard.press('Escape')
		if (await details.isVisible()) await page.goBack()
		await expect(details).toBeHidden()
	}
	await expect(leading).toBeVisible()
	assert.equal(writes.length, 0)
	await draft.locator(legacy ? '.task-id' : '.code').click({ modifiers: ['ControlOrMeta'] })
	const completed = await item(destination, second).waitFor({ timeout: 2400 }).then(() => true, () => false)
	console.log(version, 'control-click identifier moves the completed card to Done', completed)
	await page.screenshot({ path: join(folder, 'card-modifier-click.png') })
	assert(opened && completed)
	assert.deepEqual(writes, [['PATCH', '/api/v2' + task(second)]])
	assert.equal((await read(task(first))).done, false)
	assert.equal((await read(task(second))).done, true)
	assert.equal(await page.evaluate(() => window.boardCardOrigin), true)
	await expect(details).toBeHidden()
	await expect(draft).toHaveCount(0)
	assert((await read(buckets(project, view))).items.find(({ title }) => title === 'Done').tasks.some(({ id }) => id === second))
	await page.reload()
	await waitForBoard(page, item(destination, second), press)
	assert.equal(writes.length, 1)
	if (!legacy) {
		const title = leading.getByRole('button', { name: 'Inspect the card surface', exact: true })
		await title.press('Enter')
		await expect(details).toBeVisible()
		await press(details.getByRole('button', { name: 'Close', exact: true }))
		await expect(title).toBeFocused()

		await leading.getByRole('button', { name: 'Source procedure', exact: true }).click({ modifiers: ['ControlOrMeta'] })
		await expect(page.locator(`[data-open="${parent}"]`)).toBeFocused()
		await expect(details).toBeHidden()
		await leading.getByRole('button', { name: 'Move task Inspect the card surface', exact: true }).click()
		const move = page.getByRole('dialog', { name: 'Move task', exact: true })
		await expect(move).toBeVisible()
		await press(move.getByRole('button', { name: 'Close', exact: true }))
		await leading.locator('.code').click()
		const rename = leading.locator('textarea')
		await expect(rename).toBeFocused()
		await body.click({ position: { x: rect.width - 6, y: rect.height - 4 }, modifiers: ['ControlOrMeta'] })
		await expect(rename).toBeVisible()
		await rename.press('Escape')
		await expect(title).toBeFocused()
		assert.equal(writes.length, 1)

		await press(page.getByRole('button', { name: 'Mask for screenshot', exact: true }))
		const privatePreview = page.getByRole('dialog', { name: 'Private screenshot preview', exact: true })
		await expect(privatePreview).toBeVisible()
		const masked = page.locator(`[data-card="${first}"] .redacted`)
		await expect(masked).toBeVisible()
		const behindPreview = await masked.boundingBox()
		await page.keyboard.down('Control')
		await page.mouse.click(behindPreview.x + behindPreview.width / 2, behindPreview.y + behindPreview.height / 2)
		await page.keyboard.up('Control')
		await expect(privatePreview).toBeVisible()
		await expect(details).toBeHidden()
		assert.equal(writes.length, 1)
		assert.equal((await read(task(first))).done, false)

		const peer = await actor(1440, 'editor')
		const viewer = peer.page
		const attempts = []
		viewer.on('request', (request) => {
			if (['PATCH', 'PUT', 'DELETE'].includes(request.method())) attempts.push(request.method())
		})
		await viewer.goto(route)
		const readOnly = item(lane(viewer, 'To-Do'), first)
		await waitForBoard(viewer, readOnly, peer.press)
		await expect(readOnly.getByRole('checkbox')).toHaveCount(0)
		await readOnly.locator('.code').click({ modifiers: ['ControlOrMeta'] })
		const viewerDialog = viewer.getByRole('dialog', { name: 'Task details', exact: true })
		await expect(viewerDialog).toBeHidden()
		await readOnly.locator(`[data-open="${first}"]`).press('Enter')
		await expect(viewerDialog).toBeVisible()
		await viewer.screenshot({ path: join(folder, 'card-read-only-details.png') })
		assert.deepEqual(attempts, [])
		assert.equal((await peer.read(task(first))).done, false)
		await peer.ctx.close()
	}
	await owner.ctx.close()
	const phone = await actor(390)
	await phone.page.goto(route)
	const phoneCard = item(lane(phone.page, 'To-Do'), first)
	await waitForBoard(phone.page, phoneCard, phone.press)
	const phoneBody = phoneCard.locator(legacy ? '.kanban-card__body' : '.metadata')
	const phoneRect = await phoneBody.boundingBox()
	await phoneBody.tap({ position: { x: phoneRect.width - 6, y: phoneRect.height - 4 } })
	await expect(legacy ? phone.page.locator('.task-view-container') : phone.page.getByRole('dialog', { name: 'Task details', exact: true })).toBeVisible()
	await phone.page.screenshot({ path: join(folder, 'card-body-tap-390.png') })
	assert.equal((await phone.read(task(first))).done, false)
	await phone.ctx.close()
	console.log(version, 'pointer body, targeted modifier, normal controls, and touch PASS')
}

async function taskToolbar() {
	assert(!legacy)
	const { project, view, item } = fixture
	const subscription = '/subscriptions/task/' + item
	const address = base + `/projects/${project}/${view}`
	const failures = []
	for (const [width, lang, zoom] of [[320, 'en', 100], [320, 'zh-CN', 100], [320, 'en', 125], [390, 'en', 100]]) {
		const owner = await actor(width, 'reader', lang)
		const { page, read, press } = owner
		const zh = lang === 'zh-CN'
		const name = `${width}-${lang}-${zoom}`
		await page.goto(address)
		const card = page.locator(`[data-open="${item}"]`)
		await waitForBoard(page, card, press)
		await page.evaluate((zoom) => (document.documentElement.style.fontSize = zoom + '%'), zoom)
		await press(card)
		const detail = page.getByRole('dialog', { name: zh ? '任务详情' : 'Task details', exact: true })
		const subscribed = detail.getByRole('button', { name: zh ? '取消订阅此任务' : 'Unsubscribe from this task', exact: true })
		await expect(subscribed).toHaveAttribute('aria-pressed', 'true')
		const utilities = [subscribed, ...[
			zh ? '收藏任务' : 'Favorite task', zh ? '任务快捷键' : 'Task shortcuts',
			zh ? '复制标题' : 'Copy title', zh ? '定位任务' : 'Locate task',
		].map((label) => detail.getByRole('button', { name: label, exact: true }))]
		const rectangles = await Promise.all(utilities.map((button) => button.boundingBox()))
		assert(rectangles.every(Boolean))
		const centers = rectangles.map((rect) => rect.y + rect.height / 2)
		const rowSpread = Math.max(...centers) - Math.min(...centers)
		const showingLabel = await subscribed.locator('span').isVisible()
		console.log(name, 'utility button vertical spread', rowSpread, 'subscription text visible', showingLabel)
		await page.screenshot({ path: join(folder, `task-toolbar-${name}.png`) })
		assert(rectangles.every(({ x, width: w, height }) => x >= 0 && x + w <= width && height >= 44))
		const isCompact = width < 360
		if (showingLabel === isCompact || rowSpread > 2) failures.push(name)
		if (isCompact && !showingLabel) {
			assert.equal(rectangles[0].width, 44)
			await subscribed.focus()
			await page.keyboard.press('Tab')
			await page.keyboard.press('Shift+Tab')
			await expect(subscribed).toBeFocused()
			const tooltip = detail.getByRole('tooltip')
			await expect(tooltip).toBeVisible()
			await expect(tooltip).toContainText(zh ? '接收任务评论和指派通知' : 'Get updates on comments and assignments')
			const hintBox = await tooltip.boundingBox()
			assert(hintBox.x >= 0 && hintBox.x + hintBox.width <= width)
			await page.screenshot({ path: join(folder, `task-toolbar-focus-${name}.png`) })
			const activeGlyph = await subscribed.locator('svg').innerHTML()
			await subscribed.press('Space')
			const off = detail.getByRole('button', { name: zh ? '订阅此任务' : 'Subscribe to this task', exact: true })
			await expect(off).toHaveAttribute('aria-pressed', 'false')
			assert.notEqual(await off.locator('svg').innerHTML(), activeGlyph)
			assert(!(await read(task(item))).subscription)
			await owner.apiCall(subscription, { method: 'POST' }, [201])
		}
		await owner.ctx.close()
	}
	assert.deepEqual(failures, [])
}

try {
	if (suite === 'columns') {
		await sourcePermissions()
		await overlapping()
	} else if (suite === 'relations') await relationLinks()
	else if (suite === 'unlink') await detachOnBoard()
	else if (suite === 'parent-hints') await boardParentHints()
	else if (suite === 'recurrence') await recurringDrop()
	else if (suite === 'speech') await boardSpeech()
	else if (suite === 'indicators') await cardIndicators()
	else if (suite === 'card-clicks') await cardClicks()
	else if (suite === 'toolbar') await taskToolbar()
	else if (suite === 'long-groups') await longGroups()
	else assert.fail('Unknown board workflow')
	assert.deepEqual(outside, [])
} finally {
	await browser.close()
}
