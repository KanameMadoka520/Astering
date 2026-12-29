import assert from 'node:assert/strict'
import { api, base, call, expect, flow, pathOf, response, users } from './sharing-flow-lab.mjs'

const button = (scope, name) => scope.getByRole('button', { name, exact: true })
const row = (page, name) => page.locator('.access .sharing-record').filter({ hasText: name })
const personField = 'Exact username or discoverable name'
const duplicateName = 'Identical shared member'
const privateNotice = 'Not shared with anyone else, directly or through a parent project.'
const access = (actor, path, status = 200) => call(actor.client, path, { headers: actor.headers, status })
const send = (actor, path, data, status = 201, method = 'POST') =>
	call(actor.client, path, { headers: actor.headers, status, method, data })

if (process.env.SHARING_PROJECT_CASE?.startsWith('grant-conflict')) {
	await flow('stale project permissions do not replace newer grants', grantConflict)
} else {
	await flow('project sharing grants, live search and revocation', projectSharing)
}

async function projectSharing(context) {
	const owner = await context(1440, users[0])
	const member = await context(390, users[1])
	const other = await context(320, users[2])
	const delegated = await context(1440, users[3])
	await send(member, '/user/settings/general', { name: duplicateName }, 200, 'PATCH')
	await send(other, '/user/settings/general', { name: duplicateName }, 200, 'PATCH')
	const parent = await send(owner, '/projects', { title: 'Source of inherited access' })
	const child = await send(owner, '/projects', {
		title: 'Child with carefully scoped grants',
		parent_project_id: parent.id,
	})
	const strangers = await send(owner, '/teams', { name: 'Team for inherited permissions' })
	await send(owner, `/teams/${strangers.id}/members`, { username: users[1].username, admin: false })
	const root = `/projects/${parent.id}`
	const branch = `/projects/${child.id}`
	const ownerPage = owner.page
	let failedList = true
	await ownerPage.route(api + branch + '/users?*', (route) => {
		if (failedList && route.request().method() === 'GET') return route.fulfill({ status: 500, json: {} })
		return route.fallback()
	})
	await ownerPage.goto(branch + '/settings/share')
	await expect(ownerPage.getByText('Could not load. Check your connection.')).toBeVisible()
	await expect(ownerPage.getByText('No direct grants.', { exact: true })).toHaveCount(0)
	await expect(ownerPage.getByText(privateNotice)).toHaveCount(0)
	failedList = false
	await button(ownerPage, 'Retry').first().click()
	await expect(ownerPage.getByText('No direct grants.', { exact: true })).toBeVisible()
	await expect(ownerPage.getByText(privateNotice)).toBeVisible()
	await button(ownerPage, 'Share with a user').click()
	const share = ownerPage.getByRole('dialog', { name: 'Share with a user' })
	const search = share.getByRole('searchbox', { name: personField })
	let release
	let held
	const pending = new Promise((resolve) => (held = resolve))
	const gate = new Promise((resolve) => (release = resolve))
	let completed
	const released = new Promise((resolve) => (completed = resolve))
	await ownerPage.route(
		(url) => url.pathname === api + '/users' && url.searchParams.get('q') === users[1].username,
		async (route) => {
			const answer = await route.fetch()
			assert.equal(answer.status(), 200)
			held()
			await gate
			try {
				await route.fulfill({ response: answer })
			} catch {
				// Clearing the field can cancel this HTTP request before Playwright can release its real response.
			} finally {
				completed()
			}
		},
		{ times: 1 },
	)
	await search.fill(users[1].username)
	try {
		await pending
		await search.clear()
		await expect(share.getByText('Only users visible to your account can appear here.')).toBeVisible()
		await search.fill(users[2].username)
		await expect(share.getByRole('button', { name: new RegExp('@' + users[2].username) })).toBeVisible()
	} finally {
		release()
	}
	await released
	await expect(share.getByRole('button', { name: new RegExp('@' + users[1].username) })).toHaveCount(0)
	await share.getByRole('button', { name: new RegExp('@' + users[2].username) }).click()
	await expect(share.getByText(duplicateName + ' @' + users[2].username)).toBeVisible()
	const create = response(ownerPage, 'POST', api + branch + '/users')
	await button(share, 'Share').press('Enter')
	assert.equal((await create).status(), 201)
	await expect(row(ownerPage, users[2].username)).toContainText('View')
	await expect(row(ownerPage, users[1].username)).toHaveCount(0)
	assert.deepEqual(
		(await access(owner, branch + '/users')).items.map((item) => item.id),
		[users[2].uid],
	)
	await other.page.goto(branch + '/settings/share')
	await expect(other.page.locator('main')).toBeVisible()
	await expect(button(other.page, 'Share with a user')).toHaveCount(0)
	assert.equal((await access(other, branch)).max_permission, 0)
	await send(other, branch + '/users', { username: users[3].username, permission: 0 }, 403)
	await access(member, branch + '/users', 403)
	console.log('PASS precise same-name search and rejected read-only grant mutation')
	await button(row(ownerPage, users[2].username), 'Edit role').click()
	const edit = ownerPage.getByRole('dialog', { name: 'Change permission' })
	await edit.getByRole('radio', { name: 'Edit', exact: true }).check()
	await button(edit, 'Apply changes').click()
	await expect(row(ownerPage, users[2].username).locator('.role')).toHaveText('Edit')
	assert.equal((await access(other, branch)).max_permission, 1)
	await ownerPage.goto(branch + '/settings/duplicate')
	const duplicate = ownerPage.getByRole('dialog', { name: 'Duplicate project' })
	await expect(
		duplicate.getByRole('checkbox', { name: 'Copy direct user, team and link shares' }),
	).not.toBeChecked()
	await expect(duplicate.getByText('Only you will have access to the copy.')).toBeVisible()
	const copyReply = response(ownerPage, 'POST', api + branch + '/duplicate')
	await button(duplicate, 'Create copy').click()
	const copied = await copyReply
	assert.ok(copied.ok())
	assert.equal(copied.request().postDataJSON().duplicate_shares, false)
	const copy = (await copied.json()).duplicated_project
	assert.ok(copy?.id && copy.id !== child.id)
	await access(other, '/projects/' + copy.id, 403)
	assert.equal((await access(owner, '/projects/' + copy.id + '/users')).total, 0)
	console.log('PASS default copy remains private')
	await ownerPage.goto(branch + '/settings/share')
	await button(row(ownerPage, users[2].username), 'Revoke').click()
	const remove = ownerPage.getByRole('dialog', { name: 'Revoke direct permission' })
	await button(remove, 'Cancel').click()
	await expect(row(ownerPage, users[2].username)).toBeVisible()
	await button(row(ownerPage, users[2].username), 'Revoke').click()
	await ownerPage.route(
		api + branch + '/users/' + users[2].username,
		(route) =>
			route.request().method() === 'DELETE' ? route.fulfill({ status: 500, json: {} }) : route.fallback(),
		{ times: 1 },
	)
	await button(remove, 'Revoke access').click()
	await expect(remove.getByRole('alert')).toContainText('Unable to confirm the outcome')
	await expect(row(ownerPage, users[2].username)).toBeVisible()
	assert.equal((await access(other, branch)).max_permission, 1)
	await button(remove, 'Close and refresh').click()
	await button(row(ownerPage, users[2].username), 'Revoke').click()
	await button(remove, 'Revoke access').click()
	await expect(row(ownerPage, users[2].username)).toHaveCount(0)
	await access(other, branch, 403)
	console.log('PASS direct permission changes and confirmed removal after failed attempt')

	await ownerPage.goto(root + '/settings/share')
	await expect(ownerPage.getByRole('heading', { name: 'Project sharing' })).toBeVisible()
	await expect(button(ownerPage, 'Teams')).toBeVisible()
	await button(ownerPage, 'Teams').click()
	await button(ownerPage, 'Share with a team').click()
	const teamDialog = ownerPage.getByRole('dialog', { name: 'Share with a team' })
	await teamDialog.getByRole('searchbox', { name: 'Find a team by name' }).fill('inherited permissions')
	await teamDialog.getByRole('button', { name: new RegExp(strangers.name) }).click()
	await button(teamDialog, 'Share').click()
	await expect(row(ownerPage, strangers.name).locator('.role')).toHaveText('View')
	assert.equal((await access(member, branch)).max_permission, 0)
	await member.page.goto(branch)
	await expect(member.page.getByText(child.title, { exact: true }).first()).toBeVisible()
	await expect(button(member.page, 'New task')).toHaveCount(0)
	await send(member, branch + '/tasks', { title: 'Read-only team cannot create this task' }, 403)
	await button(row(ownerPage, strangers.name), 'Edit role').click()
	await edit.getByRole('radio', { name: 'Edit', exact: true }).check()
	await button(edit, 'Apply changes').click()
	await expect(row(ownerPage, strangers.name).locator('.role')).toHaveText('Edit')
	const editable = await access(member, branch)
	assert.equal(editable.max_permission, 1)
	const list = editable.views.find((view) => view.view_kind === 'list')
	await member.page.goto(branch + '/' + list.id)
	await button(member.page, 'New task').first().click()
	const title = member.page.getByRole('textbox', { name: 'Task title' })
	const added = response(member.page, 'POST', api + branch + '/tasks')
	await title.fill('Inherited write permission created this task')
	await title.press('Enter')
	assert.equal((await added).status(), 201)
	await expect(
		member.page.getByText('Inherited write permission created this task', { exact: true }),
	).toBeVisible()
	await ownerPage.goto(branch + '/settings/share')
	await button(ownerPage, 'Teams').click()
	await expect(ownerPage.getByRole('heading', { name: 'Parent projects' })).toBeVisible()
	const source = ownerPage.locator('.sharing-sheet details').filter({ hasText: parent.title })
	await source.locator('summary').click()
	await expect(source.getByText(strangers.name, { exact: false })).toBeVisible()
	await expect(source.getByText('Edit', { exact: true })).toBeVisible()
	await expect(ownerPage.getByText('No direct grants.', { exact: true })).toBeVisible()
	await expect(ownerPage.getByText(privateNotice)).toHaveCount(0)
	await owner.screenshot('inherited-project-access')
	await ownerPage.goto(root + '/settings/share')
	await button(ownerPage, 'Teams').click()
	await button(row(ownerPage, strangers.name), 'Revoke').click()
	await button(remove, 'Revoke access').click()
	await expect(row(ownerPage, strangers.name)).toHaveCount(0)
	await access(member, branch, 403)
	await member.page.goto(branch)
	await expect(member.page.getByText(child.title, { exact: true })).toHaveCount(0)
	assert.ok(await other.page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1))
	console.log('PASS parent team membership grants inherited project access and removal ends it')

	await send(owner, branch + '/users', { username: users[3].username, permission: 2 })
	await delegated.page.goto(branch + '/settings/share')
	const own = row(delegated.page, users[3].username)
	await button(own, 'Edit role').click()
	const ownEdit = delegated.page.getByRole('dialog', { name: 'Change permission' })
	await ownEdit.getByRole('radio', { name: 'View', exact: true }).check()
	const ownWarning = await ownEdit.getByText(/your own permission|your own access/i).count()
	await button(ownEdit, 'Cancel').click()
	await expect(own.locator('.role')).toHaveText('Manage')
	await button(own, 'Revoke').click()
	const self = delegated.page.getByRole('dialog', { name: 'Revoke direct permission' })
	const ownRemoveWarning = await self.getByText(/your own access|lose your access/i).count()
	const revoked = response(delegated.page, 'DELETE', api + branch + '/users/' + users[3].username)
	await button(self, 'Revoke access').click()
	assert.equal((await revoked).status(), 204)
	await access(delegated, branch, 403)
	await expect(delegated.page).toHaveURL(base + '/')
	await send(owner, branch + '/users', { username: users[3].username, permission: 2 })
	await delegated.page.goto(branch + '/settings/share')
	await button(own, 'Edit role').click()
	await ownEdit.getByRole('radio', { name: 'View', exact: true }).check()
	const reduced = response(delegated.page, 'PUT', api + branch + '/users/' + users[3].username)
	await button(ownEdit, 'Apply changes').click()
	assert.equal((await reduced).status(), 200)
	assert.equal((await access(delegated, branch)).max_permission, 0)
	await expect(delegated.page).toHaveURL(new RegExp(`/projects/${child.id}(?:/\\d+)?$`))
	await expect(delegated.page.getByRole('heading', { name: 'Project sharing' })).toHaveCount(0)
	console.log(
		'PASS real direct and inherited grants, user search race, retryable failed reads, failed revoke kept and real removal',
	)
	assert.ok(
		ownWarning && ownRemoveWarning,
		'Own role and removal should explain the effect on the current identity',
	)
}

