import assert from 'node:assert/strict'
import { expect } from '@playwright/test'
import { api, base, browser, evidence, login, sameOrigin, users } from './arona-flow-lab.mjs'

const issues = []
const settings = `${api}/ai/settings`
const shares = `${api}/ai/connection-shares`
const width = Number(process.env.ARONA_LEGACY_SHARE_WIDTH)
assert.ok([320, 390, 1366].includes(width))
const zh = width === 320
const localized = (chinese, english) => (zh ? chinese : english)

async function member(user) {
	const context = await browser.newContext({
		baseURL: base,
		viewport: { width, height: 780 },
		hasTouch: width < 500,
		serviceWorkers: 'block',
	})
	await sameOrigin(context, issues)
	await context.routeWebSocket(
		(url) => url.host !== new URL(base).host,
		(socket) => {
			issues.push('external socket')
			void socket.close()
		},
	)
	const headers = await login(context, user)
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
	const open = async () => {
		await page.goto('/user/settings/ai')
		const tabs = page.locator('.model-tabs')
		const retry = page.getByRole('button', { name: localized(/刷新页面|重新加载/, 'Reload page') })
		await tabs.or(retry).first().waitFor({ state: 'visible' })
		if (await retry.isVisible()) await retry.click()
		await expect(tabs).toBeVisible()
	}
	return { page, context, headers, open }
}

function response(page, method, path, exact = true) {
	return page.waitForResponse((response) => {
		const url = new URL(response.url())
		return response.request().method() === method && (exact ? url.pathname === path : url.pathname.startsWith(path))
	})
}

try {
	const owner = await member(users[0])
	const reader = await member(users[1])
	await reader.open()
	await owner.open()
	await owner.page.locator('form.connection .connection__share').click()
	const sheet = owner.page.locator('.share-sheet')
	await sheet.getByRole('searchbox').fill('reader')
	await sheet.getByRole('checkbox', { name: /reader/ }).check()
	const granting = response(owner.page, 'POST', shares)
	await sheet.locator('footer button').click()
	assert.equal((await granting).status(), 201)
	const card = reader.page.locator('.shared-model')
	await expect(card).toContainText('Spectrum', { timeout: 12_000 })
	const choosing = response(reader.page, 'POST', `${settings}/shared-choice`)
	await card.getByRole('button').first().click()
	assert.equal((await choosing).status(), 200)
	await expect(card.getByRole('button').first()).toHaveAttribute('aria-pressed', 'true')
	await reader.page.locator('.tcy-panel__footer button').first().click()
	const draft = reader.page.locator('form.connection input[id$="-connection-name"]').first()
	await draft.fill('Private unfinished draft')
	const removing = response(owner.page, 'DELETE', `${shares}/`, false)
	await sheet.getByRole('button', { name: /reader/ }).click()
	await owner.page
		.locator('dialog.is-confirm')
		.getByRole('button', { name: localized('撤销', 'Revoke'), exact: true })
		.click()
	assert.equal((await removing).status(), 204)
	await expect(card).toHaveCount(0, { timeout: 12_000 })
	await expect(reader.page.getByText(localized(/共享连接已到期/, /shared connection has expired/i))).toBeVisible()
	await expect(draft).toHaveValue('Private unfinished draft')
	const current = await reader.context.request.get(settings, { headers: reader.headers, maxRedirects: 0 })
	assert.equal(current.status(), 200)
	const raw = await current.text()
	assert.ok(!/api_key|base_url|copy_key_from|\.invalid/.test(raw))
	assert.equal(JSON.parse(raw).shared_connections?.length ?? 0, 0)
	assert.ok(await reader.page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1))
	await reader.page.screenshot({ path: `${evidence}/legacy-revoked-draft-${width}.png`, animations: 'disabled' })
	assert.deepEqual(issues, [])
	console.log('PASS legacy revoked incoming card and default hint while retaining an active private draft', width)
} finally {
	await browser.close()
}
