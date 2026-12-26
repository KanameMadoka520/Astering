/** Legacy project links and About, loopback candidate only. Run via preview.py. */
import { chromium, expect as baseExpect } from '@playwright/test'
import { mkdirSync, mkdtempSync } from 'node:fs'
import { randomBytes } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import assert from 'node:assert/strict'
const { LAB_ORIGIN: base } = process.env
assert.ok(process.env.DATABASE_URL?.endsWith('/candidate') && /^http:\/\/127\.0\.0\.1:\d+$/.test(base))
const expect = baseExpect.configure({ timeout: 11000 })
const out = process.env.ROUTES_EVIDENCE ?? mkdtempSync('/tmp/astering-routes-')
mkdirSync(out, { recursive: true })
async function account() {
	const login = {
		username: 'profile' + randomBytes(5).toString('hex'),
		password: randomBytes(20).toString('hex'),
	}
	execFileSync('python3', ['-B', '../tools/rewrite/settings/fixture.py'], { input: JSON.stringify(login) })
	const auth = await fetch(base + '/api/v2/login', {
		method: 'POST',
		headers: { 'Content-Type': 'application/json' },
		redirect: 'error',
		body: JSON.stringify(login),
	})
	const { token } = await auth.json()
	assert.ok(token)
	async function call(path, body) {
		const r = await fetch(base + '/api/v2' + path, {
			method: body ? 'POST' : 'GET',
			headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token },
			redirect: 'error',
			body: body ? JSON.stringify(body) : undefined,
		})
		assert.ok(r.ok, path + ' ' + r.status)
		return r.json()
	}
	return { login, call }
}
const owner = await account(),
	reader = await account(),
	editor = await account()
const title = '曙光计划 · 观测数据平台'
const project = await owner.call('/projects', {
	title,
	identifier: 'OBSV',
	description:
		'<p>追踪观测站每条记录，按月核对测绘数据。</p><p><a href="https://example.test/credits">观测说明</a></p>',
})
const root = '/projects/' + project.id
const child = await owner.call('/projects', { title: '夜间观测', parent_project_id: project.id })
await owner.call(root + '/users', { username: reader.login.username, permission: 0 })
await owner.call(root + '/users', { username: editor.login.username, permission: 1 })
const browser = await chromium.launch()
const btn = (loc, name) => loc.getByRole('button', { name, exact: true })
const errors = [],
	attempts = []
