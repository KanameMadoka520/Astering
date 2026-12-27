/** Disposable users in the candidate only. No production config or external network. */
import assert from 'node:assert/strict'
import { chromium, firefox, webkit, expect as baseExpect } from '@playwright/test'
import { mkdirSync } from 'node:fs'
import { randomBytes } from 'node:crypto'
import { execFileSync } from 'node:child_process'
const { LAB_ORIGIN: base, PROFILE_BOARD: evidence, ENGINE = 'chromium' } = process.env
assert.ok(process.env.DATABASE_URL?.endsWith('/candidate') && /^http:\/\/127\.0\.0\.1:\d+$/.test(base))
mkdirSync(evidence, { recursive: true })
const expect = baseExpect.configure({ timeout: 11000 })
const browser = await { chromium, webkit, firefox }[ENGINE].launch({
	executablePath: process.env.BROWSER_PATH,
})
async function request(path, data, token, method = data ? 'POST' : 'GET', denied = false) {
	const response = await fetch(base + '/api/v2' + path, {
		method,
		redirect: 'error',
		headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}) },
		body: data ? JSON.stringify(data) : undefined,
	})
	if (denied) {
		assert.equal(response.status, 403)
		return
	}
	assert.ok(response.ok, method + ' fixture returned ' + response.status)
	if (response.status === 204) return
	return response.json()
}
async function account(page) {
	const user = {
		username: 'profile' + randomBytes(5).toString('hex'),
		password: randomBytes(20).toString('hex'),
	}
	execFileSync('python3', ['-B', '../tools/rewrite/settings/fixture.py'], { input: JSON.stringify(user) })
	const auth = page
		? (await (await page.request.post(base + '/api/v2/login', { data: user })).json()).token
		: (await request('/login', user)).token
	assert.ok(auth)
	return { user, call: (path, data, method, denied) => request(path, data, auth, method, denied) }
}
async function test(width) {
	const touch = width < 500
	const p = await browser.newPage({
		locale: 'zh-CN',
		hasTouch: touch,
		isMobile: touch && ENGINE !== 'firefox',
		viewport: { width, height: width === 390 ? 844 : 720 },
	})
	const [owner, team] = [await account(p), await account()]
	const { user, call } = owner
	async function project(actor, title, item) {
		const source = await actor.call('/projects', { title })
		const path = '/projects/' + source.id
		const task = await actor.call(path + '/tasks', { title: item })
		return { id: source.id, path, task: task.id }
	}
	const first = await project(owner, '天气记录', '风场监测')
	const second = await project(owner, '测量进度', '湖区采样')
	const shared = await project(team, '共同参与', '测绘记录')
	const readonly = await project(team, '现场公告', '只读任务')
	const other = await call(first.path + '/tasks', { title: '已有结果', done: true })
	await team.call(shared.path + '/users', { username: user.username, permission: 1 })
	await team.call(readonly.path + '/users', { username: user.username, permission: 0 })
	const filter = await call('/filters', { title: '本周行动', filters: { filter: 'done = false' } })
	const pid = -filter.id - 1
	const path = '/projects/' + pid
	const view = (await call(path)).views.find((x) => x.view_kind === 'kanban')
	const buckets = path + '/views/' + view.id + '/buckets'
	await team.call(buckets, null, 'GET', true)
	const errors = []
	p.setDefaultTimeout(10500)
	p.on('pageerror', (e) => errors.push(e.name))
	p.on('request', (req) => {
		const u = new URL(req.url())
		if (u.origin !== base && !['data:', 'blob:'].includes(u.protocol)) errors.push('external')
		if (
			req.method() !== 'GET' &&
			u.pathname.startsWith('/api/v2/projects/') &&
			!u.pathname.startsWith('/api/v2' + buckets)
		)
			errors.push('outside filter')
	})
	async function capture(label) {
		assert.ok(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
		await p.screenshot({
			animations: 'disabled',
			path: evidence + '/' + ENGINE + '-' + width + '-' + label + '.png',
		})
	}
	const onmethod = (verb, suffix) =>
		p.waitForResponse(
			(r) => r.request().method() === verb && new URL(r.url()).pathname === '/api/v2' + suffix,
		)
	const dialog = p.locator('dialog[open]')
	const card = (id) => p.locator('[data-card="' + id + '"]')
	const lane = (id) => p.locator('[data-lane="' + id + '"]')
	const focus = (id) => p.locator('[data-station="' + id + '"]').click()
	const move = (id) => card(id).locator('[data-move]').click()
	const destination = (id) => dialog.locator('[data-destination="' + id + '"]')
	const open = (id) => card(id).locator('[data-open]').click()
	const edit = (id) =>
		lane(id)
			.getByRole('button', { name: /编辑栏目/ })
			.click()
	const submit = () => dialog.locator('[type=submit]').click()
	try {
		await p.goto(base + path + '/' + view.id)
		await expect(card(first.task)).toBeVisible()
		await expect(card(first.task).locator('.source')).toContainText('天气记录')
		await expect(card(readonly.task).locator('.source')).toContainText('只读')
		await expect(card(readonly.task).locator('[data-move]')).toHaveCount(0)
		await expect(card(shared.task).locator('[data-move]')).toHaveCount(1)
		await expect(card(other.id)).toHaveCount(0)
		await expect(p.locator('[data-add]')).toHaveCount(0)
		await expect(p.getByRole('button', { name: '新建任务', exact: true })).toHaveCount(0)
		const fallback = Number(await card(first.task).evaluate((n) => n.closest('[data-lane]').dataset.lane))
		await capture('source')
		await p.locator('.ba-tools').getByRole('button', { name: '显示设置' }).click()
		await dialog.getByRole('button', { name: '截图脱敏' }).click()
		await expect(p.locator('[data-board] .source')).toHaveCount(0)
		await expect(p.locator('[data-board]')).not.toContainText('天气记录')
		await p.getByRole('button', { name: '退出脱敏' }).click()
		await expect(card(first.task).locator('.source')).toContainText('天气记录')
		await open(readonly.task)
		await expect(dialog).toContainText('现场公告')
		await expect(dialog.getByRole('button', { name: '编辑任务' })).toHaveCount(0)
		await p.keyboard.press('Escape')
		const add = onmethod('POST', buckets)
		await p.getByRole('button', { name: '新建栏目', exact: true }).filter({ visible: true }).first().click()
		await dialog.getByLabel('栏目名称').fill('审核')
		await submit()
		const response = await add
		assert.equal(response.status(), 201)
		const id = (await response.json()).id
		const created = buckets + '/' + id
		await expect(dialog).toHaveCount(0)
		await focus(id)
		await edit(id)
		await dialog.getByLabel('栏目名称').fill('最后检查')
		await dialog.locator('[type=number]').fill('1')
		const set = onmethod('PUT', created)
		await submit()
		assert.equal((await set).status(), 200)
		await expect(dialog).toHaveCount(0)
		await expect(lane(id)).toContainText('最后检查')
		await focus(fallback)
		await move(second.task)
		const order = onmethod('PUT', buckets + '/' + fallback + '/tasks')
		await dialog.getByRole('button', { name: '移至顶部' }).click()
		const sorted = await order
		assert.equal(sorted.status(), 200)
		assert.equal(sorted.request().postDataJSON().before_task_id, first.task)
		await expect(lane(fallback).locator('[data-card]').first()).toHaveAttribute(
			'data-card',
			String(second.task),
		)
		await move(first.task)
		await expect(dialog).toContainText('天气记录')
		const put = onmethod('PUT', created + '/tasks')
		await destination(id).click()
		const moved = await put
		assert.equal(moved.status(), 200)
		assert.equal(moved.request().postDataJSON().from_bucket_id, fallback)
		assert.equal((await moved.json()).task.project_id, first.id)
		await expect(lane(id).locator('[data-card="' + first.task + '"]')).toBeVisible()
		await capture('moved')
		await focus(fallback)
		await move(second.task)
		await expect(destination(id)).toHaveAttribute('aria-disabled', 'true')
		await capture('wip')
		await p.keyboard.press('Escape')
		await focus(id)
		await edit(id)
		await dialog.locator('button.remove').click()
		await capture('delete')
		const remove = onmethod('DELETE', created)
		await dialog.getByRole('button', { name: '确认删除栏目' }).click()
		assert.ok((await remove).ok())
		await expect(lane(id)).toHaveCount(0)
		await expect(lane(fallback).locator('[data-card="' + first.task + '"]')).toBeVisible()
		await focus(fallback)
		await move(shared.task)
		const target = Number(await dialog.locator('[data-destination]').first().getAttribute('data-destination'))
		await team.call(shared.path + '/users/' + user.username, null, 'DELETE')
		const denied = onmethod('PUT', buckets + '/' + target + '/tasks')
		await destination(target).click()
		assert.ok([403, 404].includes((await denied).status()))
		await expect(card(shared.task)).toHaveCount(0)
		await p.keyboard.press('Escape')
		await expect(card(readonly.task)).toBeVisible()
		await capture('revoked')
		await card(second.task).getByRole('checkbox').click()
		await expect(card(second.task)).toHaveCount(0)
		assert.equal((await call('/tasks/' + second.task)).done, true)
		assert.equal((await call('/tasks/' + first.task)).project_id, first.id)
		await move(first.task)
		await destination(view.done_bucket_id).click()
		await expect(card(first.task)).toHaveCount(0)
		assert.equal((await call('/tasks/' + first.task)).done, true)
		assert.equal((await team.call('/tasks/' + shared.task)).done, false)
		assert.deepEqual(errors, [])
		console.log(
			ENGINE,
			width,
			'owner, source permissions, column add/rename/WIP/delete, move, revocation and membership OK',
		)
	} catch (e) {
		await capture('failed')
		throw e
	} finally {
		await p.close()
	}
}
try {
	for (const width of (process.env.WIDTHS || '390,1366,320').split(',').map(Number)) await test(width)
} finally {
	await browser.close()
}
