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

async function actor(width, username = 'reader') {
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
	await page.addInitScript(({ base, token, id }) => {
		localStorage.setItem('API_URL', base)
		if (token) localStorage.setItem('token', token)
		for (const hint of ['auto', 'en', 'zh-CN']) localStorage.setItem('astering.ui.person.' + id + '.lang.' + hint, 'en')
	}, { base, token: legacy ? token : '', id })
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
	await expect(card(all, parent)).toContainText(legacy ? '1 of 2 direct subtasks done' : 'Direct subtasks 1/2')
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
	await expect(card(all, parent)).toContainText(legacy ? '2 of 2 direct subtasks done' : 'Direct subtasks 2/2')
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
		const { source, view, primary, alternate, active, leaf, plain, hidden } = fixture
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
		if (width === 1440) {
			await press(leaves)
			await expect.poll(async () => (await read(task(leaf))).done).toBe(true)
			await expect(child).toContainText(legacy ? 'Subtasks 1/1 done' : '1 / 1')
			assert.equal((await read(task(active))).done, false)
			await reopen(owner, leaf)
		}
		await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width + 1)
		await owner.ctx.close()
		console.log(version, width, 'two visible parent destinations, private parent omitted, collapse and completion isolated PASS')
	}
}

try {
	if (suite === 'columns') {
		await sourcePermissions()
		await overlapping()
	} else await relationLinks()
	assert.deepEqual(outside, [])
} finally {
	await browser.close()
}
