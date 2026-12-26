/** Loopback candidate only. Do not retain tokens or take screenshots of secrets. */
import { chromium, expect as baseExpect } from '@playwright/test'
import { mkdirSync, mkdtempSync } from 'node:fs'
import { randomBytes } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import assert from 'node:assert/strict'
const { LAB_ORIGIN: base } = process.env
assert.ok(process.env.DATABASE_URL?.endsWith('/candidate') && /^http:\/\/127\.0\.0\.1:\d+$/.test(base))
const expect = baseExpect.configure({ timeout: 15000 })
const out = process.env.MCP_EVIDENCE ?? mkdtempSync('/tmp/astering-mcp-')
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
const remote = await get('/mcp/info')
assert.ok(remote?.routes?.mcp?.access)
assert.equal(remote.endpoint, base + '/api/v2/mcp')
async function handshake(key) {
	const r = await fetch(base + '/api/v2/mcp', {
		method: 'POST',
		redirect: 'error',
		headers: {
			Authorization: 'Bearer ' + key,
			Accept: 'application/json, text/event-stream',
			'Content-Type': 'application/json',
		},
		body: JSON.stringify({
			jsonrpc: '2.0',
			id: 1,
			method: 'initialize',
			params: {
				protocolVersion: '2025-06-18',
				capabilities: {},
				clientInfo: { name: 'astering-local-mcp-test', version: '1' },
			},
		}),
	})
	await r.body?.cancel()
	return r.status
}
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
		await p.screenshot({ path: out + '/mcp-' + width + '-' + label + '.png' })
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
		await p.goto(base + '/user/settings/mcp')
		if (!storageState) {
			await p.locator('input[autocomplete=username]:visible').fill(login.username)
			await p.locator('#password').fill(login.password)
			await p.locator('button[type=submit]').click()
			await p.locator('input[autocomplete=username]').waitFor({ state: 'hidden' })
			if (!p.url().includes('/user/settings/mcp')) await p.goto(base + '/user/settings/mcp')
		}

		await expect(p.getByLabel('MCP 接入地址')).toHaveValue(remote.endpoint)
		await expect(p.locator('.guide')).toContainText('ASTERING_MCP_TOKEN')
		await capture('address')
		await btn(p, '新建 MCP 令牌').click()
		const name = '接入工具 ' + width
		await p.getByLabel('令牌名称').fill(name)
		const transport = p.getByLabel('mcp:access', { exact: true })
		await expect(transport).toBeChecked()
		await expect(transport).toBeDisabled()
		await btn(p, '仅连接').click()
		await expect(p.locator('input[aria-label][type=checkbox]:checked')).toHaveCount(1)
		await btn(p, '全部可用权限').click()
		const count = Object.values(remote.routes).reduce((sum, g) => sum + Object.keys(g).length, 0)
		await expect(p.locator('input[aria-label][type=checkbox]:checked')).toHaveCount(count)
		await btn(p, '只读').click()
		await expect(transport).toBeChecked()
		await capture('scopes')
		const checked = await p
			.locator('input[type=checkbox][aria-label]:checked')
			.evaluateAll((nodes) => nodes.map((el) => el.getAttribute('aria-label')))
		assert.ok(
			checked.length > 1 &&
				checked.every((k) => k === 'mcp:access' || ['read_one', 'read_all'].includes(k.split(':')[1])),
		)
		assert.equal(creations, 0)
		await btn(p, '核对授权').click()
		await expect(popup).toContainText('mcp:access')
		await capture('review')
		const key = await oneTime()
		assert.equal(creations, 1)
		const items = (await get('/tokens')).items
		const row = items.find((r) => r.title === name)
		assert.ok(row && !row.token && row.permissions.mcp?.includes('access'))
		assert.equal(await handshake(key), 200)
		await expect(btn(p, '撤销 #' + row.id)).toBeEnabled()
		await p.reload()
		await expect(btn(p, '撤销 #' + row.id)).toBeEnabled()
		assert.equal((await p.locator('body').innerText()).includes(key), false)
		await capture('listed')
		if (full || small) {
			await p.route(
				'**/api/v2/mcp/info',
				(r) => r.fulfill({ json: { ...remote, endpoint: 'https://synthetic.invalid/api/v2/mcp' } }),
				{ times: 1 },
			)
			await p.reload()
			await expect(btn(p, '新建 MCP 令牌')).toBeDisabled()
			await expect(p.locator('.keys')).toContainText('缺少同站安全地址')
			await capture('unavailable')
		}
		await btn(p, '撤销 #' + row.id).click()
		await btn(popup, '确认撤销').click()
		await expect(p.locator('.keys')).toContainText('此页没有令牌')
		assert.ok([401, 403].includes(await handshake(key)))
		await capture('revoked')
		storageState = await context.storageState()
	} catch (e) {
		if (!issuing && !(await p.locator('code.secret').count()))
			await p.screenshot({ path: out + '/mcp-' + width + '-error.png' })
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
	console.log('Temporary MCP credential and revocation tests passed.')
} finally {
	await browser.close()
}
