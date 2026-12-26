/** Two synthetic accounts, real sharing, subscriptions, notification queue
 * and read receipts. Never call an external Bark destination. */
import { chromium, expect as baseExpect } from '@playwright/test'
import { mkdirSync, mkdtempSync } from 'node:fs'
import { randomBytes } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import assert from 'node:assert/strict'
const { LAB_ORIGIN: base } = process.env
assert.ok(process.env.DATABASE_URL?.endsWith('/candidate') && /^http:\/\/127\.0\.0\.1:\d+$/.test(base))
const expect = baseExpect.configure({ timeout: 15000 })
const out = process.env.NOTIFICATIONS_EVIDENCE ?? mkdtempSync('/tmp/astering-inbox-')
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
const a = await account(),
	b = await account()
const parent = await a.api('/projects', { title: '天线巡检' })
const root = '/projects/' + parent.id
await a.api(root + '/users', { username: b.login.username, permission: 0 })
const child = await a.api('/projects', { title: '海岸测绘', parent_project_id: parent.id })
const add = (title) => a.api('/projects/' + child.id + '/tasks', { title })
const browser = await chromium.launch()
const btn = (loc, name) => loc.getByRole('button', { name, exact: true })
const localKey = 'browser-only-placeholder'
let memory
const attempts = [],
	errors = []
