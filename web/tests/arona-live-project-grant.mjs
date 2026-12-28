import assert from 'node:assert/strict'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { expect as baseExpect } from '@playwright/test'
import { api, base, browser, chats, engine, english, evidence, login, sameOrigin, users } from './arona-flow-lab.mjs'

const expect = baseExpect.configure({ timeout: 12000 })
const mode = process.env.ARONA_PRIVATE_MODE
assert.ok(mode?.endsWith('/peer/mode'))
const mobile = engine === 'webkit'
const width = mobile ? 320 : 1440
const context = await browser.newContext({
	baseURL: base, locale: 'en', viewport: { width, height: 780 },
	isMobile: mobile, hasTouch: mobile, serviceWorkers: 'block',
})
const recipient = await browser.newContext({ baseURL: base })
const page = await context.newPage()
page.setDefaultTimeout(12000)
const issues = []
const stages = []
page.on('pageerror', (error) => issues.push(error.name))
await sameOrigin(context, issues)
await english(page, users[0].uid)

try {
	let headers = await login(context, users[0])
	let incoming = await login(recipient, users[1])
	const ungranted = await login(recipient, users[2])
	async function call(path, data) {
		const response = await context.request.fetch(path, { headers, method: data ? 'POST' : 'GET', data })
		assert.ok([200, 201].includes(response.status()), `${path} HTTP ${response.status()}`)
		return response.json()
	}
	const title = 'Private coastal archive'
	const project = await call(`${api}/projects`, { title })
	const children = []
	for (const name of ['East archive', 'West archive'])
		children.push(await call(`${api}/projects`, { title: name, parent_project_id: project.id }))
	const projectIds = [project, ...children].map(({ id }) => id)
	async function checkAccess(permission) {
		for (const id of projectIds) {
			const response = await recipient.request.get(`${api}/projects/${id}`, { headers: incoming })
			if (permission === undefined) assert.ok([403, 404].includes(response.status()), `restricted project ${id}`)
			else {
				assert.equal(response.status(), 200)
				assert.equal((await response.json()).max_permission, permission)
			}
		}
	}
	await checkAccess()
	const delegated = await recipient.request.post(`${api}/projects`, {
		headers: incoming, data: { title: 'Delegated archive whose owner can revoke access' },
	})
	assert.equal(delegated.status(), 201)
	const delegatedId = (await delegated.json()).id
	const delegatedPath = `${api}/projects/${delegatedId}`
	const giveAdmin = await recipient.request.post(delegatedPath + '/users', {
		headers: incoming, data: { username: users[0].username, permission: 2 },
	})
	assert.equal(giveAdmin.status(), 201)
	assert.equal((await call(delegatedPath)).max_permission, 2)
	const preferences = `${api}/ai/preferences`
	await call(preferences, {
		revision: (await call(preferences)).revision,
		default_profile: 'custom-grant-fixture',
		profiles: [{ id: 'custom-grant-fixture', name: 'Review archive permissions', options: {
			mode: 'write', approval: 'review', write_project_ids: [...projectIds, delegatedId],
			connection_id: 'arona-fixture', search_mode: 'off',
			max_rounds: 9, max_operations: 8, timeout_seconds: 45,
			tool_modules: { project_tasks: 'write', compass: 'off', notes: 'off' },
		} }],
	})
	const chat = await call(chats, { title: 'Review the coastal archive' })
	const path = `${chats}/${chat.id}`
	const active = async () => (await call(path)).turns.at(-1)
	const chatUrl = base + '/ai?chat=' + chat.id
	await page.goto(chatUrl)
	const userField = page.locator('input[autocomplete=username]')
	const input = page.locator('.ar-composer textarea')
	const account = page.getByRole('button', { name: 'Account and display', exact: true })
	async function signIn(user) {
		await userField.fill(user.username)
		await page.locator('#password').fill(user.password)
		await page.locator('button[type=submit]').click()
		await expect(userField).toBeHidden()
	}
	async function signOut() {
		if (!await account.isVisible()) {
			await page.goto(base + '/')
		}
		await account.click()
		await page.getByRole('dialog').getByRole('button', { name: 'Sign out', exact: true }).click()
		await expect(userField).toBeVisible()
	}
	await userField.or(input).first().waitFor()
	if (await userField.isVisible()) await signIn(users[0])
	const dialog = page.getByRole('dialog', { name: 'Review changes', exact: true })
	const button = (scope, name) => scope.getByRole('button', { name, exact: true })
	const permission = dialog.getByRole('combobox', { name: 'Proposed direct grant', exact: true })
	const approve = button(dialog, 'Approve')
	const receipt = page.locator('[data-receipt="grant"]')
	const open = () => button(page, 'Review changes').click()
	async function reviewRequest(action) {
		const received = page.waitForResponse((response) => response.url() === base + path + '/review'
			&& response.request().method() === 'POST')
		await action()
		const response = await received
		assert.ok([200, 201, 202].includes(response.status()), `review HTTP ${response.status()}`)
		return response.request().postDataJSON()
	}
	for (const outcome of ['declined', 'accepted']) {
		stages.push('open the genuine ' + outcome + ' grant proposal')
		await input.fill(`Review the ${outcome} grant for project ${project.id} to ${users[1].uid} @${users[1].username}.`)
		await button(page, 'Send').click()
		await open()
		await expect(dialog).toContainText(title)
		await expect(dialog).toContainText('@' + users[1].username)
		await expect(dialog).toContainText('Subprojects affected · 2')
		await expect(permission).toHaveValue('read')
		const first = await active()
		assert.equal(first.status, 'awaiting_approval')
		const original = first.result.pending
		assert.equal(original.tool, 'share_project')
		assert.deepEqual([...original.project_ids].sort(), [...projectIds].sort())
		await checkAccess()

		stages.push('revise the grant without committing any permissions')
		await permission.selectOption('write')
		await expect(approve).toHaveCount(0)
		await expect(permission).toHaveValue('write')
		const edit = await reviewRequest(() => button(dialog, 'Update preview').click())
		assert.equal(edit.decision, 'edit')
		assert.equal(edit.operation_id, original.id)
		assert.deepEqual(JSON.parse(edit.arguments), { ...JSON.parse(original.arguments), permission: 'write' })
		await expect(dialog).toBeHidden()
		await open()
		await expect(permission).toHaveValue('write')
		await expect(dialog).toContainText('None → Edit')
		const revised = (await active()).result.pending
		assert.notEqual(revised.id, original.id)
		assert.equal(JSON.parse(revised.after).permission, 'write')
		const stale = await context.request.post(path + '/review', { headers, data: {
			turn_id: first.id, operation_id: original.id, decision: 'approve',
		} })
		assert.equal(stale.status(), 409)
		assert.equal((await active()).result.pending.id, revised.id)
		await checkAccess()
		await expect(receipt).toHaveCount(0)
		assert.ok(await dialog.evaluate((node) => node.scrollWidth <= node.clientWidth + 1))
		await page.screenshot({ path: join(evidence, 'project-grant-' + outcome + '-preview.png') })
		if (outcome === 'declined') {
			stages.push('change the browser account while the private proposal is pending')
			const foreignReview = await recipient.request.post(path + '/review', { headers: incoming, data: {
				turn_id: first.id, operation_id: revised.id, decision: 'approve',
			} })
			assert.ok([403, 404].includes(foreignReview.status()))
			await button(dialog, 'Close').click()
			await signOut()
			await signIn(users[1])
			const denied = page.waitForResponse((response) => response.url() === base + path
				&& response.request().method() === 'GET')
			await page.goto(chatUrl)
			assert.ok([403, 404].includes((await denied).status()))
			await expect(button(page, 'Review changes')).toHaveCount(0)
			await expect(page.locator('body')).not.toContainText(title)
			await signOut()
			await signIn(users[0])
			headers = await login(context, users[0])
			incoming = await login(recipient, users[1])
			await page.goto(chatUrl)
			await open()
			await expect(permission).toHaveValue('write')
			assert.equal((await active()).result.pending.id, revised.id)
		}

		stages.push('apply only the explicit decision for the correct preview')
		const decision = outcome === 'accepted' ? 'approve' : 'reject'
		const response = await reviewRequest(() => button(dialog, decision === 'approve' ? 'Approve' : 'Reject').click())
		assert.equal(response.decision, decision)
		assert.equal(response.operation_id, revised.id)
		const result = outcome === 'accepted' ? 'verified' : 'declined'
		await expect(page.locator('article > .ar-content').getByText(`The revised project grant was ${result}.`, { exact: true })).toBeVisible()
		await expect.poll(async () => (await active()).status).toBe('completed')
		const record = await active()
		const verified = record.result.operations.filter((op) => op.verified)
		assert.deepEqual(verified.map((op) => op.id), decision === 'approve' ? [revised.id] : [])
		if (decision === 'approve') {
			await expect(receipt).toContainText('Effective access · Edit')
			await expect(receipt.getByRole('link')).toHaveAttribute('href', `/projects/${project.id}/settings/share`)
			await checkAccess(1)
		} else {
			await expect(receipt).toHaveCount(0)
			await checkAccess()
		}
	}
	const allowedWrite = await recipient.request.post(`${api}/projects/${children[0].id}/tasks`, {
		headers: incoming, data: { title: 'Recipient wrote to the approved subproject' },
	})
	assert.equal(allowedWrite.status(), 201)

	stages.push('revoke the acting account during a live model response before its grant call')
	await input.fill(`Review the revoked grant for project ${delegatedId} to ${users[2].uid} @${users[2].username}.`)
	await button(page, 'Send').click()
	await expect(page.getByText('The model found the project sharing contract.', { exact: true })).toBeVisible()
	assert.equal((await active()).status, 'running')
	const revoked = await recipient.request.delete(`${delegatedPath}/users/${users[0].username}`, { headers: incoming })
	assert.equal(revoked.status(), 204)
	const afterRevocation = await context.request.get(delegatedPath, { headers })
	assert.ok([403, 404].includes(afterRevocation.status()))
	await writeFile(mode, 'release-revoked-grant')
	await expect(page.locator('article > .ar-content').getByText('The project grant was blocked after access changed.', {
		exact: true,
	})).toBeVisible()
	await expect.poll(async () => (await active()).status).toBe('completed')
	const blocked = (await active()).result
	assert.equal(blocked.pending, undefined)
	assert.ok(!(blocked.operations ?? []).some((operation) => operation.verified))
	assert.ok([403, 404].includes((await recipient.request.get(delegatedPath, { headers: ungranted })).status()))
	await expect(button(page, 'Review changes')).toHaveCount(0)

	await page.reload({ waitUntil: 'domcontentloaded' })
	await expect(receipt).toHaveCount(1)
	await expect(receipt).toContainText('Effective access · Edit')
	assert.deepEqual(issues, [])
	await page.screenshot({ path: join(evidence, 'project-grant-restored.png') })
	console.log('PASS real reviewed project grants, stale approval rejection, and persistent inherited permission', engine, width)
} catch (error) {
	console.log('Project grant stages:', stages)
	await page.screenshot({ path: join(evidence, 'project-grant-failure.png') }).catch(() => {})
	throw error
} finally {
	await writeFile(mode, 'release-revoked-grant')
	await recipient.close()
	await context.close()
	await browser.close()
}
