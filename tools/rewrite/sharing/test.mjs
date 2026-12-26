import { chromium, expect as baseExpect } from '@playwright/test'
import { mkdirSync, mkdtempSync } from 'node:fs'
import assert from 'node:assert/strict'
const { LAB_LOGIN, LAB_ORIGIN: backend } = process.env
assert.ok(
	LAB_LOGIN &&
		process.env.DATABASE_URL?.endsWith('/candidate') &&
		/^http:\/\/127\.0\.0\.1:\d+$/.test(backend),
)
const expect = baseExpect.configure({ timeout: 15000 })
const base = backend
const out = process.env.SHARING_EVIDENCE ?? mkdtempSync('/tmp/astering-sharing-')
mkdirSync(out, { recursive: true })
const browser = await chromium.launch({
	args: [],
})
const errors = []
const context = () => browser.newContext({ locale: 'zh-CN', timezoneId: 'Asia/Shanghai' })
const desktop = await context()
const phone = await browser.newContext({
	locale: 'zh-CN',
	timezoneId: 'Asia/Shanghai',
	hasTouch: true,
	isMobile: true,
})
let token
const call = async (path, body, method) => {
	const response = await fetch(backend + '/api/v2' + path, {
		method: method || (body ? 'POST' : 'GET'),
		redirect: 'error',
		headers: {
			'content-type': 'application/json',
			...(token ? { Authorization: 'Bearer ' + token } : {}),
		},
		body: body ? JSON.stringify(body) : undefined,
	})
	assert.ok(response.ok, path + ' ' + response.status)
	return response.status === 204 ? null : response.json()
}