async function grantConflict(context) {
	const zh = process.env.SHARING_PROJECT_CASE === 'grant-conflict-zh'
	const owner = await context(zh ? 320 : 390, users[0], zh ? 'zh-CN' : 'en')
	const manager = await context(1440, users[1])
	const individual = await context(1440, users[2])
	const teammate = await context(1440, users[3])
	const { id } = await send(owner, '/projects', {
		title: zh ? '观测站 · 秋季项目' : 'Editors share this project',
	})
	const project = `/projects/${id}`
	const userBody = { username: users[2].username }
	const team = await send(owner, '/teams', { name: zh ? '观测工作组' : 'Members of the second grant' })
	await send(owner, `/teams/${team.id}/members`, { username: users[3].username, admin: false })
	await send(owner, project + '/users', { username: users[1].username, permission: 2 })
	assert.equal((await access(manager, project)).max_permission, 2)
	const recipients = [
		{
			label: 'user',
			tab: zh ? '用户' : 'Users',
			list: project + '/users',
			path: project + '/users/' + users[2].username,
			name: users[2].username,
			body: userBody,
			actor: individual,
		},
		{
			label: 'team',
			tab: zh ? '团队' : 'Teams',
			list: project + '/teams',
			path: project + '/teams/' + team.id,
			name: team.name,
			body: { team_id: team.id },
			actor: teammate,
		},
	]
	const page = owner.page
	for (const recipient of recipients) {
		await send(owner, recipient.list, { ...recipient.body, permission: 0 })
		for (const method of ['PUT', 'DELETE']) {
			await page.goto(project + '/settings/share')
			await button(page, recipient.tab).click()
			const entry = row(page, recipient.name)
			await expect(entry.locator('.role')).toHaveText(zh ? '查看' : 'View')
			assert.equal((await access(recipient.actor, project)).max_permission, 0)
			const edit = method === 'PUT'
			const action = edit ? (zh ? '调整权限' : 'Edit role') : zh ? '撤销' : 'Revoke'
			const submit = edit ? (zh ? '确认修改' : 'Apply changes') : zh ? '撤销权限' : 'Revoke access'
			await button(entry, action).click()
			const dialog = page.getByRole('dialog', {
				name: edit
					? zh
						? '调整权限'
						: 'Change permission'
					: zh
						? '撤销直接权限'
						: 'Revoke direct permission',
			})
			if (edit) await dialog.getByRole('radio', { name: zh ? '管理' : 'Manage', exact: true }).check()
			const route = (url) => url.pathname === api + recipient.path
			let competingWrite = false
			const interleave = async (handler) => {
				if (handler.request().method() !== method) return handler.fallback()
				await send(manager, recipient.path, { ...recipient.body, permission: 1 }, 200, 'PUT')
				assert.equal((await access(recipient.actor, project)).max_permission, 1)
				competingWrite = true
				await handler.continue()
			}
			await page.route(route, interleave)
			const reply = response(page, method, api + recipient.path)
			await button(dialog, submit).tap()
			const result = await reply
			await page.unroute(route, interleave)
			assert.ok(competingWrite)
			assert.match(await result.request().headerValue('if-match'), /^"[0-9a-f]{64}"$/)
			const status = result.status()
			const list = (await access(owner, recipient.list)).items
			const permission = list.find((item) =>
				recipient.label === 'user' ? item.username === recipient.name : item.id === team.id,
			)?.permission
			console.log('RESULT', recipient.label, method, status, 'remaining permission', permission ?? 'none')
			assert.equal(status, 412)
			assert.equal(permission, 1)
			assert.equal((await access(recipient.actor, project)).max_permission, 1)
			await expect(dialog.getByRole('alert')).toContainText(zh ? '本次操作没有生效' : 'The record changed')
			await expect(button(dialog, submit)).toHaveCount(0)
			assert.ok(await dialog.evaluate((node) => node.scrollWidth <= node.clientWidth + 1))
			assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1))
			await owner.screenshot(`stale-${recipient.label}-${method.toLowerCase()}`)
			await button(dialog, zh ? '关闭并刷新' : 'Close and refresh').tap()
			await expect(dialog).toHaveCount(0)
			await expect(entry.locator('.role')).toHaveText(zh ? '编辑' : 'Edit')
			if (method === 'PUT') {
				await send(manager, recipient.path, { ...recipient.body, permission: 0 }, 200, 'PUT')
			}
		}
	}
	for (const recipient of recipients) {
		await concurrentDecisions(
			owner,
			manager,
			recipient,
			recipients.find((r) => r !== recipient),
		)
	}
}

