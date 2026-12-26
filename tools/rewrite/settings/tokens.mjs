/** Loopback candidate only. Do not retain tokens or take screenshots of secrets. */
import { chromium, expect as baseExpect } from '@playwright/test'
import { mkdirSync, mkdtempSync } from 'node:fs'
import { randomBytes } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import assert from 'node:assert/strict'
const { LAB_ORIGIN: base } = process.env
assert.ok(process.env.DATABASE_URL?.endsWith('/candidate') && /^http:\/\/127\.0\.0\.1:\d+$/.test(base))
const expect = baseExpect.configure({ timeout: 15000 })
const out = process.env.API_KEYS_EVIDENCE ?? mkdtempSync('/tmp/astering-keys-')
mkdirSync(out, { recursive: true })
const login = {
	username: 'profile' + randomBytes(5).toString('hex'),
	password: randomBytes(20).toString('hex'),
}
execFileSync('python3', ['-B', '../tools/rewrite/settings/fixture.py'], { input: JSON.stringify(login) })
const client = await fetch(base + '/api/v2/login', {
	method: 'POST',
	headers: { 'Content-Type': 'application/json' },
	body: JSON.stringify(login),
})
const { token } = await client.json()
assert.ok(token)
const get = async (path) => {
	const r = await fetch(base + '/api/v2' + path, {
		headers: { Authorization: 'Bearer ' + token },
		redirect: 'error',
	})
	if (!r.ok) return null
	return r.json()
}
const status = await get('/info')
const dav = !!status?.caldav_enabled
const browser = await chromium.launch()
const btn = (loc, name) => loc.getByRole('button', { name, exact: true })
const errors = [],
	attempts = []
let storageState
async function trial(width, height) {
	const full = width === 1366,
		small = width === 320
	const context = await browser.newContext({
		locale: 'zh-CN',
		viewport: { width, height },
		storageState,
		isMobile: width < 600,
		hasTouch: width < 600,
	})
	const p = await context.newPage()
	const popup = p.locator('dialog[open]').last()
	p.setDefaultTimeout(15000)
	let creations = 0,
		issuing = false
	p.on('pageerror', (e) => errors.push(e.name))
	await p.route('**/*', async (r) => {
		const url = new URL(r.request().url())
		if (url.origin !== base) {
			attempts.push(url.protocol)
			return r.abort()
		}
		if (url.pathname === '/api/v2/tokens' && r.request().method() === 'POST') creations++
		return r.continue()
	})
	async function capture(label) {
		await p.evaluate(() => document.fonts.ready)
		await p.waitForTimeout(120)
		assert.equal(await p.locator('.secret').count(), 0)
		await p.screenshot({ path: out + '/keys-' + width + '-' + label + '.png' })
		const wide = await p.evaluate(() =>
			['html', '.keys', '.keys .wrap', '.keys section', 'dialog[open]', '.scopes'].filter((s) => {
				const el = document.querySelector(s)
				return el && el.scrollWidth > el.clientWidth + 1
			}),
		)
		assert.deepEqual(wide, [])
		assert.deepEqual(attempts, [])
		assert.deepEqual(errors, [])
		console.log(width, label)
	}
	async function oneTime() {
		issuing = true
		await btn(popup, '确认创建').click()
		await btn(popup, '显示密钥').click()
		const field = p.locator('code.secret')
		await field.waitFor()
		const secret = await field.innerText()
		assert.ok(secret && secret.length > 12)
		await btn(popup, '隐藏').click()
		await btn(popup, '关闭').click()
		await popup.waitFor({ state: 'hidden' })
		assert.equal(
			JSON.stringify(
				await p.evaluate(() => [localStorage, sessionStorage, history.state, document.body.innerText]),
			).includes(secret),
			false,
		)
		issuing = false
		return secret
	}
	try {
		await p.goto(base + '/user/settings/feeds')
		if (!storageState) {
			await p.locator('input[autocomplete=username]:visible').fill(login.username)
			await p.locator('#password').fill(login.password)
			await p.locator('button[type=submit]').click()
			await p.locator('input[autocomplete=username]').waitFor({ state: 'hidden' })
			if (!p.url().includes('/user/settings/feeds')) await p.goto(base + '/user/settings/feeds')
		}
		await btn(p, '准备订阅令牌').click()
		await expect(p.getByLabel('feeds:access')).toBeChecked()
		assert.equal(await p.locator('input[type=checkbox][aria-label]:checked').count(), 1)
		assert.equal(creations, 0)
		await capture('scopes')
		await btn(p, '核对授权').click()
		await expect(popup).toContainText('feeds:access')
		await capture('review')
		const key = await oneTime()
		assert.equal(creations, 1)
		const feed = () =>
			fetch(base + '/api/v2/notifications.atom', {
				headers: { authorization: 'Basic ' + Buffer.from(login.username + ':' + key).toString('base64') },
				redirect: 'error',
			})
		assert.equal((await feed()).status, 200)
		const listed = (await get('/tokens')).items
		assert.ok(!listed.some((row) => row.token))
		const record = listed.find((row) => row.title === '通知订阅')
		assert.ok(record?.id)
		assert.deepEqual(record.permissions, { feeds: ['access'] })
		const revoke = btn(p, '撤销 #' + record.id)
		await expect(revoke).toBeEnabled()
		await p.reload()
		await expect(revoke).toBeEnabled()
		assert.equal((await p.locator('body').innerText()).includes(key), false)
		await p.locator('.keys article summary').first().click()
		await capture('list')
		await revoke.click()
		await capture('revoke')
		await btn(popup, '确认撤销').click()
		await expect(revoke).toHaveCount(0)
		assert.ok([401, 403].includes((await feed()).status))
		if (full || small) {
			await btn(p, '新建 API 令牌').click()
			await p.getByLabel('令牌名称').fill('冰原巡检 · 弱网')
			await p.getByLabel('有效期').selectOption('custom')
			await p.locator('input[type=datetime-local]').fill('2020-03-01T04:30')
			await btn(p, '只读').click()
			await btn(p, '核对授权').click()
			await expect(p.locator('form')).toContainText('晚于现在')
			await p.getByLabel('筛选权限').fill('tasks:read')
			await capture('search')
			await btn(p, '取消').click()
			assert.equal(creations, 1)
			await p.goto(base + '/user/settings/caldav')
			if (dav) {
				await expect(p.getByLabel('CalDAV URL')).toHaveValue(base + '/dav/principals/' + login.username + '/')
				await btn(p, '创建 CalDAV 令牌').click()
				await oneTime()
				const rows = (await get('/user/settings/token/caldav')).items
				assert.ok(rows.length === 1 && !rows[0].token)
				await btn(p, '撤销 #' + rows[0].id).click()
				await btn(popup, '确认撤销').click()
				await expect(p.locator('.keys')).toContainText('此页没有令牌')
			} else await expect(p.locator('.keys')).toContainText('未开放 CalDAV')
			await capture(dav ? 'dav' : 'disabled')
		}
		storageState = await context.storageState()
	} catch (e) {
		if (!issuing && !(await p.locator('code.secret').count()))
			await p.screenshot({ path: out + '/keys-' + width + '-error.png' })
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
		await trial(w, h)
	console.log('Temporary API credential and revocation tests passed. CalDAV enabled', dav)
} finally {
	await browser.close()
}
