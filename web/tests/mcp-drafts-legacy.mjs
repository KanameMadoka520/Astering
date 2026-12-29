import assert from 'node:assert/strict'
import { expect } from '@playwright/test'
import { api, base, browser, evidence, login, sameOrigin, users } from './arona-flow-lab.mjs'

const width = Number(process.env.ARONA_LEGACY_MCP_WIDTH)
assert.ok([320, 390, 1366].includes(width))
const zh = process.env.ARONA_LEGACY_MCP_LANGUAGE === 'zh-CN'
const text = (chinese, english) => (zh ? chinese : english)
const issues = []
const context = await browser.newContext({
	baseURL: base,
	viewport: { width, height: 800 },
	hasTouch: width < 500,
	serviceWorkers: 'block',
})

try {
	await sameOrigin(context, issues)
	await context.routeWebSocket(
		(url) => url.host !== new URL(base).host,
		(socket) => {
			issues.push('external socket')
			void socket.close()
		},
	)
	const headers = await login(context, users[0])
	const page = await context.newPage()
	page.setDefaultTimeout(13_000)
	page.on('pageerror', (err) => issues.push(err.name))
	await page.addInitScript(
		({ origin, token }) => {
			localStorage.setItem('API_URL', origin)
			localStorage.setItem('token', token)
			Object.assign(window, { API_URL: origin })
		},
		{ origin: base, token: headers.Authorization.slice('Bearer '.length) },
	)
	const cards = page.locator('form.mcp-connection-card')
	await page.goto('/user/settings/ai?tab=mcp')
	const reload = page.getByRole('button', { name: text(/刷新页面|重新加载/, 'Reload page') })
	await cards.first().or(reload).first().waitFor({ state: 'visible' })
	if (await reload.isVisible()) await reload.click()
	await expect(cards).toHaveCount(1)
	const ledger = cards.first().getByLabel(text('连接名称', 'Connection name'), { exact: true })
	await expect(ledger).toHaveValue('Synthetic ledger')
	await ledger.fill('Unfinished ledger on this page')
	await page.getByRole('button', { name: text('添加 Wallos 模板', 'Add Wallos template'), exact: true }).click()
	const wallos = cards.nth(1)
	await expect(wallos.getByLabel(text('MCP 端点地址', 'MCP endpoint'), { exact: true })).toHaveValue(
		'https://wallos.tcymc.space/api/agent/mcp.php',
	)
	let probes = 0
	await page.route(`**${api}/user/settings/tcy-ai/mcp/test`, (route) => {
		probes++
		return route.abort()
	})
	await wallos.getByRole('button', { name: text('测试连接并查看工具', 'Test connection and list tools'), exact: true }).click()
	await expect(wallos.getByRole('alert')).toBeVisible()
	assert.equal(probes, 0)
	const saved = page.waitForResponse(
		(response) =>
			response.url().endsWith(`${api}/user/settings/tcy-ai/mcp`) && response.request().method() === 'PUT',
	)
	await wallos.getByRole('button', { name: text('保存此连接', 'Save connection'), exact: true }).click()
	assert.equal((await saved).status(), 200)
	await expect(ledger).toHaveValue('Unfinished ledger on this page')
	assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1))
	await page.screenshot({ path: `${evidence}/legacy-mcp-draft-${width}.png`, animations: 'disabled' })
	assert.deepEqual(issues, [])
	console.log('PASS legacy independent MCP cards, missing-key test blocked, unsaved ledger remains', width)
} finally {
	await browser.close()
}
