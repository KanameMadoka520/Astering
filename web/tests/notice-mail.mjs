import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { api, call, expect, flow, protect, response, users } from './sharing-flow-lab.mjs'

const btn = (loc, name) => loc.getByRole('button', { name, exact: true })
const endpoint = '/system/mail-settings'
const access = '/system/settings-access'
const route = '/user/settings/mail-server'
const account = (actor, path, options = {}) =>
	call(actor.client, path, { ...options, headers: actor.headers })
const password = protect(randomUUID())

await flow('real settings administrator, saved mail revisions and isolated SMTP', async (context) => {
	const owner = await context(390, users[0])
	const ordinary = await context(320, users[1])
	const nonMailAdmin = await context(1440, users[2])
	assert.equal((await account(owner, access)).can_manage_mail, true)
	for (const other of [ordinary, nonMailAdmin]) {
		assert.equal((await account(other, access)).can_manage_mail, false)
		await account(other, endpoint, { status: 403 })
		await account(other, endpoint, { status: 403, method: 'POST', data: {} })
	}
	let ordinaryReads = 0
	ordinary.page.on('request', (request) => {
		if (new URL(request.url()).pathname === api + endpoint) ordinaryReads++
	})
	await ordinary.page.goto('/user/settings/email-update')
	await expect(ordinary.page.getByText('guest@example.test', { exact: true })).toBeVisible()
	await ordinary.page.goto(route)
	await expect(ordinary.page.getByRole('alert')).toContainText('unavailable for this account')
	await expect(ordinary.page.getByLabel('SMTP host')).toHaveCount(0)
	assert.equal(ordinaryReads, 0)
	const page = owner.page
	await page.goto(route)
	const host = page.getByLabel('SMTP host', { exact: true })
	const secret = page.getByLabel('SMTP password or app key', { exact: false })
	const username = page.getByLabel('SMTP username', { exact: true })
	const mechanism = page
		.locator('label')
		.filter({ hasText: /^Authentication/ })
		.locator('select')
	const save = btn(page, 'Save mail settings')
	await expect(host).toHaveValue('127.0.0.1')
	await expect(secret).toHaveValue('')
	assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1))
	await mechanism.selectOption('plain')
	await username.fill('fixture')
	await secret.fill(password)
	const stored = response(page, 'POST', api + endpoint)
	await save.click()
	const saved = await stored
	assert.equal(saved.status(), 201)
	const current = await saved.json()
	assert.ok(current.has_password && !('password' in current))
	assert.ok(!(await saved.text()).includes(password))
	await expect(secret).toHaveValue('')
	const older = await owner.client.newPage()
	await older.goto(route)
	await expect(older.getByLabel('SMTP host', { exact: true })).toHaveValue('127.0.0.1')
	await host.fill('localhost')
	await save.click()
	await expect(page.getByRole('alert')).toContainText('Re-enter the password')
	await expect(host).toHaveValue('localhost')
	assert.equal((await account(owner, endpoint)).revision, current.revision)
	await account(owner, endpoint, {
		status: 400,
		method: 'POST',
		data: {
			enabled: current.enabled,
			host: 'localhost',
			port: current.port,
			auth_type: current.auth_type,
			from_email: current.from_email,
			username: current.username,
			tls_mode: current.tls_mode,
			revision: current.revision,
		},
	})
	await host.fill('127.0.0.1')
	await mechanism.selectOption('none')
	await page.getByText('Credentials & certificates', { exact: true }).click()
	await page.getByLabel('Remove stored SMTP password', { exact: true }).check()
	await page.getByLabel('I understand and want to save', { exact: true }).check()
	const cleared = response(page, 'POST', api + endpoint)
	await save.click()
	const reply = await cleared
	assert.equal(reply.status(), 201)
	const deployed = await reply.json()
	assert.equal(deployed.has_password, false)
	assert.equal(deployed.revision, current.revision + 1)
	await expect(secret).toHaveValue('')
	await expect(page.getByText('Saved settings', { exact: false })).toBeVisible()
	const changed = older.getByLabel('Sender address', { exact: true })
	await changed.fill('updated-sender@example.test')
	const conflict = response(older, 'POST', api + endpoint)
	await btn(older, 'Save mail settings').click()
	assert.equal((await conflict).status(), 409)
	await expect(older.getByRole('alert')).toContainText('This record changed')
	await expect(changed).toHaveValue('updated-sender@example.test')
	assert.equal((await account(owner, endpoint)).from_email, 'sender@example.test')
	await owner.screenshot('mail-settings-390')
	await call(ordinary.client, '/user/password/token', {
		method: 'POST',
		data: { email: 'guest@example.test' },
	})
	console.log('PASS real SMTP admin scope, credential rotation, stale write and recovery request')
})
