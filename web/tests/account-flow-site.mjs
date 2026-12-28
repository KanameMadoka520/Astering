import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { chromium, expect as baseExpect } from '@playwright/test'
import { accountRaces } from './account-flow-site-races.mjs'

const { origin, limited, suite, version, password, output, width } = JSON.parse(readFileSync(0, 'utf8'))
assert.match(origin, /^http:\/\/127\.0\.0\.1:\d+$/)
const expect = baseExpect.configure({ timeout: 11000 })
const legacy = version === 'legacy'
const zh = width === 390
const lang = zh ? 'zh-CN' : 'en'
const site = '/user/settings/accounts'
const adminApi = '/system/accounts'
const title = 'Restricted calibration workshop'
const reason = 'Isolated calibration access review'
const member = 'visitor'
const browser = await chromium.launch()
const errors = []
const press = (root, name) => root.getByRole('button', { name, exact: true })
const rows = (page) => page.locator(legacy ? '.usage-account' : '.mg-items article:has(.entry)')
const labels = {
	buttons: zh
		? legacy
			? ['停用账户', '启用账户', '撤销访问凭据']
			: ['停用', '启用', '撤销访问']
		: legacy
			? ['Disable account', 'Enable account', 'Revoke access']
			: ['Disable', 'Enable', 'Revoke access'],
	confirm: zh
		? legacy
			? ['停用账户', '启用账户', '撤销访问凭据']
			: ['停用账号', '启用账号', '撤销访问']
		: ['Disable account', 'Enable account', 'Revoke access'],
	audit: zh ? (legacy ? '管理操作记录' : '管理记录') : legacy ? 'Management activity' : 'Administrative log',
	cancel: zh ? '取消' : 'Cancel',
}
const actor = async (username) => {
	const context = await browser.newContext({
		locale: lang,
		viewport: { width, height: zh ? 844 : 1000 },
		isMobile: zh,
		hasTouch: zh,
		reducedMotion: 'reduce',
		serviceWorkers: 'block',
	})
	await context.route('**/*', (route) => {
		const url = new URL(route.request().url())
		return url.origin === origin || ['data:', 'blob:'].includes(url.protocol)
			? route.continue()
			: route.abort()
	})
	const signin = () => context.request.post(origin + '/api/v2/login', { data: { username, password } })
	const response = await signin()
	assert.equal(response.status(), 200, 'synthetic sign in')
	const { token } = await response.json()
	assert.ok(token)
	if (legacy)
		await context.addInitScript(
			({ origin, token }) => {
				if (location.origin !== origin) return
				window.TESTING = true
				window.API_URL = origin
				localStorage.setItem('API_URL', origin)
				localStorage.setItem('token', token)
			},
			{ origin, token },
		)
	const call = (path, data, method, bearer = token) =>
		context.request.fetch(origin + '/api/v2' + path, {
			method: method ?? (data === undefined ? 'GET' : 'POST'),
			data,
			maxRedirects: 0,
			headers: {
				Authorization: 'Bearer ' + bearer,
				...(method === 'PATCH' && {
					'Content-Type': 'application/merge-patch+json',
				}),
			},
		})
	const user = await (await call('/user')).json()
	const prefs = await call('/user/settings/general', { language: lang }, 'PATCH')
	assert.ok([200, 204, 304].includes(prefs.status()))
	const page = await context.newPage()
	page.on('pageerror', (error) => errors.push(error.name))
	return { context, call, user, signin, page }
}

async function shot(page, file) {
	await page.evaluate(() => document.fonts.ready)
	assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1))
	await page.screenshot({ path: join(output, file + '.png'), animations: 'disabled' })
}