let last
async function run(width, height) {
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
	p.setDefaultTimeout(15000)
	p.on('pageerror', (e) => errors.push(e.name))
	p.on('requestfailed', (r) => {
		if (r.resourceType() === 'script' || r.resourceType() === 'stylesheet')
			console.log('asset-failed', width, r.resourceType(), r.failure()?.errorText)
	})
	p.on('response', (r) => {
		if (!r.ok() && (r.request().resourceType() === 'script' || r.request().resourceType() === 'stylesheet'))
			console.log('asset-http', width, r.request().resourceType(), r.status())
	})
	const bell = p.locator('.mast .bell'),
		tray = p.locator('dialog[open].tray')
	const list = p.locator('.inbox'),
		popup = p.locator('dialog[open]').last()
	let sent = 0
	let push = {
		revision: 0,
		has_key: false,
		server_url: 'https://synthetic.invalid',
		enabled: false,
		scope: 'reminders',
		level: 'active',
		preview: false,
		language: 'zh-CN',
	}
	await p.route('**/*', async (r) => {
		const req = r.request(),
			url = new URL(req.url())
		if (url.origin !== base) {
			attempts.push(url.protocol)
			return r.abort()
		}
		// Outbound tests and queued delivery are disabled. The user must
		// expressly send a test. No key is ever logged or saved to disk.
		if (url.pathname === '/api/v2/user/push/bark/test') {
			sent++
			return r.fulfill({
				status: 201,
				json: {
					settings: push,
					deliveries: [
						{ notification_id: 0, status: 'accepted', attempts: 1, updated: new Date().toISOString() },
					],
				},
			})
		}
		if (url.pathname === '/api/v2/user/push/bark') {
			if (req.method() === 'POST') {
				const { device_key, ...values } = req.postDataJSON()
				if (
					!values.server_url.startsWith('https://synthetic.invalid') ||
					(device_key && device_key !== localKey)
				)
					return r.abort()
				if (values.revision !== push.revision) return r.fulfill({ status: 409, json: { detail: 'stale' } })
				push = { ...values, has_key: !!device_key || push.has_key, revision: values.revision + 1 }
				return r.fulfill({ status: 201, json: { settings: push } })
			}
			return r.fulfill({ json: { settings: push } })
		}
		return r.continue()
	})
	async function capture(label) {
		await p.evaluate(() => document.fonts.ready)
		await p.waitForTimeout(140)
		await p.screenshot({ path: out + '/alerts-' + width + '-' + label + '.png' })
		const wide = await p.evaluate(() =>
			[
				'html',
				'.mast',
				'.inbox',
				'.inbox .stream',
				'dialog[open]',
				'.dispatch',
				'.dispatch section',
				'.inside article',
			].filter((s) => {
				const el = document.querySelector(s)
				return el && el.scrollWidth > el.clientWidth + 1
			}),
		)
		assert.deepEqual(wide, [])
		assert.deepEqual(attempts, [])
		assert.deepEqual(errors, [])
		console.log(width, label)
	}
	const notifications = async () => await b.api('/notifications')
	try {
		await p.goto(base + root)
		if (!memory) {
			await p.locator('input[autocomplete=username]:visible').fill(b.login.username)
			await p.locator('#password').fill(b.login.password)
			await p.locator('button[type=submit]').click()
			await p.locator('input[autocomplete=username]').waitFor({ state: 'hidden' })
			if (!new URL(p.url()).pathname.startsWith(root)) await p.goto(base + root)
		}
		await expect(bell).toBeVisible()
		await expect(p.locator('.ba-board')).toBeVisible()
		if (small) {
			await p.waitForLoadState('networkidle')
			await context.setOffline(true)
			await expect(p.locator('.mast .offline')).toBeVisible()
			await capture('offline')
			await context.setOffline(false)
		}
		if (full) {
			await btn(p, '项目操作').click()
			await btn(popup, '订阅此项目').click()
			await expect(btn(popup, '取消订阅此项目')).toBeEnabled()
			await capture('subscription')
			await btn(popup, '关闭').click()
			const subscription = (await b.api('/projects/' + child.id)).subscription
			assert.equal(subscription.entity_id, parent.id)
			for (let i = 0; i < 21; i++) await add('外业记录 · 海岸取样区 ' + (i + 1))
			last = await add('联调 ' + 'ABC中'.repeat(20))
			assert.ok((await notifications()).total >= 22)
		}
		await bell.click()
		await expect(tray).toBeVisible()
		await btn(tray, '刷新通知').click()
		await expect(tray.locator('article').first()).toBeVisible()
		await capture('tray')
		await btn(tray, '打开通知中心').click()
		await expect(p.locator('h1', { hasText: '通知中心' })).toBeVisible()
		await capture('inbox')
		if (full || small) {
			await btn(list, '下一页').click()
			await expect(list.locator('footer')).toContainText('2 / 2')
			await capture('next')
			await btn(list, '上一页').click()
			await expect(list.locator('footer')).toContainText('1 / 2')
			await list.locator('article .detail').first().click()
			await expect(p.locator('dialog[open] .navigation')).toBeVisible()
			await expect
				.poll(
					async () =>
						!!(await notifications()).items
							.find((r) => r.notification.task.id === last.id)
							?.read_at?.match(/^(?!0001)/),
				)
				.toBe(true)
			if (full) {
				await btn(popup, '取消订阅此任务').click()
				await expect(btn(popup, '订阅此任务')).toBeEnabled()
				assert.ok(!(await b.api('/tasks/' + last.id)).subscription)
				await capture('task')
				await btn(popup, '订阅此任务').click()
				await expect(btn(popup, '取消订阅此任务')).toBeEnabled()
				assert.equal((await b.api('/tasks/' + last.id)).subscription.entity, 'task')
			}
			await p.keyboard.press('Escape')
			await p.goto(base + '/notifications')
			const first = list.locator('article').first()
			await expect(first).not.toHaveClass(/unread/)
			await first.locator('.mark').click()
			await expect(first).toHaveClass(/unread/)
			await first.locator('.mark').click()
			await expect(first).not.toHaveClass(/unread/)
			await btn(list, '本页未读').click()
			await capture('unread')
			await btn(list, '本页未读').click()
			await btn(list, '清空通知').click()
			await capture('confirm')
			await btn(popup, '取消').click()
			assert.ok((await notifications()).total >= 22)
		}
		if (full || small) {
			await list.getByRole('link', { name: '推送设置' }).click()
			const key = p.getByLabel('设备密钥', { exact: true })
			await key.fill(localKey)
			await p.getByLabel('启用手机推送').check()
			await expect(btn(p, '发送测试')).toBeDisabled()
			await btn(p, '保存设置').click()
			await expect(key).toHaveValue('')
			await expect(btn(p, '发送测试')).toBeEnabled()
			await btn(p, '发送测试').click()
			await expect(p.locator('.entry').first()).toContainText('已受理')
			assert.equal(sent, 1)
			assert.equal(
				JSON.stringify(
					await p.evaluate(() => [localStorage, sessionStorage, document.body.innerText]),
				).includes(localKey),
				false,
			)
			await capture('push')
			await p.getByLabel('显示内容预览').check()
			push = { ...push, revision: push.revision + 1 }
			await btn(p, '保存设置').click()
			await expect(p.locator('form')).toContainText('其他设备更改了设置')
			await capture('stale')
			p.once('dialog', (d) => d.accept())
			await btn(p, '重新读取').click()
			await expect(p.getByLabel('显示内容预览')).not.toBeChecked()
			await btn(p, '返回通知中心').click()
			await list.getByRole('link', { name: 'Atom 订阅' }).click()
			await expect(p.getByLabel('订阅地址')).toHaveValue(base + '/api/v2/notifications.atom')
			await capture('feed')
		}
		if (width === 2048) {
			await btn(list, '全部已读').click()
			await expect(list.locator('article.unread')).toHaveCount(0)
			await btn(list, '清空通知').click()
			await btn(popup, '确认清空全部通知').click()
			await expect(list).toContainText('暂时没有通知')
			assert.equal((await notifications()).total, 0)
			await capture('empty')
			await add('可见性复核')
			await btn(list, '刷新通知').click()
			await expect(list).toContainText('可见性复核')
			await a.api(root + '/users/' + encodeURIComponent(b.login.username), undefined, 'DELETE')
			await btn(list, '刷新通知').click()
			await expect(list).toContainText('暂时没有通知')
			await capture('revoked')
		}
		memory = await context.storageState()
	} catch (e) {
		await p.screenshot({ path: out + '/alerts-' + width + '-error.png' })
		console.log('failure', width, errors, attempts)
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
		await run(w, h)
	console.log('Inbox checks passed. Bark simulated at the browser boundary.')
} finally {
	await browser.close()
}
