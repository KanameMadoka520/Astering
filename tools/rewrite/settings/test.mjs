import { chromium, expect as baseExpect } from '@playwright/test'
import { mkdirSync, mkdtempSync } from 'node:fs'
import { randomBytes } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import assert from 'node:assert/strict'
const { LAB_ORIGIN: base } = process.env
assert.ok(process.env.DATABASE_URL?.endsWith('/candidate') && /^http:\/\/127\.0\.0\.1:\d+$/.test(base))
const expect = baseExpect.configure({ timeout: 15000 })
const out = process.env.PROFILE_EVIDENCE ?? mkdtempSync('/tmp/astering-settings-')
mkdirSync(out, { recursive: true })
const who = 'profile' + randomBytes(5).toString('hex')
const login = { username: who, password: randomBytes(20).toString('hex') }
const browser = await chromium.launch()
const errors = []
const attempts = []
const btn = (loc, name) => loc.getByRole('button', { name, exact: true })
const path = '/user/settings'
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
	const test = w === 1366
	const context = await browser.newContext({
		storageState,
		locale: 'zh-CN',
		viewport: { width: w, height: h },
		isMobile: w < 600,
		hasTouch: w < 600,
	})
	const page = await context.newPage()
	const data = page.locator('.profile-page')
	const body = data.locator('.profile-content')
	const link = (name) => data.getByRole('link', { name, exact: true })
	const field = (name) => body.getByLabel(name, { exact: true })
	const button = (name) => btn(body, name)
	const modal = page.locator('dialog[open]').last()
	let unsafe = false
	page.on('pageerror', (e) => errors.push(e.name))
	await page.route('**/*', async (r) => {
		const req = r.request()
		const u = new URL(req.url())
		if (u.origin !== base) {
			attempts.push(u.protocol)
			return r.abort()
		}
		if (req.method() === 'PUT' && u.pathname.endsWith('/settings/avatar')) {
			assert.equal(req.headers()['x-vikunja-image-mode'], 'webp')
		}
		if (req.method() === 'PATCH' && u.pathname.endsWith('/settings/general')) {
			const body = req.postDataJSON()
			assert.ok(!JSON.stringify(body).includes('live_notes'))
		}
		return r.continue()
	})
	async function capture(name) {
		assert.ok(!unsafe)
		await page.evaluate(() => document.fonts.ready)
		await page.waitForTimeout(120)
		await page.screenshot({ path: out + '/profile-' + w + '-' + name + '.png' })
		const overflow = await page.evaluate(() =>
			[
				...document.querySelectorAll(
					'body,.mast,.profile-page,.profile-layout,.profile-page nav,.profile-content,.profile-content section,.profile-links,.profile-head,.profile-content .grid,.profile-content .row,.commit,dialog[open],dialog[open] footer',
				),
			]
				.filter((el) => el.clientHeight && el.scrollWidth > el.clientWidth + 1)
				.map((el) => [el.className, el.scrollWidth - el.clientWidth]),
		)
		console.log(w, name, overflow)
		assert.deepEqual(errors, [])
		assert.deepEqual(attempts, [])
		assert.deepEqual(overflow, [])
	}
	try {
		await page.goto(base + path)
		if (!storageState) await logIn(page)
		if (new URL(page.url()).pathname !== path) await page.goto(base + path)
		await expect(field('显示名称')).toBeVisible()
		await capture('initial')
		const name = '巡检员 · ' + w
		await field('显示名称').fill(name)
		await body.getByRole('combobox', { name: '主题' }).selectOption(w === 390 ? 'starlight' : 'light')
		await body.getByRole('combobox', { name: '时区' }).selectOption('Asia/Shanghai')
		await field('默认截止时刻').fill('18:30')
		const view = test ? 'list' : 'kanban'
		await body.getByRole('combobox', { name: '默认视图' }).selectOption(view)
		if (test) {
			await body.locator('summary').click()
			await body.getByRole('combobox', { name: '评论排序' }).selectOption('asc')
			await body.getByRole('combobox', { name: '关联任务类型' }).selectOption('related')
			await body.getByRole('combobox', { name: '日期格式' }).selectOption('yyyy/mm/dd')
		}
		if (test) {
			page.once('dialog', (d) => d.dismiss())
			await link('登录设备').click()
			await expect(field('显示名称')).toHaveValue(name)
		}
		await button('保存设置').click()
		await expect(body).toContainText('更改已保存')
		await page.reload()
		await expect(field('显示名称')).toHaveValue(name)
		await expect(field('默认截止时刻')).toHaveValue('18:30')
		await expect(body.getByRole('combobox', { name: '默认视图' })).toHaveValue(view)
		await body.locator('summary').click()
		await body.locator('summary').scrollIntoViewIfNeeded()
		await capture('advanced')
		await expect(page.locator('html')).toHaveAttribute('data-tone', w === 390 ? 'stars' : 'light')
		if (test) {
			const state = await (await api('/user/settings/general')).json()
			assert.equal(state.frontend_settings.live_notes_keep_awake, true)
			assert.equal(state.frontend_settings.opaque_scoped_preference.room, 17)
			const projectURL = base + '/projects/' + fixture.project
			await page.goto(projectURL)
			await expect(page.locator('[data-view="list"]')).toBeVisible()
			await page.goto(projectURL + '/' + fixture.board)
			const card = page.locator('[data-card="' + fixture.task + '"]')
			await expect(card).toContainText('2027/01/08')
			await card.locator('[data-open]').click()
			const discussion = page.locator('.discussion')
			await btn(discussion, '最早优先').click()
			await expect(btn(discussion, '最新优先')).toBeEnabled()
			assert.equal(
				(await (await api('/user/settings/general')).json()).frontend_settings.comment_sort_order,
				'desc',
			)
			await btn(page, '添加关联').click()
			await expect(page.locator('.links select')).toHaveValue('related')
			await page.goto(base + '/')
			await btn(page, '最近查看').click()
			await expect(page.locator('section.compact')).toContainText('偏好联测')
			await page.goto(base + path)
		}
		await link('头像').click()
		await body.getByRole('combobox', { name: '头像来源' }).selectOption('marble')
		if (await button('保存头像').isEnabled()) {
			await button('保存头像').click()
			await expect(body).toContainText('头像已更新')
		}
		await body.getByRole('combobox', { name: '头像来源' }).selectOption('upload')
		const png = await page.evaluate(() => {
			const c = document.createElement('canvas')
			c.width = 350
			c.height = 210
			const ctx = c.getContext('2d')
			ctx.fillStyle = '#ffdf00'
			ctx.fillRect(0, 0, 350, 210)
			ctx.fillStyle = '#121212'
			ctx.beginPath()
			ctx.arc(168, 104, 75, 0, Math.PI * 2)
			ctx.fill()
			ctx.fillStyle = 'white'
			ctx.font = 'bold 80px sans-serif'
			ctx.fillText('A', 140, 132)
			return c.toDataURL('image/png').split(',')[1]
		})
		await field('选择图片').setInputFiles({
			name: 'portrait.png',
			mimeType: 'image/png',
			buffer: Buffer.from(png, 'base64'),
		})
		await field('裁剪为方形').check()
		await field('压缩为 WebP').check()
		await field('缩放').fill('1.2')
		await capture('crop')
		await button('保存头像').click()
		await expect(body).toContainText('头像已更新')
		await expect.poll(() => body.locator('.current img').evaluate((n) => n.naturalWidth)).toBeGreaterThan(30)
		await capture('avatar')
		await link('登录设备').click()
		await expect(body).toContainText('本次登录')
		await capture('devices')
		if (test) {
			await button('撤销').last().click()
			await capture('revoke')
			await btn(modal, '确认撤销').click()
			await expect(body).toContainText('该登录已撤销')
			assert.equal((await api('/user')).status, 401)
			token = undefined
		}
		await link('收件邮箱').click()
		await expect(body).toContainText('@example.test')
		await capture('email')
		if (test) {
			await field('新邮箱').fill(who + '-new@example.test')
			await field('当前密码').fill(login.password)
			await button('更改邮箱').click()
			await expect(body).toContainText('收件邮箱已更新')
			await expect(body).toContainText(who + '-new@example.test')
		}
		await link('两步验证').click()
		await expect(button('生成绑定二维码')).toBeVisible()
		await capture('totp')
		await link('登录密码').click()
		await capture('password')
		storageState = await context.storageState()
		if (test) {
			const pass = randomBytes(20).toString('hex')
			await field('当前密码').fill(login.password)
			await field('新密码').fill(pass)
			await field('再次输入新密码').fill(pass + 'x')
			await expect(button('更新密码并退出')).toBeDisabled()
			await field('再次输入新密码').fill(pass)
			await button('更新密码并退出').click()
			login.password = pass
			await logIn(page)
			await page.goto(base + path + '/totp')
			unsafe = true
			await field('当前密码').fill(login.password)
			await button('生成绑定二维码').click()
			await expect(body.locator('.qr img')).toBeVisible()
			await expect.poll(() => body.locator('.qr img').evaluate((n) => n.naturalWidth)).toBe(300)
			await expect(body.locator('code')).toHaveCount(0)
			await button('收起二维码').click()
			await link('登录设备').click()
			await link('两步验证').click()
			await expect(button('显示二维码')).toBeVisible()
			await expect(body.locator('img')).toHaveCount(0)
			await expect(body.locator('code')).toHaveCount(0)
			// This disposable account is not reused. Pending setup remains
			// disabled. Neither the secret nor QR image is copied to disk or logs.
			assert.deepEqual(errors, [])
		}
	} catch (e) {
		if (!unsafe) await page.screenshot({ path: out + '/profile-' + w + '-error.png' })
		console.log('UI errors', errors, attempts)
		throw e
	} finally {
		await context.close()
	}
}
try {
	execFileSync('python3', ['-B', '../tools/rewrite/settings/fixture.py'], { input: JSON.stringify(login) })
	token = (await (await api('/login', login)).json()).token
	assert.ok(token)
	const project = await (await api('/projects', { title: '偏好联测' })).json()
	const detail = await (await api('/projects/' + project.id)).json()
	const board = detail.views.find((v) => v.view_kind === 'kanban')
	const task = await (
		await api('/projects/' + project.id + '/tasks', {
			title: '检查时间格式',
			due_date: '2027-01-08T15:22:00+08:00',
		})
	).json()
	assert.ok(board.id && task.id)
	fixture = { project: project.id, task: task.id, board: board.id }
	assert.ok(
		(
			await api(
				'/user/settings/general',
				{ frontend_settings: { live_notes_keep_awake: true, opaque_scoped_preference: { room: 17 } } },
				'PATCH',
			)
		).ok,
	)
	for (const [w, h] of [
		[320, 640],
		[390, 844],
		[768, 915],
		[900, 845],
		[2048, 1070],
		[1366, 720],
	])
		await run(w, h)
	console.log('Profile settings checks passed')
} finally {
	await browser.close()
}