async function lifecycle() {
	const operator = await actor('mapper')
	const owner = await actor(member)
	const observer = await actor('reader')
	const scoped = await owner.call('/projects', { title })
	assert.ok(scoped.ok())
	const { id: project } = await scoped.json()
	assert.ok(project)
	assert.equal((await operator.call('/projects/' + project)).status(), 403)
	assert.equal((await observer.call(adminApi)).status(), 403)
	assert.equal(
		(
			await observer.call(adminApi + '/' + owner.user.id + '/status', {
				status: 2,
				expected_status: 0,
				confirm_username: member,
			})
		).status(),
		403,
	)

	const admin = operator.page
	await admin.goto(origin + site)
	const row = rows(admin).filter({ hasText: member })
	await expect(row).toBeVisible()
	await expect(admin.getByText(title, { exact: true })).toHaveCount(0)
	const target = adminApi + '/' + owner.user.id
	const dialog = admin.getByRole('dialog')
	let freshProof
	for (const [index, command] of labels.buttons.entries()) {
		await press(row, command).click()
		const name = dialog.locator('input').first()
		const confirm = press(dialog, labels.confirm[index])
		await name.fill('another-account')
		await expect(confirm).toBeDisabled()
		await name.fill(member)
		if (index === 0) {
			await dialog.locator('textarea').fill(reason)
			if (zh) {
				await admin.setViewportSize({ width, height: 480 })
				for (const button of [confirm, press(dialog, labels.cancel)]) {
					await button.scrollIntoViewIfNeeded()
					await expect(button).toBeInViewport()
				}
				await admin.setViewportSize({ width, height: 844 })
			}
			await shot(admin, '01-confirm-account')
		}
		const written = admin.waitForResponse(
			(response) =>
				new URL(response.url()).pathname.startsWith('/api/v2' + target + '/') &&
				response.request().method() === 'POST',
		)
		void written.catch(() => {})
		await confirm.click()
		assert.ok((await written).ok(), 'server acknowledged account operation')
		await expect(dialog).toHaveCount(0)
		if (index === 0) {
			assert.ok(!(await owner.call('/user')).ok(), 'preexisting account access revoked')
			assert.ok(!(await owner.signin()).ok(), 'disabled account cannot sign in')
			await admin.reload()
		}
		if (index === 1) {
			const fresh = await owner.signin()
			assert.equal(fresh.status(), 200)
			const { token } = await fresh.json()
			freshProof = token
			const result = await owner.call('/projects/' + project, undefined, 'GET', token)
			assert.equal(result.status(), 200)
			assert.equal((await result.json()).title, title)
			assert.equal((await operator.call('/projects/' + project)).status(), 403)
		}
		if (index === 2) {
			assert.ok(freshProof)
			assert.ok(
				!(await owner.call('/user', undefined, 'GET', freshProof)).ok(),
				'reenabled session revoked by explicit action',
			)
		}
	}
	await press(admin, labels.audit).click()
	await expect(admin.getByText(reason, { exact: false })).toBeVisible()
	await shot(admin, '02-audit')
	const snapshot = await operator.call(adminApi + '?q=' + member)
	assert.ok(snapshot.ok() && snapshot.headers()['cache-control'].includes('no-store'))
	const stored = (await snapshot.json()).items.find((item) => item.username === member)
	assert.ok(stored.status === 0 && stored.sessions === 0 && stored.projects_owned >= 1)
	for (const field of ['email', 'password', 'connections', 'mcp_servers'])
		assert.equal(Object.hasOwn(stored, field), false)
	await observer.page.goto(origin + site)
	await expect(observer.page.getByRole('alert')).toBeVisible()
	await expect(rows(observer.page)).toHaveCount(0)
	assert.deepEqual(errors, [])
	console.log(
		version,
		width,
		'PASS disable, re-enable, revoke, audit and ordinary/operator access boundaries',
	)
}

try {
	if (suite === 'races')
		await accountRaces({
			origin,
			limited,
			version,
			actor,
			shot,
			press,
			rows,
			labels,
			expect,
			site,
			adminApi,
			member,
			zh,
		})
	else await lifecycle()
	assert.deepEqual(errors, [])
} finally {
	await browser.close()
}