async function concurrentDecisions(owner, manager, target, other) {
	const entry = (items) =>
		items.find((item) =>
			target.label === 'user' ? item.username === target.name : item.id === target.body.team_id,
		)
	const latest = async () => {
		const { items } = await access(owner, target.list + '?expand=grant_revision')
		const grant = entry(items)
		assert.ok(grant)
		assert.match(grant.grant_revision, /^"[0-9a-f]{64}"$/)
		return grant
	}
	const submit = async (actor, tag, permission) => {
		const reply = await actor.client.request.fetch(api + target.path, {
			headers: { ...actor.headers, 'If-Match': tag },
			method: permission === null ? 'DELETE' : 'PUT',
			data: permission === null ? undefined : { ...target.body, permission },
			maxRedirects: 0,
		})
		const status = reply.status()
		await reply.dispose()
		return status
	}
	// Legacy .81 lists keep their exact shape. Another recipient changing
	// cannot invalidate this grant. Only one of two concurrent changes wins.
	assert.equal('grant_revision' in entry((await access(owner, target.list)).items), false)
	const original = await latest()
	await send(manager, other.path, { ...other.body, permission: 0 }, 200, 'PUT')
	assert.equal((await latest()).grant_revision, original.grant_revision)
	const choices = [0, 2].filter((n) => n !== original.permission)
	if (choices.length === 1) choices.push(1)
	const outcomes = await Promise.all(
		[owner, manager].map((actor, i) => submit(actor, original.grant_revision, choices[i])),
	)
	assert.deepEqual([...outcomes].sort(), [200, 412])
	const winner = await latest()
	assert.equal(winner.permission, choices[outcomes.indexOf(200)])
	assert.notEqual(winner.grant_revision, original.grant_revision)
	// Reverting to the prior level, then deleting and recreating that level,
	// must never make either old review current again.
	assert.equal(await submit(owner, winner.grant_revision, original.permission), 200)
	const reverted = await latest()
	assert.equal(reverted.permission, original.permission)
	assert.notEqual(reverted.grant_revision, original.grant_revision)
	assert.equal(await submit(owner, original.grant_revision, null), 412)
	assert.equal(await submit(owner, reverted.grant_revision, null), 204)
	assert.equal(await submit(manager, reverted.grant_revision, 2), 412)
	await send(owner, target.list, { ...target.body, permission: original.permission })
	assert.notEqual((await latest()).grant_revision, reverted.grant_revision)
	assert.equal(await submit(manager, reverted.grant_revision, null), 412)
	assert.equal((await latest()).permission, original.permission)
	console.log('PASS', target.label, 'independent recipients, single winner, revert and recreate')
}
