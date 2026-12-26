import { createInterface } from 'node:readline'
import { randomBytes } from 'node:crypto'
import { createServer } from 'node:http'
import assert from 'node:assert/strict'
import { expect } from '@playwright/test'
import { browser, out, url, ENGINE } from './lab.mjs'

const input = createInterface({ input: process.stdin })
const links = input[Symbol.asyncIterator]()
const errors = []
const page = await browser.newPage({ locale: 'zh-CN', viewport: { width: 1366, height: 840 } })
page.setDefaultTimeout(12000)
page.on('pageerror', () => errors.push('browser error'))
const first = randomBytes(22).toString('hex')
const second = randomBytes(22).toString('hex')
const user = 'orbital-courier'
const email = 'guest@example.test'
const state = randomBytes(32).toString('hex')
let granted = false
const app = createServer((req, res) => {
	const uri = new URL(req.url, 'http://127.0.0.1')
	if (
		uri.pathname === '/native' &&
		uri.searchParams.get('state') === state &&
		/^[0-9a-f]{64}$/.test(uri.searchParams.get('code'))
	) {
		granted = true
	}
	res.end('received')
})
await new Promise((r) => app.listen(0, '127.0.0.1', r))
const dest = 'http://127.0.0.1:' + app.address().port
await page.route('**/*', (r) => {
	const target = new URL(r.request().url())
	if (target.origin !== url && target.origin !== dest) {
		errors.push('unexpected origin')
		return r.abort()
	}
	if (
		r.request().headers().referer?.includes('userPasswordReset') ||
		target.search.includes('userEmailConfirm')
	)
		errors.push('link leaked')
	return r.continue()
})
async function submit(path, status) {
	const observed = page.waitForResponse(
		(r) => new URL(r.url()).pathname === '/api/v2' + path && r.request().method() === 'POST',
	)
	await page.locator('button[type=submit]').click()
	const res = await observed
	assert.equal(res.status(), status, path + ' ' + res.status())
}
async function shot(name) {
	await page.evaluate(() => document.fonts.ready)
	assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false, name)
	await page.screenshot({ path: out + '/access-' + name + '.png' })
}
async function fill(secret) {
	const pair = page.locator('input[autocomplete=new-password]')
	await pair.first().fill(secret)
	await pair.last().fill(secret)
}
async function openLink() {
	const link = (await links.next()).value
	assert.ok(link.startsWith(url + '/#'))
	await page.goto(link)
	await expect.poll(() => page.url() === url + '/').toBe(true)
	assert.ok(await page.evaluate(() => !JSON.stringify(history.state).includes('userPasswordReset')))
	return link
}
try {
	await page.goto(url + '/login')
	await page.getByRole('button', { name: '创建账号' }).waitFor()
	await shot('login-1366')
	await page.getByRole('button', { name: '创建账号' }).click()
	await page.setViewportSize({ width: 320, height: 680 })
	await page.locator('input[autocomplete=username]').waitFor()
	await shot('register-320')
	const button = await page.locator('button[type=submit]').boundingBox()
	assert.ok(button && button.y + button.height <= 680, 'button visible before scrolling')
	await page.locator('input[autocomplete=username]').fill(user)
	await page.locator('input[type=email]').fill(email)
	await fill(first)
	await submit('/register', 201)
	await expect(page.getByRole('status')).toContainText('账号已创建')
	console.log(ENGINE, 'signup ok')
	await openLink()
	await submit('/user/confirm', 200)
	await expect(page.getByRole('status')).toContainText('邮箱已确认')
	await page.getByRole('button', { name: '返回登录' }).click()
	await page.getByRole('button', { name: '忘记密码' }).click()
	await page.locator('input[type=email]').fill(email)
	await submit('/user/password/token', 200)
	await expect(page.getByRole('status')).toContainText('重置链接')
	const used = await openLink()
	await page.locator('input[autocomplete=new-password]').first().waitFor()
	await shot('reset-320')
	await fill(second)
	await submit('/user/password/reset', 200)
	await expect(page.getByRole('status')).toContainText('已设置新密码')
	await page.goto(used)
	await fill(first)
	await submit('/user/password/reset', 412)
	await expect(page.getByRole('alert')).toContainText('失效')
	console.log(ENGINE, 'mail confirmation + single-use reset ok')
	const query = new URLSearchParams({
		response_type: 'code',
		client_id: 'Astering Lab',
		state,
		code_challenge: randomBytes(32).toString('base64url'),
		code_challenge_method: 'S256',
		redirect_uri: dest + '/native',
	})
	await page.goto(url + '/login#redirect=' + encodeURIComponent('/oauth/authorize?' + query.toString()))
	await page.locator('input[autocomplete=username]').fill(user)
	await page.locator('input#password').fill(second)
	await submit('/login', 200)
	await page.getByRole('button', { name: '允许登录' }).waitFor()
	assert.equal(granted, false)
	await shot('authorize-320')
	await page.setViewportSize({ width: 1366, height: 840 })
	await shot('authorize-1366')
	await page.getByRole('button', { name: '允许登录' }).click()
	await expect.poll(() => granted).toBe(true)
	await page.goto(url + '/auth/openid/lab?state=dummy&code=dummy')
	await expect(page.getByRole('alert')).toContainText('完整链接')
	assert.ok(page.url() === url + '/')
	assert.deepEqual(errors, [])
	console.log(ENGINE, 'native confirmation, local callback, invalid OpenID state and link removal ok')
} finally {
	input.close()
	await browser.close()
	app.closeAllConnections()
	app.close()
}
