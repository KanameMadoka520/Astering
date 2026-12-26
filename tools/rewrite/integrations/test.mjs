/** Isolated bot, API key and event subscription checks. No outbound delivery. */
import { chromium, expect as baseExpect } from '@playwright/test'
import { mkdirSync, mkdtempSync } from 'node:fs'
import { randomBytes } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import assert from 'node:assert/strict'
const { LAB_ORIGIN: base } = process.env
assert.ok(process.env.DATABASE_URL?.endsWith('/candidate') && /^http:\/\/127\.0\.0\.1:\d+$/.test(base))
const expect = baseExpect.configure({ timeout: 15000 })
const out = process.env.INTEGRATIONS_EVIDENCE ?? mkdtempSync('/tmp/astering-integrations-')
mkdirSync(out, { recursive: true })
const account = async () => {
	const login = {
		username: 'profile' + randomBytes(5).toString('hex'),
		password: randomBytes(20).toString('hex'),
	}
	execFileSync('python3', ['-B', '../tools/rewrite/settings/fixture.py'], { input: JSON.stringify(login) })
	const request = async (path, body, method, credential) => {
		assert.ok(path.startsWith('/') && !path.includes('/bark/test'))
		const res = await fetch(base + '/api/v2' + path, {
			method: method ?? (body ? 'POST' : 'GET'),
			redirect: 'error',
			headers: {
				'Content-Type': 'application/json',
				...(credential ? { Authorization: 'Bearer ' + credential } : {}),
			},
			body: body ? JSON.stringify(body) : undefined,
		})
		assert.ok(res.ok, 'HTTP ' + res.status + ' for ' + path)
		return res.status === 204 ? undefined : res.json()
	}
	const token = (await request('/login', login)).token
	assert.ok(token)
	const api = (path, body, method) => request(path, body, method, token)
	return { login, api, user: await api('/user') }
}
const actor = await account(),
	creator = await account()
const project = await creator.api('/projects', { title: '试验站 · 数据中转' })
const root = '/projects/' + project.id
await creator.api(root + '/users', { username: actor.login.username, permission: 1 })
const viewOnly = await creator.api('/projects', { title: '只读档案' })
await creator.api('/projects/' + viewOnly.id + '/users', { username: actor.login.username, permission: 0 })
const alien = await creator.api('/user/bots', { username: 'bot-other' + randomBytes(6).toString('hex') })
const hooksEnabled = (await actor.api('/info')).webhooks_enabled === true
const mockHooks = !hooksEnabled && process.env.INTEGRATION_TEST_HOOKS === 'mock-disabled'
const bots = '/user/settings/bots',
	personal = '/user/settings/webhooks',
	shared = root + '/settings/webhooks'
const browser = await chromium.launch()
const btn = (loc, name) => loc.getByRole('button', { name, exact: true })
const failures = [],
	external = []
