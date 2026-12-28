import assert from 'node:assert/strict'
import { join } from 'node:path'
import { expect as baseExpect } from '@playwright/test'
import { base, browser, chats, evidence, login, sameOrigin, users } from './arona-flow-lab.mjs'

const expect = baseExpect.configure({ timeout: 10000 })
const context = await browser.newContext({
	baseURL: base, locale: 'en', viewport: { width: 390, height: 844 },
	isMobile: true, hasTouch: true, serviceWorkers: 'block',
})
const page = await context.newPage()
page.setDefaultTimeout(10000)
const issues = []
await sameOrigin(context, issues)

try {
	const headers = await login(context, users[0])
	const made = await context.request.post(chats, { headers, data: { title: 'Legacy navigation fixture' } })
	assert.equal(made.status(), 201)
	const chat = await made.json()
	await page.addInitScript(({ origin, token }) => {
		localStorage.setItem('API_URL', origin)
		localStorage.setItem('token', token)
		Object.assign(window, { API_URL: origin })
	}, { origin: base, token: headers.Authorization.slice('Bearer '.length) })
	const url = base + '/ai?chat=' + chat.id
	await page.goto(url)
	const input = page.getByLabel('Your request', { exact: true })
	const reload = page.getByRole('button', { name: 'Reload page', exact: true })
	await input.or(reload).first().waitFor()
	if (await reload.isVisible()) await reload.click()
	const draft = 'Keep the same unsent draft through the site menus.'
	await input.fill(draft)
	const origin = await input.elementHandle()
	await expect(page.locator('.navbar.is-mobile-assistant')).toBeHidden()
	const historyOpen = page.locator('[data-mobile-history-toggle]')
	await historyOpen.tap()
	await page.locator('[data-mobile-site-menu]').tap()
	const actions = page.locator('#mobile-assistant-site-actions')
	await expect(actions).toBeVisible()
	await actions.locator('[data-tour="account-menu"]').tap()
	await expect(actions.getByRole('link', { name: 'Settings', exact: true })).toBeVisible()
	await page.keyboard.press('Escape')
	await expect(actions.locator('.dropdown-menu')).toBeHidden()
	await actions.locator('.notifications .trigger-button').tap()
	await expect(actions.locator('.notifications-list')).toBeVisible()
	await page.keyboard.press('Escape')
	await expect(actions.locator('.notifications-list')).toBeHidden()
	await actions.locator('.quick-actions-trigger').tap()
	const search = page.locator('dialog[open] .quick-actions')
	await search.locator('.action-input input').fill('synthetic search')
	await page.keyboard.press('Escape')
	await expect(search).toBeHidden()
	await expect(page.locator('#app-sidebar')).toBeVisible()
	await page.screenshot({ path: join(evidence, 'legacy-site-menu.png') })
	await page.locator('.menu-hide-button').tap()
	await expect(historyOpen).toBeFocused()
	await expect(input).toHaveValue(draft)
	assert.ok(await input.evaluate((node, previous) => node === previous, origin))
	await origin.dispose()
	await expect(page).toHaveURL(url)
	assert.deepEqual(issues, [])
	console.log('PASS isolated .81 mobile site navigation, notifications, search, draft and focus', 390)
} catch (error) {
	await page.screenshot({ path: join(evidence, 'legacy-site-menu-failure.png') }).catch(() => {})
	throw error
} finally {
	await context.close()
	await browser.close()
}
