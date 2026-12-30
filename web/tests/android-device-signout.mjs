import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { expect as baseExpect } from '@playwright/test'

const expect = baseExpect.configure({ timeout: 11_000 })
const settings = '/user/settings/sessions'
const sessions = '/api/v2/user/sessions'
const refresh = '/api/v2/user/token/refresh'
const button = (scope, name) => scope.getByRole('button', { name, exact: true })

export async function androidDeviceSignout({
	actor,
	accountMenu,
	commands,
	home,
	output,
	popup,
	notify,
	eventFor,
	settled,
	zh,
}) {
	const knownDevice = 'Synthetic WebView ' + randomUUID()
	const managingDevice = 'Synthetic browser ' + randomUUID()
	const native = await actor('supported', knownDevice)
	const owner = await actor('browser', managingDevice)
	const { page } = native
	const manager = owner.page
	const signIn = page.getByRole('heading', { name: zh ? /^(?:登录|登录工作台)$/ : /^(?:Login|Sign in)$/ })
	const current = zh ? '本次登录' : 'Current'
	const row = (view, label) =>
		view.getByRole('listitem').filter({ has: view.getByText(label, { exact: true }) })
	const evt = eventFor(native.id, native.sid, 'notifications')
	const refreshStatuses = []
	try {
		assert.equal(native.id, owner.id)
		assert.notEqual(native.sid, owner.sid)
		await page.goto(home + settings)
		await expect(row(page, knownDevice).getByText(current, { exact: true })).toBeVisible()
		await expect.poll(async () => (await commands(page, 'session')).length).toBe(1)
		const document = await page.evaluate(() => performance.timeOrigin)

		// The HTML uses the simulated Android bridge. For its refresh request,
		// use the affected context's real cookie and the same endpoint as Android.
		await page.exposeFunction('refreshNativeTestSession', async () => {
			const response = await native.context.request.post(home + refresh, {
				headers: { Origin: home },
				maxRedirects: 0,
			})
			const status = response.status()
			refreshStatuses.push(status)
			return status === 401 || status === 403 ? 'authentication' : 'server'
		})
		await page.evaluate(() => {
			const bridge = window.AsteringNative
			const original = bridge.postMessage.bind(bridge)
			bridge.postMessage = (encoded) => {
				const message = JSON.parse(encoded)
				if (message.action !== 'refresh') return original(encoded)
				window.nativeJourney.calls.push({ action: 'refresh', keys: Object.keys(message).sort() })
				void window.refreshNativeTestSession().then(
					(error) => bridge.onmessage?.({ data: JSON.stringify({ id: message.id, ok: false, error }) }),
					() => bridge.onmessage?.({ data: JSON.stringify({ id: message.id, ok: false, error: 'network' }) }),
				)
			}
		})
		await notify(page, evt)
		await expect(popup(page)).toBeVisible()
		await page.keyboard.press('Escape')
		await expect(popup(page)).toHaveCount(0)

		await manager.goto(home + '/projects')
		await accountMenu(manager)
		await manager
			.getByRole('dialog')
			.getByRole('button', { name: zh ? /^(?:设置|个人设置)$/ : /^(?:Settings|Account settings)$/ })
			.click()
		await manager.locator(`nav a[href="${settings}"]`).click()
		await expect(manager).toHaveURL(home + settings)
		await expect(row(manager, managingDevice).getByText(current, { exact: true })).toBeVisible()
		await button(row(manager, knownDevice), zh ? '撤销' : 'Revoke').click()
		const confirm = manager.getByRole('dialog', {
			name: zh ? '撤销这个登录？' : 'Revoke this session?',
			exact: true,
		})
		await expect(confirm.locator('small').getByText(knownDevice, { exact: true })).toBeVisible()
		const [revoked] = await Promise.all([
			manager.waitForResponse(
				(response) =>
					response.request().method() === 'DELETE' &&
					new URL(response.url()).pathname === sessions + '/' + native.sid,
			),
			button(confirm, zh ? '确认撤销' : 'Revoke session').click(),
		])
		assert.equal(revoked.status(), 204)
		await expect(manager.getByText(zh ? '该登录已撤销。' : 'Session revoked.', { exact: true })).toBeVisible()
		await expect(row(manager, knownDevice)).toHaveCount(0)
		await expect(row(manager, managingDevice).getByText(current, { exact: true })).toBeVisible()
		await manager.screenshot({ path: join(output, 'remote-session-revoked.png'), animations: 'disabled' })

		await page.bringToFront()
		const [refused] = await Promise.all([
			page.waitForResponse(
				(response) => response.request().method() === 'GET' && new URL(response.url()).pathname === sessions,
			),
			button(page, zh ? '刷新设备' : 'Refresh sessions').click(),
		])
		assert.equal(refused.status(), 401)
		await expect(signIn).toBeVisible()
		await expect(page.locator('input[autocomplete=username]')).toBeEditable()
		await expect.poll(async () => (await commands(page, 'clearSession')).length).toBe(1)
		await expect.poll(() => page.evaluate(() => window.nativeJourney.owner())).toBeUndefined()
		await expect(page.locator('.profile-page')).toHaveCount(0)
		const loginURL = page.url()
		await notify(page, evt)
		await settled(page)
		await expect(popup(page)).toHaveCount(0)
		await expect(signIn).toBeVisible()
		await expect(page).toHaveURL(loginURL)
		assert.equal(await page.evaluate(() => performance.timeOrigin), document)
		assert.deepEqual(refreshStatuses, [401])
		assert.deepEqual([...native.errors, ...owner.errors], [])
		await page.screenshot({ path: join(output, 'revoked-device-signed-out.png'), animations: 'disabled' })
		console.log(
			'PASS remote session revoke cleared the WebView, retained the managing session, and ignored the old notification',
		)
	} finally {
		await Promise.all([native.context.close(), owner.context.close()])
	}
}