let storage
async function trial(width, height, role = owner) {
	const ctx = await browser.newContext({
		locale: 'zh-CN',
		viewport: { width, height },
		storageState: role === owner ? storage : undefined,
		isMobile: width < 600,
		hasTouch: width < 600,
	})
	const p = await ctx.newPage()
	const popup = p.locator('dialog[open]').last()
	p.setDefaultTimeout(10500)
	p.on('pageerror', (e) => errors.push(e.name))
	await p.route('**/*', (r) => {
		const u = new URL(r.request().url())
		if (u.origin !== base) {
			attempts.push(u.protocol)
			return r.abort()
		}
		return r.continue()
	})
	async function capture(label) {
		await p.evaluate(() => document.fonts.ready)
		await p.waitForTimeout(140)
		const overflow = await p.evaluate(() =>
			['html', '.entry', '.about', 'dialog[open]', 'dialog form', '.description'].filter((s) => {
				const el = document.querySelector(s)
				return el && el.scrollWidth > el.clientWidth + 1
			}),
		)
		assert.deepEqual(overflow, [])
		assert.deepEqual(errors, [])
		assert.deepEqual(attempts, [])
		await p.screenshot({ path: out + '/routes-' + width + '-' + label + '.png' })
		console.log(width, label)
	}
	let entered = false
	try {
		await p.goto(base + '/lists/' + project.id + '/info?keep=1#anchor')
		if (role !== owner || !storage) {
			await p.locator('input[autocomplete=username]:visible').fill(role.login.username)
			await p.locator('#password').fill(role.login.password)
			await p.locator('button[type=submit]').click()
			await p.locator('input[autocomplete=username]').waitFor({ state: 'hidden' })
		}
		entered = true
		await p.waitForURL(base + root + '/info?keep=1#anchor')
		await expect(p.locator('.entry h1')).toHaveText(title)
		const link = p.getByText('观测说明', { exact: true })
		await expect(link).toHaveAttribute('target', '_blank')
		await expect(link).toHaveAttribute('rel', /noopener/)
		await expect(p.locator('.entry')).toContainText('夜间观测')
		if (role !== owner) {
			await capture(role === reader ? 'reader' : 'editor')
			const allowed = role === editor
			assert.equal(await p.getByText('编辑项目', { exact: true }).count(), allowed ? 1 : 0)
			await p.goto(base + root + '/settings/edit')
			if (allowed) {
				await popup.waitFor()
				await expect(btn(popup, '归档项目')).toHaveCount(0)
				await expect(btn(popup, '标记项目完成')).toHaveCount(0)
			} else await expect(p.locator('main')).toContainText('没有权限进行此操作')
			await p.goto(base + root + '/settings/delete')
			await expect(p.locator('main')).toContainText('没有权限进行此操作')
			await expect(popup).toHaveCount(0)
			return
		}
		await capture('info')
		await p.getByText('新建子项目', { exact: true }).click()
		await expect(popup.getByLabel('上级项目')).toHaveValue(String(project.id))
		await capture('new')
		if (width === 1366) {
			await popup.locator('input[name=title]').fill('持续跟进 · 远程测量')
			await btn(popup, '创建并打开').click()
			await popup.waitFor({ state: 'hidden' })
			const list = await owner.call('/projects')
			const next = list.items.find((x) => x.title === '持续跟进 · 远程测量')
			assert.equal(next?.parent_project_id, project.id)
		} else await btn(popup, '取消').click()
		await p.goto(base + root + '/settings/edit')
		await popup.locator('summary').click()
		const desc = popup.getByRole('textbox', { name: '项目说明' })
		await expect(desc).toContainText('观测说明')
		await capture('edit')
		if (width === 1366) {
			await desc.press('Control+End')
			await desc.press('Enter')
			await desc.pressSequentially('Station B')
			p.once('dialog', (d) => d.dismiss())
			await btn(popup, '取消').click()
			await expect(desc).toContainText('Station B')
			await btn(popup, '保存').click()
			await popup.waitFor({ state: 'hidden' })
			assert.ok((await owner.call(root)).description.includes('Station B'))
		} else await btn(popup, '取消').click()
		if ([1366, 320].includes(width)) {
			await p.goto(base + root + '/settings/duplicate')
			await expect(popup).toContainText('复制项目')
			await capture('duplicate')
			await p.keyboard.press('Escape')
			await p.goto(base + root + '/settings/delete')
			await popup.getByLabel('确认项目名称').waitFor()
			await expect(btn(popup, '永久删除')).toBeDisabled()
			await capture('delete')
			await btn(popup, '取消').click()
			const branch = '/projects/' + child.id
			await p.goto(base + branch + '/settings/archive')
			await expect(popup).toContainText('归档这个项目')
			await capture('archive')
			if (width === 1366) {
				await btn(popup, '确认').click()
				await popup.waitFor({ state: 'hidden' })
				assert.equal((await owner.call(branch)).is_archived, true)
				await p.goto(base + branch + '/settings/archive')
				await expect(popup).toContainText('恢复这个项目')
				await btn(popup, '确认').click()
				await popup.waitFor({ state: 'hidden' })
				assert.equal((await owner.call(branch)).is_archived, false)
			} else await btn(popup, '取消').click()
			await p.goto(base + '/projects/new')
			await expect(popup).toContainText('新建项目')
			await btn(popup, '取消').click()
		}
		await btn(p, '账户与显示').click()
		await btn(popup, '关于 Astering').click()
		await expect(p.locator('.about h1')).toHaveText('Astering')
		await expect(p.locator('.about dl')).toContainText('3.0.0')
		await capture('about')
		if (width === 320) {
			await popup.waitFor({ state: 'hidden' })
			await p.goto(base + root)
			await btn(p, '项目操作').click()
			await popup.getByLabel('项目说明').waitFor()
			await capture('menu')
		}
		storage = await ctx.storageState()
	} catch (e) {
		if (entered && !(await p.locator('input[type=password]').count()))
			await p.screenshot({ path: out + '/routes-' + width + '-error.png' })
		throw e
	} finally {
		await ctx.close()
	}
}
try {
	for (const [w, h] of [
		[1366, 720],
		[320, 640],
		[390, 844],
		[768, 460],
		[900, 950],
		[2048, 1152],
	])
		await trial(w, h)
	await trial(390, 844, reader)
	await trial(390, 844, editor)
} finally {
	await browser.close()
}
