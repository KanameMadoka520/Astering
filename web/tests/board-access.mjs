/** Live permissions between two disposable accounts, with a single simulated
 * upstream outage. No user or credential data leaves the isolated service. */
import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { expect as baseExpect } from '@playwright/test'
import { browser, out, url, ENGINE, request } from './lab.mjs'
const expect = baseExpect.configure({ timeout: 9500 })
const errors = []
async function login(page) {
	const auth = {
		username: 'profile' + randomBytes(5).toString('hex'),
		password: randomBytes(20).toString('hex'),
	}
	execFileSync('python3', ['-B', '../tools/rewrite/settings/fixture.py'], { input: JSON.stringify(auth) })
	const resp = await page.request.post(url + '/api/v2/login', { data: auth })
	assert.equal(resp.status(), 200)
	const { token } = await resp.json()
	return {
		username: auth.username,
		call: (path, body) => request(path, body, token),
		async role(path, user, permission) {
			const res = await fetch(url + '/api/v2' + path + '/users/' + encodeURIComponent(user), {
				method: permission === null ? 'DELETE' : 'PUT',
				headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
				redirect: 'error',
				body: permission === null ? undefined : JSON.stringify({ username: user, permission }),
			})
			assert.ok(res.ok, 'membership returned ' + res.status)
		},
	}
}
async function run(width) {
	const touch = width < 500
	const options = {
		serviceWorkers: 'block',
		locale: 'zh-CN',
		hasTouch: touch,
		isMobile: touch && ENGINE !== 'firefox',
		viewport: { width, height: width === 390 ? 844 : 720 },
		reducedMotion: 'reduce',
	}
	const context = await browser.newContext(options)
	const p = await context.newPage(),
		owner = await browser.newPage(options)
	const mirror = width === 1366 && ENGINE === 'chromium' ? await context.newPage() : undefined
	p.setDefaultTimeout(10500)
	p.on('pageerror', (e) => errors.push(e.name))
	await p.addInitScript(() => {
		Object.defineProperty(navigator, 'clipboard', {
			value: {
				writeText: async (text) => {
					window.draftText = text
				},
			},
		})
	})
	const admin = await login(owner),
		editor = await login(p)
	const project = await admin.call('/projects', { title: '共享的风场记录' })
	const pid = '/projects/' + project.id
	const view = project.views.find((v) => v.view_kind === 'kanban')
	const t = await admin.call(pid + '/tasks', { title: '海岛东侧观测站', description: '<p>旧版观测计划</p>' })
	const related = await admin.call(pid + '/tasks', { title: '岛屿站关联记录' })
	const endpoint = '/tasks/' + t.id
	const api = url + '/api/v2' + endpoint
	await admin.call(pid + '/users', { username: editor.username, permission: 1 })
	await admin.call(endpoint + '/comments', { comment: '<p>留档的交接信息</p>' })
	await admin.call(endpoint + '/relations', { other_task_id: related.id, relation_kind: 'related' })
	const privateProject = await editor.call('/projects', { title: '个人独立记录' })
	const untouched = await editor.call('/projects/' + privateProject.id + '/tasks', { title: '备用笔记' })
	const editorID = (await editor.call('/user')).id
	const names = [
		'task-description-' + t.id,
		'task-comment-' + t.id,
		'task-comment-' + t.id + '-edit-15',
		'task-comment-' + untouched.id,
	]
	const keys = names.map((name) => 'editorDraft-v2:%2Fapi%2Fv2:1:' + editorID + ':' + name)
	const stored = () => p.evaluate((list) => list.map((key) => localStorage.getItem(key)), keys)
	const activate = (node) => (touch ? node.tap() : node.click())
	const get = (name, root = p) => root.getByRole('button', { name, exact: true })
	const focus = async () => {
		const read = p.waitForResponse((r) => r.request().method() === 'GET' && r.url().split('?')[0] === api)
		await p.evaluate(() => window.dispatchEvent(new Event('visibilitychange')))
		return (await read).status()
	}
	const snap = async (label) => {
		await p.screenshot({ path: out + '/access-' + width + '-' + label + '.png', animations: 'disabled' })
		assert.ok(
			await p.evaluate(() =>
				[...document.querySelectorAll('html,dialog.detail,.rescue,textarea')].every(
					(x) => x.scrollWidth <= x.clientWidth + 2,
				),
			),
			label + ' overflow',
		)
	}
	let calls = 0
	p.on('request', (req) => {
		const u = new URL(req.url())
		if (u.origin !== url && !['data:', 'blob:'].includes(u.protocol)) errors.push('external')
		if (
			['PATCH', 'POST', 'DELETE'].includes(req.method()) &&
			[api, api + '/comments'].includes(u.origin + u.pathname)
		)
			calls++
	})
	const location = url + pid + '/' + view.id + '?task=' + t.id
	await p.goto(location)
	const panel = p.locator('dialog.detail'),
		desc = panel.locator('.description'),
		comment = panel.locator('.discussion')
	await expect(comment).toContainText('留档的交接信息')
	await expect(desc).toContainText('旧版观测计划')
	await expect(panel).toContainText('岛屿站关联记录')
	if (mirror) {
		mirror.on('pageerror', (e) => errors.push(e.name))
		await mirror.goto(location)
		await expect(mirror.locator('dialog.detail .description')).toContainText('旧版观测计划')
		await expect(get('编辑任务', mirror)).toBeEnabled()
	}
	await p.evaluate((list) => {
		localStorage.setItem(list[2], '<p>旧评论存档</p>')
		localStorage.setItem(list[3], '<p>其他项目草稿</p>')
	}, keys)
	await activate(get('写评论', comment))
	const commentary = comment.getByRole('textbox', { name: '评论正文' })
	await commentary.fill('我的评论草稿')
	await activate(get('编辑描述', desc))
	const editorField = desc.getByRole('textbox', { name: '任务描述', exact: true })
	await editorField.fill('我的描述草稿')
	await expect
		.poll(stored)
		.toEqual([
			expect.stringContaining('我的描述草稿'),
			expect.stringContaining('我的评论草稿'),
			'<p>旧评论存档</p>',
			'<p>其他项目草稿</p>',
		])
	const rescue = panel.locator('.rescue textarea')
	// Only the first case stubs a transient failure. Keep the same task and
	// in-memory draft across manual retry. Never auto-replay the pending write.
	if (width === 1366) {
		await p.route(
			(destination) => destination.origin + destination.pathname === api,
			(route) =>
				route.fulfill({
					status: 503,
					contentType: 'application/problem+json',
					json: { detail: 'unavailable' },
				}),
			{ times: 1 },
		)
		assert.equal(await focus(), 503)
		await expect(rescue).toHaveCount(2)
		await expect(panel).toContainText('无法刷新任务')
		await activate(get('重试', panel))
		await expect(editorField).toContainText('我的描述草稿')
		await expect(commentary).toContainText('我的评论草稿')
	}
	await activate(get('重命名', panel))
	const title = panel.getByRole('textbox', { name: '任务标题', exact: true })
	await title.fill('标题草稿')
	await admin.role(pid, editor.username, 0)
	assert.equal(await focus(), 200)
	await expect(rescue).toHaveCount(2)
	await expect(rescue.first()).toHaveValue('我的描述草稿')
	await expect(rescue.last()).toHaveValue('我的评论草稿')
	await expect(panel).toContainText('旧版观测计划')
	await expect(panel).toContainText('岛屿站关联记录')
	await expect(title).not.toBeEditable()
	await activate(get('复制标题', panel.locator('.inline-editor')))
	assert.equal(await p.evaluate(() => window.draftText), '标题草稿')
	await expect(get('编辑任务', panel)).toHaveCount(0)
	if (mirror) {
		await expect(get('编辑任务', mirror)).toHaveCount(0)
		await expect(mirror.locator('dialog.detail .description')).toContainText('旧版观测计划')
	}
	await expect(get('保存描述', panel)).toHaveCount(0)
	await expect(get('发布评论', panel)).toHaveCount(0)
	await activate(get('复制草稿文字', desc))
	assert.equal(await p.evaluate(() => window.draftText), '我的描述草稿')
	await snap('read-only')
	await activate(get('复制草稿文字', comment))
	assert.equal(await p.evaluate(() => window.draftText), '我的评论草稿')
	p.once('dialog', (d) => d.dismiss())
	await activate(get('放弃草稿', comment))
	await expect(rescue).toHaveCount(2)
	if (width === 1366) {
		await p.waitForTimeout(5100)
		p.once('dialog', (d) => d.accept())
		await activate(get('放弃草稿', comment))
		await expect(rescue).toHaveCount(1)
		assert.equal((await stored())[1], null)
	}
	assert.equal(calls, 0)
	// A revoked GET must evict old content, associations and the draft containing
	// the old body, without deleting another project's independent draft.
	await admin.role(pid, editor.username, null)
	assert.ok([403, 404].includes(await focus()))
	await expect(panel).toHaveCount(0)
	await expect(p.locator('body')).not.toContainText(
		/海岛东侧观测站|旧版观测计划|岛屿站关联记录|留档的交接信息|我的评论草稿|我的描述草稿/,
	)
	await expect.poll(stored).toEqual([null, null, null, '<p>其他项目草稿</p>'])
	await expect(p.locator('[data-open="' + t.id + '"]')).toHaveCount(0)
	await snap('revoked')
	if (mirror) {
		await expect(mirror.locator('dialog.detail')).toHaveCount(0)
		await expect(mirror.locator('body')).not.toContainText(/旧版观测计划|海岛东侧观测站|岛屿站关联记录/)
		await mirror.close()
	}
	await admin.call(pid + '/users', { username: editor.username, permission: 1 })
	await p.goto(location)
	await expect(get('编辑描述', desc)).toBeEnabled()
	await expect(get('查看草稿', desc)).toHaveCount(0)
	await expect(comment).toContainText('留档的交接信息')
	assert.equal(calls, 0)
	// If membership changes while the editor is still foregrounded, the
	// failed PATCH has to check task readability before refreshing the catalog.
	if (width === 390 || width === 320) {
		await activate(get('编辑描述', desc))
		await editorField.fill('尚未发送的修订')
		await admin.role(pid, editor.username, width === 390 ? 0 : null)
		const trace = []
		p.on('response', (resp) => {
			if (resp.url().split('?')[0] === api) trace.push([resp.request().method(), resp.status()])
		})
		await activate(get('保存描述', desc))
		if (width === 390) {
			await expect(rescue).toHaveCount(1)
			await expect(rescue).toHaveValue('尚未发送的修订')
			await expect
				.poll(stored)
				.toEqual([expect.stringContaining('尚未发送的修订'), null, null, '<p>其他项目草稿</p>'])
		} else {
			await expect(panel).toHaveCount(0)
			await expect.poll(stored).toEqual([null, null, null, '<p>其他项目草稿</p>'])
		}
		assert.equal(calls, 1)
		assert.equal(trace[0][0], 'PATCH')
		assert.ok([403, 404].includes(trace[0][1]))
		assert.equal(trace[1][0], 'GET')
		assert.ok((width === 390 ? [200] : [403, 404]).includes(trace[1][1]))
		assert.equal(trace.length, 2, 'Duplicate access refresh or write')
		assert.match((await admin.call(endpoint)).description, /旧版观测计划/)
	}
	await context.close()
	await owner.close()
	console.log(ENGINE, width, 'read loss, downgrade, copied draft, unrelated draft, regrant')
}
try {
	for (const width of [1366, 390, 320]) await run(width)
	assert.deepEqual(errors, [])
} finally {
	await browser.close()
}
