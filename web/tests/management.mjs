import assert from 'node:assert/strict'
import { chromium, firefox, webkit, expect as checks } from '@playwright/test'
import { readFileSync } from 'node:fs'
const { admin, member, reader, api, proof } = JSON.parse(readFileSync(0, 'utf8'))
assert.match(api, /^http:\/\/127\.0\.0\.1:\d+\/api$/)
const url = api.slice(0, -4),
	out = process.env.ASTERING_EVIDENCE
const engine = process.env.ENGINE ?? 'chromium'
const agent = { chromium, firefox, webkit }[engine]
const browser = await agent.launch({ executablePath: process.env.BROWSER_PATH })
const expect = checks.configure({ timeout: 11000 })
const issues = []
let adminRequests = 0
async function open(width, user, path, locale = 'zh-CN') {
	const page = await browser.newPage({
		locale,
		viewport: { width, height: width > 500 ? 880 : 760 },
		isMobile: engine !== 'firefox' && width < 500,
		hasTouch: width < 500,
	})
	page.on('pageerror', (e) => issues.push(e.name))
	page.setDefaultTimeout(11000)
	await page.route('**/*', async (r) => {
		const u = new URL(r.request().url())
		if (u.origin !== url || u.pathname.includes('..')) return r.abort()
		if (u.pathname.startsWith('/api/v2/admin/')) adminRequests++
		if (u.pathname.startsWith('/api/')) return r.continue()
		const file = /^\/(assets|fonts|brand)\/[a-zA-Z0-9._/-]+$/.test(u.pathname) ? u.pathname : '/index.html'
		return r.fulfill({ path: out + '/dist' + file })
	})
	await page.goto(url + path)
	await page.locator('input[autocomplete=username]').fill(user.username)
	await page.locator('#password').fill(user.password)
	await page.locator('button[type=submit]').click()
	return page
}
const btn = (loc, name) => loc.getByRole('button', { name, exact: true })
async function shot(page, label) {
	const file = engine + '-' + label + '-' + page.viewportSize().width
	await page.screenshot({ path: out + '/' + file + '.png' })
	const over = await page
		.locator('html,dialog[open],.mg-console,.mg-modal[open],.mg-console article')
		.evaluateAll((nodes) =>
			nodes
				.filter((n) => n.scrollWidth > n.clientWidth + 1)
				.map((n) => [n.nodeName, n.scrollWidth, n.clientWidth]),
		)
	assert.deepEqual(over, [], file)
}
async function run(width) {
	const p = await open(width, admin, '/user/settings/general')
	const link = (name) =>
		p
			.locator('a[href="/user/settings/' + name + '"]')
			.filter({ visible: true })
			.first()
	await link('accounts').click()
	const pane = p.locator('.mg-console')
	const field = pane.getByRole('searchbox')
	await field.fill(member.username)
	await btn(pane, '应用筛选').click()
	const row = pane.locator('article').filter({ hasText: member.username })
	await btn(row, '停用').waitFor()
	await expect(pane.locator('article')).toHaveCount(1)
	await shot(p, 'accounts')
	await row.locator('summary').click()
	await shot(p, 'expanded')
	for (const [operation, action] of [
		['停用', '停用账号'],
		['启用', '启用账号'],
		['撤销访问', '撤销访问'],
	]) {
		await btn(row, operation).click()
		const modal = p.locator('dialog[open].mg-modal')
		const submit = btn(modal, action)
		await expect(submit).toBeDisabled()
		await modal.locator('textarea').fill('Review ' + width)
		await modal.locator('input').fill(member.username)
		if (operation === '停用') await shot(p, 'confirm')
		await submit.click()
		await expect(modal).toHaveCount(0)
		await expect(pane.locator('.mg-safe')).toContainText('已处理')
	}
	await btn(row, '查看记录').click()
	await expect(pane.locator('article').first()).toContainText('Review ' + width)
	await shot(p, 'events')
	await link('usage').click()
	await pane.locator('.mg-items article').first().waitFor()
	await expect(btn(pane, '撤销访问')).toHaveCount(0)
	await shot(p, 'usage')
	await link('mail-server').click()
	const smtp = pane.locator('form').filter({ has: btn(p, '保存发信配置') })
	const testMail = btn(pane, '发送测试邮件')
	await expect(testMail).toBeDisabled()
	await smtp.locator('input[placeholder="smtp.example.org"]').fill('fixture' + width + '.invalid')
	await smtp.locator('input[type=email]').fill('noreply@example.test')
	await smtp.locator('input[type=password]').fill('never-delivered')
	await btn(smtp, '保存发信配置').click()
	await expect(smtp.locator('.mg-safe')).toBeVisible()
	await expect(smtp.locator('input[type=password]')).toHaveValue('')
	await shot(p, 'smtp')
	await p.close()
	console.log(
		'ok • accounts, search, disable, enable, revoke, history, usage, SMTP revision and responsive layout',
		width,
	)
}
try {
	for (const width of [1366, 390, 320]) await run(width)
	const limited = await open(320, reader, '/user/settings/usage', 'en-US')
	await limited.locator('.mg-items article').first().waitFor()
	await expect(limited.locator('.mg-top a[href="/user/settings/accounts"]')).toHaveCount(0)
	await expect(limited.locator('.mg-top a[href="/user/settings/mail-server"]')).toHaveCount(0)
	await expect(limited.locator('.mg-top a[href="/admin"]')).toHaveCount(0)
	await shot(limited, 'reader')
	await limited.close()
	const p = await open(390, member, '/#accountDeletionConfirm=' + proof)
	const form = p.locator('.mg-console form')
	await form.locator('input[type=checkbox]').check()
	assert.ok(!p.url().includes(proof))
	await btn(form, '确认安排注销').click()
	await btn(form, '撤销申请').waitFor()
	await shot(p, 'cancellation')
	await form.locator('input[type=password]').fill(member.password)
	await btn(form, '撤销申请').click()
	await expect(p.locator('.mg-console .mg-safe')).toContainText('已撤销')
	console.log('ok • private email-fragment handoff, explicit scheduling and password cancellation')
	for (const path of [
		'/admin',
		'/admin/users',
		'/admin/projects',
		'/admin/invite-links',
		'/user/settings/usage',
		'/user/settings/accounts',
		'/user/settings/mail-server',
	]) {
		const page = p
		await page.evaluate((path) => {
			history.pushState(history.state, '', path)
			dispatchEvent(new PopStateEvent('popstate'))
		}, path)
		await expect(page.locator('.mg-console [role=alert]')).toBeVisible()
		await expect(page.locator('.mg-console article,.mg-console input')).toHaveCount(0)
	}
	console.log(
		'ok • deployment roles are independent; unlicensed administration and nonmember deep links are denied',
	)
	assert.equal(adminRequests, 0)
	assert.deepEqual(issues, [])
} catch (e) {
	let note = e.message.split(/(?:- heading|Aria snapshot|actual values)/i)[0].slice(0, 800)
	for (const text of [member.password, reader.password, admin.password, proof])
		note = note.replaceAll(text, '[redacted]')
	console.error(
		note,
		e.stack
			.split('\n')
			.filter((line) => line.includes('management.mjs'))
			.slice(-3),
	)
	process.exitCode = 1
} finally {
	await browser.close()
}
