/** Disposable accounts and projects on the isolated Rust service. */
import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { expect as baseExpect } from '@playwright/test'
import { browser, out, url, ENGINE, request } from './lab.mjs'
const expect = baseExpect.configure({ timeout: 11000 })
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
		patch: async (path, body) => {
			const result = await fetch(url + '/api/v2' + path, {
				method: 'PATCH',
				headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
				redirect: 'error',
				body: JSON.stringify(body),
			})
			assert.ok(result.ok, 'second writer ' + result.status)
		},
	}
}
async function run(width) {
	const touch = width < 500
	const options = {
		locale: 'zh-CN',
		hasTouch: touch,
		isMobile: touch && ENGINE !== 'firefox',
		viewport: { width, height: width === 390 ? 844 : 720 },
		reducedMotion: 'reduce',
	}
	const p = await browser.newPage(options)
	const second = await browser.newPage(options)
	for (const page of [p, second]) {
		page.setDefaultTimeout(11500)
		page.on('pageerror', (e) => errors.push(e.name))
		page.on('request', (req) => {
			const u = new URL(req.url())
			if (u.origin !== url && !['data:', 'blob:'].includes(u.protocol)) errors.push('external')
		})
	}
	const { call, patch } = await login(p)
	const writer = await login(second)
	const project = await call('/projects', { title: '回声峡谷 · 采样与交接' })
	const path = '/projects/' + project.id
	const view = project.views.find((v) => v.view_kind === 'kanban')
	const viewPath = path + '/views/' + view.id
	const onBoard = url + path + '/' + view.id
	const buckets = viewPath + '/buckets'
	const first = (await call(buckets)).items[0]
	const alpha = await call(buckets, { title: '风场记录' })
	const beta = await call(buckets, { title: '风场记录' })
	await call(path + '/users', { username: writer.username, permission: 1 })
	await call(path + '/tasks/bulk', {
		tasks: Array.from({ length: 35 }, (_, i) => ({ title: '校准点位 · ' + (i + 1), bucket_id: first.id })),
	})
	const activate = async (node) => (touch ? node.tap() : node.click())
	const station = (id) => p.locator('[data-station="' + id + '"]')
	const lane = (id) => p.locator('[data-lane="' + id + '"]')
	const fold = (id) => p.locator('[data-fold="' + id + '"]')
	const dialog = p.locator('dialog[open]')
	const choose = (id) => activate(station(id))
	const snapshot = async (name) => {
		await p.evaluate(() => document.fonts.ready)
		await p.screenshot({ path: out + '/menu-' + width + '-' + name + '.png' })
		assert.ok(
			await p.evaluate(
				() =>
					document.documentElement.scrollWidth <= innerWidth + 1 &&
					[...document.querySelectorAll('dialog[open] .content,dialog[open] button,.mast,.ba-tools')].every(
						(n) => n.scrollWidth <= n.clientWidth + 2,
					),
			),
			'horizontal overflow ' + name,
		)
	}
	const read = () => call(viewPath)
	const edit = async (id) => {
		await choose(id)
		await activate(lane(id).getByRole('button', { name: /编辑栏目/ }))
		await expect(dialog.getByLabel('栏目名称')).toBeVisible()
	}
	const role = (name) => dialog.locator('[data-role="' + name + '"]')
	const confirm = () => activate(dialog.getByRole('button', { name: '确认更改' }))
	const change = async (name, value, stale = false) => {
		const receipt = p.waitForResponse(
			(r) => r.request().method() === 'PATCH' && new URL(r.url()).pathname === '/api/v2' + viewPath,
		)
		await confirm()
		const res = await receipt
		assert.equal(res.status(), stale ? 409 : 200)
		const ops = res.request().postDataJSON()
		assert.ok(ops.find((o) => o.op === 'test' && o.path === '/updated'))
		assert.ok(ops.find((o) => o.op === 'test' && o.path === '/' + name))
		assert.deepEqual(
			ops.filter((o) => o.op === 'replace'),
			[{ op: 'replace', path: '/' + name, value }],
		)
		if (!stale) {
			await expect(dialog).toHaveCount(0)
			assert.equal((await read())[name], value)
		}
	}
	try {
		await p.goto(onBoard)
		await expect(fold(first.id)).toHaveAttribute('aria-expanded', 'true')
		// Old unsafely scoped browser state is ignored. Restoring a collapsed
		// lane must return the actual virtual scroll position, not row zero.
		await p.evaluate(
			([project, id]) =>
				localStorage.setItem('collapsedBuckets', JSON.stringify({ [project]: { [id]: true } })),
			[project.id, first.id],
		)
		await p.reload()
		await expect(fold(first.id)).toHaveAttribute('aria-expanded', 'true')
		const viewport = lane(first.id).locator('[data-viewport]')
		await expect(lane(first.id).locator('[data-open]').first()).toBeVisible()
		await viewport.evaluate((n) => n.scrollTo(0, 840))
		await expect.poll(() => viewport.evaluate((n) => n.scrollTop)).toBeGreaterThan(450)
		await p.waitForTimeout(140)
		if (touch) await activate(fold(first.id))
		else await fold(first.id).press('Enter')
		await expect(fold(first.id)).toHaveAttribute('aria-expanded', 'false')
		await expect(fold(first.id)).toBeFocused()
		await snapshot('folded')
		await activate(fold(first.id))
		await expect.poll(() => viewport.evaluate((n) => n.scrollTop)).toBeGreaterThan(450)
		await choose(alpha.id)
		await activate(fold(alpha.id))
		await expect(fold(alpha.id)).toHaveAttribute('aria-expanded', 'false')
		await expect(fold(beta.id)).toHaveAttribute('aria-expanded', 'true')
		await p.reload()
		await expect(fold(alpha.id)).toHaveAttribute('aria-expanded', 'false')
		await p.goto(onBoard + '?bucket=' + alpha.id)
		await expect(fold(alpha.id)).toHaveAttribute('aria-expanded', 'true')
		await choose(beta.id)
		await activate(fold(beta.id))
		await activate(p.locator('.ba-tools').getByRole('button', { name: '显示设置' }))
		await activate(dialog.getByRole('button', { name: '展开全部栏目' }))
		await p.keyboard.press('Escape')
		await expect(fold(beta.id)).toHaveAttribute('aria-expanded', 'true')
		await edit(alpha.id)
		await dialog.getByLabel('栏目名称').fill('未保存')
		await expect(role('default_bucket_id')).toBeDisabled()
		await dialog.getByLabel('栏目名称').fill('风场记录')
		await activate(role('default_bucket_id'))
		await snapshot('confirm')
		await change('default_bucket_id', alpha.id)
		const sample = await call(path + '/tasks', { title: '在默认栏目新建' })
		await p.reload()
		await edit(beta.id)
		await activate(role('done_bucket_id'))
		await change('done_bucket_id', beta.id)
		await choose(alpha.id)
		const card = lane(alpha.id).locator('[data-card="' + sample.id + '"]')
		await activate(card.locator('[data-move]'))
		const target = dialog.locator('[data-destination="' + beta.id + '"]')
		await expect(target).toContainText('标记完成')
		await activate(target)
		await expect(dialog).toHaveCount(0)
		await expect(lane(beta.id).locator('[data-card="' + sample.id + '"]')).toBeVisible()
		assert.equal((await call('/tasks/' + sample.id)).done, true)
		await edit(beta.id)
		await activate(role('done_bucket_id'))
		await change('done_bucket_id', 0)
		assert.equal((await call('/tasks/' + sample.id)).done, true)
		await choose(alpha.id)
		await activate(lane(alpha.id).locator('[data-add]'))
		const draft = lane(alpha.id).locator('textarea')
		await draft.fill('并发修改时必须保留这份草稿')
		await edit(alpha.id)
		await activate(role('default_bucket_id'))
		await patch(viewPath, [{ op: 'replace', path: '/default_bucket_id', value: beta.id }])
		await change('default_bucket_id', 0, true)
		await expect(dialog.locator('[role="alert"]').first()).toBeVisible()
		await snapshot('conflict')
		await expect(draft).toHaveValue('并发修改时必须保留这份草稿')
		assert.equal((await read()).default_bucket_id, beta.id)
		await p.keyboard.press('Escape')
		await edit(beta.id)
		await activate(role('default_bucket_id'))
		await change('default_bucket_id', 0)
		await expect(draft).toHaveValue('并发修改时必须保留这份草稿')
		await draft.fill('')
		await second.goto(onBoard + '?bucket=' + alpha.id)
		await activate(second.locator('[data-lane="' + alpha.id + '"]').getByRole('button', { name: /编辑栏目/ }))
		await expect(second.getByLabel('栏目名称')).toBeVisible()
		await expect(second.locator('[data-role]')).toHaveCount(0)
		console.log(
			'PASS',
			ENGINE,
			width,
			'virtual column restore, duplicate names, deep link, role set/clear, default create, move to Done, 409, writer scope',
		)
	} catch (e) {
		await p.screenshot({ path: out + '/menu-' + width + '-issue.png' })
		await second.screenshot({ path: out + '/menu-' + width + '-writer-issue.png' })
		throw e
	} finally {
		await p.close()
		await second.close()
	}
}
try {
	for (const width of [1366, 390, 320]) await run(width)
	assert.deepEqual(errors, [])
} finally {
	await browser.close()
}
