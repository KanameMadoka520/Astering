import { chromium, expect as baseExpect } from '@playwright/test'
import { mkdirSync, mkdtempSync } from 'node:fs'
import { randomBytes } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import assert from 'node:assert/strict'
const { LAB_ORIGIN: base } = process.env
assert.ok(process.env.DATABASE_URL?.endsWith('/candidate') && /^http:\/\/127\.0\.0\.1:\d+$/.test(base))
const expect = baseExpect.configure({ timeout: 15000 })
const out = process.env.QUICK_EVIDENCE ?? mkdtempSync('/tmp/astering-quick-')
mkdirSync(out, { recursive: true })
const who = 'profile' + randomBytes(5).toString('hex')
const login = { username: who, password: randomBytes(20).toString('hex') }
const browser = await chromium.launch()
const errors = []
const attempts = []
const btn = (loc, name) => loc.getByRole('button', { name, exact: true })

const api = async (url, body, method) => {
	const res = await fetch(base + '/api/v2' + url, {
		method: method ?? (body ? 'POST' : 'GET'),
		redirect: 'error',
		headers: {
			'Content-Type': method === 'PATCH' ? 'application/merge-patch+json' : 'application/json',
			...(token ? { Authorization: 'Bearer ' + token } : {}),
		},
		body: body ? JSON.stringify(body) : undefined,
	})
	return res
}
let token, storageState, fixture
async function logIn(p) {
	await p.locator('input[autocomplete=username]:visible').fill(who)
	await p.locator('#password').fill(login.password)
	await p.locator('button[type=submit]').click()
	await p.locator('input[autocomplete=username]:visible').waitFor({ state: 'hidden' })
}
async function run(w, h) {
	const test = w === 1366,
		mobile = w < 600
	const context = await browser.newContext({
		storageState,
		locale: 'zh-CN',
		viewport: { width: w, height: h },
		isMobile: mobile,
		hasTouch: mobile,
		timezoneId: 'Europe/Berlin',
	})
	const page = await context.newPage()
	const preview = page.locator('dialog.drive-ui[open]')
	const check = preview.getByRole('checkbox')
	const confirm = preview.getByRole('button', { name: /确认添加/ })
	const create = page.locator('[data-add]').first()
	const input = page.locator('.composer textarea').first()
	const project = fixture.project
	const board = base + '/projects/' + project + '/' + fixture.board
	const writes = []
	const taskIDs = []
	let failLabel = false,
		failAssignee = false,
		failReceipt = false,
		failTask = false
	page.on('pageerror', (err) => errors.push(err.name))
	page.on('response', async (r) => {
		if (
			r.request().method() === 'POST' &&
			r.status() === 201 &&
			/\/projects\/\d+\/tasks(?:\/bulk)?$/.test(r.url())
		) {
			const data = await r.json().catch(() => ({}))
			if (data.tasks) taskIDs.push(...data.tasks.map((t) => t.id))
			else if (data.id) taskIDs.push(data.id)
		}
	})
	await page.route('**/*', async (r) => {
		const req = r.request(),
			url = new URL(req.url()),
			path = url.pathname.slice('/api/v2'.length)
		if (url.origin !== base) {
			attempts.push(url.protocol)
			return r.abort()
		}
		if (req.method() !== 'POST' || !url.pathname.startsWith('/api/v2/')) return r.continue()
		const creating = /^\/projects\/\d+\/tasks(?:\/bulk)?$/.test(path)
		if (creating || /^\/tasks\/\d+\/(?:labels|assignees)$/.test(path) || path === '/labels')
			writes.push({ path, body: req.postDataJSON() })
		if (failLabel && /^\/tasks\/\d+\/labels$/.test(path)) {
			failLabel = false
			return r.fulfill({ status: 503, json: { detail: 'synthetic unavailable' } })
		}
		if (failTask && creating) {
			failTask = false
			return r.fulfill({ status: 409, json: { detail: 'synthetic capacity' } })
		}
		if ((failReceipt && creating) || (failAssignee && path.endsWith('/assignees'))) {
			if (creating) failReceipt = false
			else failAssignee = false
			const res = await r.fetch()
			assert.ok(res.ok())
			return r.abort('failed')
		}
		return r.continue()
	})
	async function capture(name) {
		await page.evaluate(() => document.fonts.ready)
		await page.waitForTimeout(140)
		await page.screenshot({ path: out + '/quick-' + w + '-' + name + '.png' })
		const over = await page.evaluate(() =>
			['html', 'dialog[open]', 'dialog.drive-ui[open] .inner', 'dialog.drive-ui[open] footer'].filter((s) => {
				const el = document.querySelector(s)
				return el && el.scrollWidth > el.clientWidth + 1
			}),
		)
		assert.deepEqual(over, [])
		assert.deepEqual(errors, [])
		assert.deepEqual(attempts, [])
		console.log(w, name)
	}
	const card = (id) => page.locator('[data-card="' + id + '"]')
	const last = async () => {
		await expect.poll(() => taskIDs.length).toBeGreaterThan(0)
		return (await api('/tasks/' + taskIDs.at(-1))).json()
	}
	const postCount = () => writes.filter((v) => v.path.includes('/projects/')).length
	try {
		await page.goto(board)
		if (!storageState) await logIn(page)
		if (new URL(page.url()).pathname !== new URL(board).pathname) await page.goto(board)
		await create.click()
		const title = '沿岸试验 · ' + w
		await input.fill(title + ' 明天 下午3点半 每周 !4')
		await input.dispatchEvent('compositionstart', { data: '明' })
		await input.dispatchEvent('keydown', { key: 'Enter', code: 'Enter' })
		await expect(preview).toHaveCount(0)
		assert.equal(writes.length, 0)
		await input.dispatchEvent('compositionend', { data: '明天' })
		await input.press('Enter')
		await expect(confirm).toBeEnabled()
		await expect(preview).toContainText('15:30')
		await expect(preview).toContainText('-15 分钟')
		await capture('verify')
		await confirm.click()
		await expect(preview).toHaveCount(0)
		await expect(input).toHaveValue('')
		const saved = await last()
		assert.equal(saved.title, title)
		assert.equal(saved.priority, 4)
		assert.equal(saved.repeat_after, 604800)
		assert.equal(saved.reminders[0].relative_period, -900)
		assert.equal(new Date(saved.due_date).getUTCHours(), 7)
		assert.ok(writes[0].body.bucket_id)
		await expect(card(saved.id)).toBeVisible()
		await input.fill('越权检测 +只读项目 !3')
		await input.press('Enter')
		await expect(preview).toContainText('没有新建任务的权限')
		await expect(confirm).toHaveCount(0)
		await capture('readonly')
		await btn(preview, '返回编辑').click()
		await expect(input).toHaveValue('越权检测 +只读项目 !3')
		const line = '现场核对 ' + w + ' +"第二 现场" *清单' + w + ' @' + who + ' !5'
		await input.fill(line)
		await input.press('Enter')
		await expect(preview).toContainText('第二 现场')
		await expect(preview).toContainText('@' + who)
		await expect(confirm).toBeDisabled()
		assert.equal(postCount(), 1)
		await capture('cross')
		await check.check()
		await expect(confirm).toBeEnabled()
		if (test) failLabel = failAssignee = true
		await confirm.click()
		if (test) {
			const retry = btn(preview, '重试缺失关联')
			await expect(retry).toBeEnabled()
			await expect(preview).toContainText('不会重复创建任务')
			await capture('missing')
			await retry.click()
			await expect(retry).toHaveCount(0)
			assert.equal(writes.filter((w) => w.path.endsWith('/assignees')).length, 1)
			assert.equal(writes.filter((w) => /^\/tasks\/\d+\/labels$/.test(w.path)).length, 2)
		}
		await expect(preview.locator('h2')).toHaveText('任务已创建')
		await expect(preview.locator('footer').getByRole('button', { name: '关闭' })).toBeEnabled()
		await preview.locator('footer').getByRole('button', { name: '关闭' }).click()
		assert.equal(postCount(), 2)
		assert.equal(writes[1].body.bucket_id, undefined)
		assert.equal(writes[1].path, '/projects/' + fixture.target + '/tasks')
		const cross = await last()
		assert.equal(cross.project_id, fixture.target)
		assert.equal(cross.labels[0].title, '清单' + w)
		assert.equal(cross.assignees[0].username, who)
		await input.fill('按原文 +不存在')
		await input.press('Enter')
		await expect(preview).toContainText('未找到唯一项目')
		await btn(preview, '按原文添加').click()
		await expect(preview).toContainText('本地草稿')
		await confirm.click()
		await expect(preview).toHaveCount(0)
		assert.equal((await last()).title, '按原文 +不存在')
		if (test || w === 320) {
			const batch = '组装 !1\n测试 明天 !4\n质检'
			await input.fill(batch)
			await input.press('Control+Enter')
			await expect(confirm).toBeEnabled()
			await capture('batch')
			failTask = true
			await confirm.click()
			await expect(preview).toContainText('保存失败')
			await btn(preview, '返回编辑').click()
			await expect(input).toHaveValue(batch)
			await input.press('Control+Enter')
			await confirm.click()
			await expect(preview).toHaveCount(0)
			assert.equal(writes.at(-1).body.tasks.length, 3)
			await expect(input).toHaveValue('')
			await input.fill('测试断线 !2')
			await input.press('Enter')
			failReceipt = true
			await confirm.click()
			await expect(preview).toContainText('未收到可靠的创建回执')
			await expect(confirm).toHaveCount(0)
			await capture('uncertain')
			await btn(preview, '返回编辑').click()
			await expect(input).toHaveValue('测试断线 !2')
			await input.fill('')
			for (const kind of ['list', 'table', 'gantt']) {
				await page.goto(base + '/projects/' + project + '/' + fixture[kind])
				await btn(page, '新建任务').first().click()
				const drawer = page.locator('dialog[open]').first()
				await drawer.getByLabel('任务标题').fill('资料归档 ' + kind + ' 明天 !1')
				await btn(drawer, '新建任务').click()
				await expect(confirm).toBeEnabled()
				await capture(kind)
				await confirm.click()
				await expect(drawer).toHaveCount(0)
				assert.equal(writes.at(-1).body.title, '资料归档 ' + kind)
				if (kind === 'gantt') assert.ok(writes.at(-1).body.start_date && writes.at(-1).body.end_date)
			}
		}
		storageState = await context.storageState()
		assert.deepEqual(errors, [])
		assert.deepEqual(attempts, [])
	} catch (e) {
		await page.screenshot({ path: out + '/quick-' + w + '-error.png' })
		console.log(
			'failure',
			w,
			errors,
			attempts,
			writes.map((w) => w.path),
		)
		throw e
	} finally {
		await context.close()
	}
}
try {
	const other = {
		username: 'profile' + randomBytes(5).toString('hex'),
		password: randomBytes(20).toString('hex'),
	}
	for (const user of [login, other])
		execFileSync('python3', ['-B', '../tools/rewrite/settings/fixture.py'], { input: JSON.stringify(user) })
	token = (await (await api('/login', other)).json()).token
	assert.ok(token)
	const readonly = await (await api('/projects', { title: '只读项目' })).json()
	assert.ok((await api('/projects/' + readonly.id + '/users', { username: who, permission: 0 })).ok)
	token = (await (await api('/login', login)).json()).token
	assert.ok(token)
	const p = await (await api('/projects', { title: '本地草稿' })).json()
	const q = await (await api('/projects', { title: '第二 现场' })).json()
	const detail = await (await api('/projects/' + p.id)).json()
	const kinds = Object.fromEntries(detail.views.map((v) => [v.view_kind, v.id]))
	fixture = { project: p.id, target: q.id, board: kinds.kanban, ...kinds }
	assert.ok(p.id && q.id && kinds.kanban)
	assert.ok(
		(
			await api(
				'/user/settings/general',
				{
					timezone: 'Asia/Shanghai',
					frontend_settings: {
						quick_add_magic_mode: 'vikunja',
						default_due_time: '09:45',
						quick_add_default_reminders: [{ relative_period: -900 }],
					},
				},
				'PATCH',
			)
		).ok,
	)
	for (const [w, h] of [
		[1366, 720],
		[320, 640],
		[390, 844],
		[768, 915],
		[900, 845],
		[2048, 1070],
	])
		await run(w, h)
	console.log('Quick entry checks passed')
} finally {
	await browser.close()
}