const records = new Map()
let memory
async function trial(width, height) {
	const full = width === 1366,
		small = width === 320
	const context = await browser.newContext({
		locale: 'zh-CN',
		viewport: { width, height },
		storageState: memory,
		isMobile: width < 600,
		hasTouch: width < 600,
	})
	const p = await context.newPage()
	const popup = p.locator('dialog[open]').last()
	p.setDefaultTimeout(15000)
	let issuing = false
	p.on('pageerror', (e) => failures.push(e.name))
	await p.route('**/*', async (r) => {
		const url = new URL(r.request().url()),
			path = url.pathname
		if (url.origin !== base) {
			external.push(url.protocol)
			return r.abort()
		}
		if (mockHooks && path === '/api/v2/info') {
			const res = await r.fetch()
			return r.fulfill({ response: res, json: { ...(await res.json()), webhooks_enabled: true } })
		}
		if (mockHooks && path.includes('webhooks')) {
			if (path.endsWith('/events')) return r.fulfill({ json: ['project.created', 'project.updated'] })
			const name = path.replace(/\/\d+$/, '')
			const method = r.request().method()
			if (method === 'GET')
				return r.fulfill({
					json: {
						items: records.has(name) ? [records.get(name)] : [],
						page: 1,
						total: records.has(name) ? 1 : 0,
						total_pages: 1,
					},
				})
			if (method === 'DELETE') {
				records.delete(name)
				return r.fulfill({ status: 204 })
			}
			const body = r.request().postDataJSON()
			if (method === 'PUT') assert.deepEqual(Object.keys(body).sort(), ['events', 'target_url'])
			const row = {
				id: 1,
				target_url: body.target_url,
				events: body.events,
				project_id: path.includes('/projects/') ? project.id : 0,
			}
			records.set(name, row)
			return r.fulfill({ status: method === 'POST' ? 201 : 200, json: row })
		}
		return r.continue()
	})
	async function capture(label) {
		await p.evaluate(() => document.fonts.ready)
		await p.waitForTimeout(140)
		assert.ok(!issuing && !(await p.locator('code.secret').count()))
		await p.screenshot({ path: out + '/access-' + width + '-' + label + '.png' })
		const wide = await p.evaluate(() =>
			[
				'html',
				'.keys',
				'.keys .wrap',
				'.integration',
				'.integral',
				'.integral section',
				'dialog[open]',
				'dialog .inner',
			].filter((s) => {
				const el = document.querySelector(s)
				return el && el.scrollWidth > el.clientWidth + 1
			}),
		)
		assert.deepEqual(wide, [])
		assert.deepEqual(external, [])
		assert.deepEqual(failures, [])
		console.log(width, label)
	}
	const edit = btn(p, '编辑')
	const save = async () => {
		await btn(popup, '核对信息').click()
		await btn(popup, '确认保存').click()
		await popup.waitFor({ state: 'hidden' })
	}
	async function hooks(scope) {
		if (scope === 'user') await p.goto(base + personal)
		else {
			await p.goto(base + root)
			await btn(p, '项目操作').click()
			await popup.getByRole('link', { name: '项目 Webhook' }).click()
		}
		await btn(p, '新建 Webhook').click()
		const endpoint = popup.getByLabel('目标地址'),
			review = btn(popup, '核对订阅')
		await endpoint.fill('https://sample.invalid/asset#fragment')
		await expect(review).toBeDisabled()
		await endpoint.fill('https://example.invalid/synthetic/webhook?dest=events')
		const options = popup.getByRole('checkbox')
		await options.first().check()
		const many = (await options.count()) > 1
		await capture(scope + '-new')
		await popup.getByLabel('签名密钥', { exact: false }).fill('not-a-real-secret')
		await review.click()
		await btn(popup, '确认保存').click()
		await popup.waitFor({ state: 'hidden' })
		await expect(btn(p, '修改事件')).toBeVisible()
		await expect(p.locator('.integral')).not.toContainText('dest=events')
		await expect(p.locator('.integral')).not.toContainText('not-a-real-secret')
		await capture(scope + '-active')
		await btn(p, '修改事件').click()
		if (many) await options.nth(1).check()
		await review.click()
		await btn(popup, '确认保存').click()
		await popup.waitFor({ state: 'hidden' })
		await expect(p.locator('article .chip')).toHaveCount(many ? 2 : 1)
		await btn(p, '删除').click()
		await btn(popup, '确认删除').click()
		await popup.waitFor({ state: 'hidden' })
		await expect(p.locator('.integral')).toContainText('此页没有订阅')
	}
	try {
		await p.goto(base + bots)
		if (!memory) {
			await p.locator('input[autocomplete=username]:visible').fill(actor.login.username)
			await p.locator('#password').fill(actor.login.password)
			await p.locator('button[type=submit]').click()
			await p.locator('input[autocomplete=username]').waitFor({ state: 'hidden' })
			if (!p.url().includes(bots)) await p.goto(base + bots)
		}
		const input = 'relay-' + width
		await btn(p, '新建机器人').click()
		await popup.getByLabel('机器人用户名').fill(input)
		await popup.getByLabel('显示名').fill('海岸勘测 · 中继站 ' + width)
		await capture('new')
		await save()
		await expect(edit).toBeEnabled()
		const rows = (await actor.api('/user/bots')).items
		assert.equal(rows.length, 1)
		const bot = rows[0]
		assert.equal(bot.username, 'bot-' + input)
		await capture('bot')
		if (full || small) {
			await btn(p, '管理令牌').click()
			await btn(p, '新建 API 令牌').click()
			await p.getByLabel('令牌名称').fill('station')
			await p.getByLabel('筛选权限').fill('projects:read_one')
			await p.getByLabel('projects:read_one', { exact: true }).check()
			await btn(p, '核对授权').click()
			await expect(popup).toContainText('@' + bot.username)
			await capture('grant')
			issuing = true
			await btn(popup, '确认创建').click()
			await expect(btn(popup, '显示密钥')).toBeVisible()
			await btn(popup, '关闭').click()
			await popup.waitFor({ state: 'hidden' })
			issuing = false
			const listing = await actor.api('/tokens?owner_id=' + bot.id)
			assert.equal(listing.items.length, 1)
			const record = listing.items[0]
			assert.equal(record.owner_id, bot.id)
			assert.equal((await actor.api('/tokens')).total, 0)
			await btn(p, '机器人账户').click()
			await edit.click()
			await popup.getByLabel('启用机器人').uncheck()
			await save()
			await expect(p.locator('article')).toContainText('已停用')
			await btn(p, '管理令牌').click()
			await expect(btn(p, '新建 API 令牌')).toBeDisabled()
			await capture('disabled')
			await btn(p, '撤销 #' + record.id).click()
			await btn(popup, '确认撤销').click()
			await expect(p.locator('.keys')).toContainText('此页没有令牌')
			await p.goto(base + bots + '?bot=' + alien.id)
			await expect(p.getByRole('alert')).toContainText('没有找到你拥有的机器人')
			await expect(p.locator('.keys')).toHaveCount(0)
			await btn(p, '返回机器人列表').click()
			await edit.click()
			await actor.api('/user/bots/' + bot.id, { name: 'remote update', status: 2 }, 'PUT')
			await btn(popup, '核对信息').click()
			await btn(popup, '确认保存').click()
			await expect(popup.getByRole('alert')).toContainText('记录已变化')
			await capture('stale')
			await popup.locator('footer').getByRole('button', { name: '关闭' }).click()
			await expect(p.locator('article')).toContainText('remote update')
		}
		await btn(p, '删除').click()
		await expect(btn(popup, '确认删除')).toBeDisabled()
		await popup.getByLabel(/输入用户名/).fill(bot.username)
		await btn(popup, '确认删除').click()
		await expect(p.locator('.integral')).toContainText('尚未创建机器人')
		if (full || small) {
			if (hooksEnabled || mockHooks) {
				await hooks('user')
				await hooks('project')
			} else {
				await p.goto(base + personal)
				await expect(p.locator('.integral')).toContainText('未开放 Webhook')
			}
			await p.goto(base + '/projects/' + viewOnly.id + '/settings/webhooks')
			await expect(p.locator('.integral')).toContainText('只有具备项目编辑权限')
			await capture('readonly')
		}
		memory = await context.storageState()
	} catch (e) {
		if (
			!issuing &&
			!(await p.locator('code.secret').count()) &&
			!(await p.locator('input[type=password]').count())
		)
			await p.screenshot({ path: out + '/access-' + width + '-error.png' })
		console.log('failure', width, failures, external)
		throw e
	} finally {
		await context.close()
	}
}
try {
	for (const [w, h] of [
		[1366, 720],
		[320, 640],
		[390, 844],
		[768, 915],
		[900, 845],
		[2048, 1070],
	])
		await trial(w, h)
	console.log(
		'Bot tests passed; webhooks',
		hooksEnabled ? 'real' : mockHooks ? 'browser-contract' : 'disabled',
	)
} finally {
	await browser.close()
}