const stamp = '行星观测-' + String(Date.now()).slice(-8)
const smoke = process.env.SHARING_SMOKE === '1'
const group = stamp + ' 协作组'
let team
const btn = (loc, name) => loc.getByRole('button', { name, exact: true })
async function signIn(page, path, name = 'mapper') {
	await page.goto(base + path)
	await page.locator('input[autocomplete=username],.sharing-ui,.mast .identity').first().waitFor()
	if (await page.locator('input[autocomplete=username]').count()) {
		await page.locator('input[autocomplete=username]').fill(name)
		await page.locator('#password').fill(LAB_LOGIN)
		await page.locator('button[type=submit]').click()
		await page.locator('input[autocomplete=username]').waitFor({ state: 'hidden' })
		if (new URL(page.url()).pathname !== path) await page.goto(base + path)
	}
}
async function check(w, h, p, child) {
	const ctx = w < 580 ? phone : desktop
	const page = await ctx.newPage()
	page.setDefaultTimeout(17500)
	await page.setViewportSize({ width: w, height: h })
	const root = page.locator('.sharing-ui')
	const dialog = page.locator('dialog[open]').last()
	const button = (name) => btn(root, name)
	const action = (name) => btn(dialog, name)
	const member = (who) => root.locator('.sharing-record').filter({ hasText: who })
	let other = 0,
		conditional = 0,
		race = false
	page.on('pageerror', (e) => errors.push(e.name))
	await page.route('**/*', async (r) => {
		const req = r.request(),
			url = new URL(req.url())
		if (url.origin !== base) {
			other++
			return r.abort()
		}
		const path = url.pathname
		if (path.startsWith('/api/v2/teams/') && !['HEAD', 'GET'].includes(req.method())) {
			assert.ok(team && path.startsWith('/api/v2/teams/' + team))
			assert.ok(await req.headerValue('If-Match'))
			conditional++
			if (race && path.endsWith('/admin')) {
				race = false
				await call('/teams/' + team + '/members', { username: 'editor' })
			}
		}
		if (path.startsWith('/api/v2/projects/') && !['HEAD', 'GET'].includes(req.method())) {
			assert.ok(path.startsWith('/api/v2/projects/' + child.id + '/'))
		}
		return r.continue()
	})
	async function capture(name, source = page) {
		await source.evaluate(() => document.fonts.ready)
		await source.waitForTimeout(190)
		const overflow = await source.evaluate(() =>
			[
				...document.querySelectorAll(
					'body,.mast,.sharing-ui,.sharing-sheet,.sharing-bar,.sharing-head,.sharing-actions,.sharing-record,.sharing-panel,.sharing-person,.summary,.end,dialog[open],dialog[open] .inner,dialog[open] footer',
				),
			]
				.filter((el) => el.clientHeight && el.scrollWidth > el.clientWidth + 1)
				.map((el) => [el.className, el.scrollWidth - el.clientWidth]),
		)
		// Never capture raw share URLs or password fields.
		assert.equal(
			await source.locator('dialog[open] input[type=password], dialog[open] input[readonly]').count(),
			0,
		)
		await source.screenshot({ path: out + '/access-' + w + '-' + name + '.png' })
		console.log(w, name, overflow)
		assert.deepEqual(overflow, [])
		assert.deepEqual(errors, [])
		assert.equal(other, 0)
	}
	async function pick(name) {
		await dialog.locator('input[type=search]').fill(name)
		await dialog
			.locator('.results button')
			.filter({ hasText: new RegExp(name, 'i') })
			.first()
			.click()
	}
	const start = w === 1366
	try {
		await signIn(page, '/teams')
		await button('新建团队').waitFor()
		if (start) {
			await button('新建团队').click()
			await root.getByLabel('团队名称', { exact: true }).fill(stamp)
			await root.locator('.tiptap').fill('长期记录多地观测结果。')
			await capture('new')
			await button('创建团队').click()
			await button('编辑资料').waitFor()
			team = Number(new URL(page.url()).pathname.split('/')[2])
			assert.ok(team > 0)
			assert.equal((await call('/teams/' + team)).name, stamp)
			await button('编辑资料').click()
			await root.getByLabel('团队名称', { exact: true }).fill(group)
			await root.locator('.tiptap').waitFor()
			await button('保存修改').click()
			await expect(root.locator('.intro')).toContainText(group)
			assert.equal((await call('/teams/' + team)).name, group)
			assert.equal(await button('退出').count(), 0)
			await button('添加成员').click()
			await pick('reader')
			await capture('invite')
			await action('确认添加').click()
			await member('reader').waitFor()
			assert.equal((await call('/teams/' + team)).members.length, 2)
			race = true
			await button('设为管理员').click()
			await action('设为管理员').click()
			await expect(dialog.getByRole('alert')).toContainText('更改')
			await capture('stale')
			await action('关闭并刷新').click()
			await member('editor').waitFor()
			assert.equal((await call('/teams/' + team)).members.find((m) => m.username === 'reader').admin, false)
			await btn(member('reader'), '设为管理员').click()
			await action('设为管理员').click()
			await expect(btn(member('reader'), '降为成员')).toBeEnabled()
			await btn(member('reader'), '降为成员').click()
			await action('降为成员').click()
			await expect(btn(member('reader'), '设为管理员')).toBeEnabled()
			await btn(member('editor'), '移除').click()
			await action('移除成员').click()
			await expect(member('editor')).toHaveCount(0)
			await call('/projects/' + p.id + '/teams', { team_id: team, permission: 0 })
			const ordinary = await browser.newContext({ locale: 'zh-CN' })
			const r = await ordinary.newPage()
			await signIn(r, '/teams/' + team + '/edit', 'reader')
			await expect(btn(r.locator('.sharing-ui'), '退出')).toBeVisible()
			for (const name of ['添加成员', '编辑资料', '删除团队', '设为管理员', '降为成员'])
				assert.equal(await btn(r.locator('.sharing-ui'), name).count(), 0)
			await capture('member', r)
			await ordinary.close()
			await button('全部团队').click()
		}
		await root.getByLabel('搜索团队', { exact: true }).fill(stamp)
		await button('打开团队 ' + group).waitFor()
		await capture('directory')
		await button('打开团队 ' + group).click()
		await member('reader').waitFor()
		await capture('roster')
		await button('添加成员').click()
		await pick('editor')
		await capture('chooser')
		await action('取消').click()
		await page.goto(base + '/projects/' + child.id)
		const top = page.locator('header.mast')
		const menu = top.getByRole('button', { name: '项目操作' })
		const share = page.getByRole('link', { name: '项目共享' })
		await share.or(menu).first().waitFor()
		if (w === 320) {
			await page.waitForTimeout(900)
			await ctx.setOffline(true)
			await top.locator('.offline').waitFor()
			const region = await top.boundingBox()
			assert.ok(region && Math.ceil(region.width) <= 320)
			await capture('offline')
			await ctx.setOffline(false)
		}
		if (await menu.isVisible()) await menu.click()
		await share.click()
		await root.locator('details summary').filter({ hasText: p.title }).click()
		await expect(root.locator('details').filter({ hasText: p.title })).toContainText(/reader/i)
		await capture('project')
		await button('共享给用户').click()
		await pick('reader')
		await dialog.getByRole('radio', { name: '编辑' }).check()
		await capture('role')
		await action('确认共享').click()
		const direct = root.locator('.access .sharing-record')
		await expect(direct).toContainText('上级授权')
		assert.equal((await call('/projects/' + child.id + '/users')).items[0].permission, 1)
		await capture('grant')
		await btn(direct, '调整权限').click()
		await dialog.getByRole('radio', { name: '管理' }).check()
		await action('确认修改').click()
		await expect(direct.locator('.role')).toContainText('管理')
		await btn(direct, '撤销').click()
		await expect(dialog).toContainText('上级项目')
		await action('撤销权限').click()
		await expect(direct).toHaveCount(0)
		await button('团队').click()
		await button('共享给团队').click()
		await pick(stamp)
		await action('确认共享').click()
		await expect(direct).toContainText(group)
		await btn(direct, '调整权限').click()
		await dialog.getByRole('radio', { name: '编辑' }).check()
		await action('确认修改').click()
		await expect(direct.locator('.role')).toContainText('编辑')
		await capture('teams')
		await btn(direct, '撤销').click()
		await action('撤销权限').click()
		await expect(direct).toHaveCount(0)
		await button('链接').click()
		await button('新建链接').click()
		await dialog.getByRole('radio', { name: '编辑' }).check()
		await dialog.getByRole('checkbox').check()
		await dialog.getByRole('radio', { name: '管理' }).check()
		await expect(action('创建链接')).toBeDisabled()
		await dialog.getByRole('radio', { name: '查看' }).check()
		await dialog.getByRole('textbox', { name: '链接备注（可选）' }).fill('会议审阅 ' + w)
		const password = dialog.locator('input[type=password]')
		await password.fill('字'.repeat(25))
		await expect(action('创建链接')).toBeDisabled()
		await password.fill(crypto.randomUUID())
		await action('创建链接').click()
		await action('复制链接').waitFor()
		await capture('created')
		await action('关闭').last().click()
		await expect(direct).toContainText('密码保护')
		await capture('links')
		await btn(direct, '获取链接').click()
		const views = (await call('/projects/' + child.id)).views
		const view = views.at(-1).id
		await dialog.locator('select').selectOption({ index: views.length })
		if (start) {
			await ctx.grantPermissions(['clipboard-write', 'clipboard-read'], { origin: base })
			await action('复制链接').click()
			await expect(dialog).toContainText('已复制')
			const correct = await page.evaluate(async (view) => {
				const url = new URL(await navigator.clipboard.readText())
				await navigator.clipboard.writeText('')
				return (
					url.origin === location.origin &&
					url.searchParams.get('view') === String(view) &&
					url.pathname === '/' &&
					/^#share-auth-token=[a-zA-Z0-9_-]+$/.test(url.hash)
				)
			}, view)
			assert.ok(correct)
		}
		await action('关闭').last().click()
		await btn(direct, '停用').click()
		await capture('revoke')
		await action('停用链接').click()
		await expect(direct).toHaveCount(0)
		assert.equal((await call('/projects/' + child.id + '/shares')).total, 0)
		assert.equal((await call('/projects/' + child.id + '/teams')).total, 0)
		assert.equal((await call('/projects/' + child.id + '/users')).total, 0)
		await page.goto(base + '/teams/' + team + '/edit')
		await button('删除团队').click()
		await expect(action('永久删除')).toBeDisabled()
		await expect(dialog).toContainText('星图')
		await dialog.getByRole('textbox').fill(group + 'x')
		await expect(action('永久删除')).toBeDisabled()
		await dialog.getByRole('textbox').fill(group)
		await capture('confirm')
		if (w === (smoke ? 320 : 2048)) {
			await action('永久删除').click()
			await button('新建团队').waitFor()
			assert.equal((await call('/projects/' + p.id + '/teams')).total, 0)
		} else await action('取消').click()
		if (start) assert.ok(conditional >= 6)
	} catch (e) {
		console.log('Errors', errors, new URL(page.url()).pathname)
		if (!(await page.locator('dialog[open] input[type=password],dialog[open] input[readonly]').count()))
			await page.screenshot({ path: out + '/access-' + w + '-error.png' })
		throw e
	} finally {
		await page.close()
	}
}
try {
	token = (await call('/login', { username: 'mapper', password: LAB_LOGIN })).token
	const parent = await call('/projects', { title: stamp + ' 主计划' })
	const child = await call('/projects', {
		title: '勘测高地 · 联合观测 ' + stamp,
		parent_project_id: parent.id,
	})
	await call('/projects/' + parent.id + '/users', { username: 'reader', permission: 0 })
	for (const [w, h] of smoke
		? [
				[1366, 720],
				[320, 640],
			]
		: [
				[1366, 720],
				[320, 640],
				[390, 844],
				[768, 915],
				[900, 845],
				[2048, 1070],
			])
		await check(w, h, parent, child)
	console.log('Team and project checks passed')
} finally {
	await browser.close()
}
