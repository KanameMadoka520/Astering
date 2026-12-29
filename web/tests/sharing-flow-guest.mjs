import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { api, base, call, expect, flow, protect, response, users } from './sharing-flow-lab.mjs'

const protectedName = 'Password review group'
const publicName = 'Read-only catalogue'
const originalTask = 'Seeded visitor task'
const quickTitle = 'Guest quick-add task'
const literalTitle = 'Manual * with AC*2000, *emphasis* and https://example.test/a*b'
const boardTitle = 'Board lane quick-add task'
const labelTitle = 'Same name in two projects'
const quotedTitle = 'Keep *as-written'
const password = protect(randomUUID())
const button = (scope, name) => scope.getByRole('button', { name, exact: true })
const linkRow = (page, name) => page.locator('.sharing-record').filter({ hasText: name })

async function guestAttachment(mobile, owner, taskId) {
	const page = mobile.page
	const detail = page.locator('dialog.detail')
	const personal = await mobile.client.newPage()
	await personal.goto('/drive')
	await expect(personal.locator('button.action.identity')).toBeVisible()
	const count = async (actor) => (await call(actor.client, '/drive/files', { headers: actor.headers })).total
	const before = await Promise.all([count(mobile), count(owner)])
	assert.deepEqual(before, [0, 0])
	await expect(button(detail, 'Use Drive')).toHaveCount(0)
	const image = await page.evaluate(() => {
		const canvas = document.createElement('canvas')
		canvas.width = 32
		canvas.height = 18
		const ctx = canvas.getContext('2d')
		ctx.fillStyle = '#d5b70a'
		ctx.fillRect(0, 0, canvas.width, canvas.height)
		return canvas.toDataURL('image/png').split(',')[1]
	})
	const file = { name: 'visitor-photo.png', mimeType: 'image/png', buffer: Buffer.from(image, 'base64') }
	const picker = page.waitForEvent('filechooser')
	await button(detail, 'Upload').click()
	await (await picker).setFiles(file)
	const modal = page.getByRole('dialog', { name: 'Upload task attachments' })
	await modal.getByRole('radio', { name: 'Original', exact: true }).check()
	const endpoint = api + '/tasks/' + taskId + '/attachments'
	const receipt = response(page, 'POST', endpoint)
	await button(modal, 'Start upload').click()
	const accepted = await receipt
	assert.equal(accepted.status(), 201)
	assert.equal((await accepted.request().headerValue('cookie')) === null, true)
	await expect(modal.getByRole('status')).toContainText('Uploaded 1 / 1')
	await button(modal, 'Done').click()
	await expect(detail.locator('.files')).toContainText(file.name)
	const { items } = await call(owner.client, '/tasks/' + taskId + '/attachments', { headers: owner.headers })
	assert.equal(items.length, 1)
	const [attachment] = items
	assert.ok(attachment.created_by.id < 0)
	const bytes = await owner.client.request.get(endpoint + '/' + attachment.id, { headers: owner.headers })
	assert.equal(bytes.status(), 200)
	assert.ok((await bytes.body()).equals(file.buffer))
	assert.deepEqual(await Promise.all([count(mobile), count(owner)]), before)
	await personal.reload()
	await expect(personal.locator('button.action.identity')).toBeVisible()
	await expect(personal.getByText(file.name)).toHaveCount(0)
	await personal.close()
	await expect(detail.locator('.files [role="status"]')).toHaveText(
		'Attached to the task. Guest uploads are not saved to a personal Drive.',
	)
	await button(detail, 'Download ' + file.name).scrollIntoViewIfNeeded()
	await mobile.screenshot('guest-task-file-320')
	await button(detail, 'Detach ' + file.name).click()
	const confirm = page.getByRole('dialog', { name: 'Detach from task', exact: true })
	await expect(confirm).toContainText('Download first to keep a copy.')
	await expect(confirm).toHaveCSS('opacity', '1')
	assert.ok(await confirm.evaluate((dialog) => dialog.scrollWidth <= dialog.clientWidth + 1))
	await mobile.screenshot('guest-detach-320')
	await button(confirm, 'Cancel').click()
	await expect(detail.locator('.files')).toContainText(file.name)
	assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1))
	console.log('PASS guest PNG attached to task, byte-for-byte readback, both personal Drives unchanged')
}

async function copiedLink(page, dialog, view) {
	if (view) await dialog.getByLabel('Opening view').selectOption(String(view))
	await button(dialog, 'Copy link').click()
	const field = dialog.getByLabel('Clipboard unavailable. Copy manually.')
	await expect(field).toBeFocused()
	const value = new URL(await field.inputValue())
	assert.equal(value.origin, base)
	const hash = protect(value.hash.split('=')[1])
	assert.ok(hash && /^[a-zA-Z0-9_-]+$/.test(hash))
	await button(dialog, 'Close').last().click()
	return { value, hash }
}

await flow('guest password, write boundary and revocation', async (context) => {
	const owner = await context(1440, users[0])
	const mobile = await context(320, users[1])
	const reader = await context(390)
	const createProject = (actor, title) =>
		call(actor.client, '/projects', { method: 'POST', status: 201, headers: actor.headers, data: { title } })
	const project = await createProject(owner, 'Scope for the guest link')
	const other = await createProject(mobile, 'Other account private work')
	const projectPath = `/projects/${project.id}`
	const shares = projectPath + '/shares'
	const views = await call(owner.client, projectPath, { headers: owner.headers })
	const list = views.views.find((view) => view.view_kind === 'list')
	const board = views.views.find((view) => view.view_kind === 'kanban')
	assert.ok(list?.id && board?.id)
	const existing = await call(owner.client, projectPath + '/tasks', {
		method: 'POST',
		status: 201,
		headers: owner.headers,
		data: { title: originalTask },
	})
	const createItem = (actor, path, data) =>
		call(actor.client, path, { method: 'POST', status: 201, headers: actor.headers, data })
	const known = await createItem(owner, '/labels', { title: labelTitle })
	const hidden = await createItem(mobile, '/labels', { title: labelTitle })
	const hiddenTask = await createItem(mobile, `/projects/${other.id}/tasks`, {
		title: 'Private label holder',
	})
	await createItem(owner, `/tasks/${existing.id}/labels`, { label_id: known.id })
	await createItem(mobile, `/tasks/${hiddenTask.id}/labels`, { label_id: hidden.id })
	const ownerPage = owner.page
	await ownerPage.addInitScript(() => {
		Object.defineProperty(navigator, 'clipboard', {
			value: {
				writeText: async () => {
					throw new Error('Clipboard disabled in this scenario')
				},
			},
		})
	})
	await ownerPage.goto(projectPath + '/settings/share')
	await button(ownerPage, 'Links').click()
	await button(ownerPage, 'Create link').click()
	const create = ownerPage.getByRole('dialog', { name: 'Create share link' })
	await create.getByLabel('Link name (optional)').fill(protectedName)
	await create.getByLabel('Password (optional)').fill(password)
	await create.getByRole('radio', { name: 'Manage' }).check()
	await expect(create.getByText('Visitors cannot grant access to others.', { exact: false })).toBeVisible()
	await expect(button(create, 'Create link')).toBeDisabled()
	await create.getByRole('radio', { name: 'Edit', exact: true }).check()
	await expect(button(create, 'Create link')).toBeDisabled()
	await create.getByRole('checkbox', { name: 'Allow visitors to edit tasks' }).check()
	const createdReply = response(ownerPage, 'POST', api + shares)
	await button(create, 'Create link').click()
	const made = await createdReply
	assert.equal(made.status(), 201)
	const madeBody = await made.json()
	protect(madeBody.hash)
	assert.equal(madeBody.sharing_type, 2)
	assert.ok(!madeBody.password)
	const protectedLink = await copiedLink(
		ownerPage,
		ownerPage.getByRole('dialog', { name: 'Link created' }),
		list.id,
	)
	await expect(linkRow(ownerPage, protectedName)).toContainText('Password protected')
	await button(ownerPage, 'Create link').click()
	await create.getByLabel('Link name (optional)').fill(publicName)
	await button(create, 'Create link').click()
	const publicLink = await copiedLink(
		ownerPage,
		ownerPage.getByRole('dialog', { name: 'Link created' }),
		board.id,
	)
	await expect(linkRow(ownerPage, publicName)).toContainText('No password')
	await button(linkRow(ownerPage, protectedName), 'Get link').click()
	const opened = ownerPage.getByRole('dialog', { name: 'Get share link' })
	const rememberedView = (await opened.getByLabel('Opening view').inputValue()) === String(list.id)
	await button(opened, 'Close').last().click()

	const mobilePage = mobile.page
	await mobilePage.addInitScript(() => {
		const now = Date.now.bind(Date)
		Date.now = () => now() + (globalThis.leaseAdvance || 0)
	})
	const guestWrites = []
	const info = await call(mobile.client, '/info')
	const taskEndpoint = api + projectPath + '/tasks'
	const createEndpoint =
		info.task_creation_receipts && info.creation_receipt_paths ? taskEndpoint + '/with-receipt' : taskEndpoint
	mobilePage.on('response', (reply) => {
		const path = new URL(reply.url()).pathname
		if (reply.request().method() === 'POST' && [taskEndpoint, createEndpoint].includes(path))
			guestWrites.push(reply.status())
	})
	const accountCookies = await mobile.client.cookies()
	const guestRoute = api + '/shares/' + protectedLink.hash + '/auth'
	const legacy = '/share/' + protectedLink.hash + '/auth?view=' + list.id
	const initialAuth = response(mobilePage, 'POST', guestRoute)
	await mobilePage.goto(legacy)
	assert.equal((await initialAuth).status(), 412)
	const lock = mobilePage
		.getByRole('textbox', { name: 'Share password' })
		.or(mobilePage.getByLabel('Share password'))
	await expect(lock).toBeVisible()
	assert.equal(new URL(mobilePage.url()).pathname, '/share/open')
	assert.ok(!mobilePage.url().includes(protectedLink.hash))
	await mobile.screenshot('guest-password-320')
	await lock.fill('wrong guest password')
	const rejected = response(mobilePage, 'POST', guestRoute)
	await button(mobilePage, 'Open project').click()
	assert.equal((await rejected).status(), 403)
	await expect(mobilePage.getByRole('alert')).toHaveText('Incorrect share password.')
	await expect(lock).toHaveValue('')
	await expect(mobilePage.getByText(originalTask, { exact: true })).toHaveCount(0)

	// A brief failure after entering the right password must leave an explicit retry.
	await mobilePage.route(guestRoute, (route) => route.abort('failed'), { times: 1 })
	await lock.fill(password)
	await button(mobilePage, 'Open project').click()
	await expect(mobilePage.getByRole('alert')).toContainText('Could not access the project')
	const openedReply = response(mobilePage, 'POST', guestRoute)
	await button(mobilePage, 'Retry').click()
	const authenticated = await openedReply
	assert.equal(authenticated.status(), 200)
	assert.equal(await authenticated.request().headerValue('cookie'), null)
	assert.equal(authenticated.headers()['set-cookie'] ?? '', '')
	assert.match(authenticated.headers()['cache-control'], /no-store/)
	const guestToken = protect((await authenticated.json()).token)
	const guestHeaders = { Authorization: 'Bearer ' + guestToken }
	await expect(mobilePage.getByText(originalTask, { exact: true })).toBeVisible()
	await expect(mobilePage).toHaveURL(base + projectPath + '/' + list.id)
	await expect(mobilePage.locator('#rail')).toHaveCount(0)
	await expect(mobilePage.getByText('Other account private work', { exact: true })).toHaveCount(0)
	assert.ok(await mobilePage.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1))
	await call(mobile.client, `/projects/${other.id}`, { headers: guestHeaders, status: 403 })
	await call(mobile.client, shares, { headers: guestHeaders, status: 401 })
	const stored = await mobilePage.evaluate(() =>
		JSON.stringify([history.state, localStorage, sessionStorage]),
	)
	assert.ok(![protectedLink.hash, password, guestToken].some((credential) => stored.includes(credential)))
	assert.ok(
		(await mobile.client.cookies()).every((cookie) =>
			accountCookies.some((old) => old.name === cookie.name && old.value === cookie.value),
		),
	)

	const addTask = async (title, lane = false) => {
		if (lane) await mobilePage.locator('[data-add]').first().click()
		else await button(mobilePage, 'New task').first().click()
		const field = mobilePage.getByRole('textbox', { name: 'Task title' })
		await field.fill(title)
		return field
	}
	let failedKey
	const submitTask = async (field, status = 201, lane = false, retry = false) => {
		const saved = response(mobilePage, 'POST', createEndpoint)
		if (retry) await button(mobilePage, 'Retry this draft').click()
		else if (lane)
			await mobilePage.locator('.composer').getByRole('button', { name: 'Add', exact: true }).click()
		else await field.press('Enter')
		const reply = await saved
		if (createEndpoint !== taskEndpoint) {
			const key = await reply.request().headerValue('idempotency-key')
			assert.ok(key)
			if (retry) assert.equal(key, failedKey)
			else if (status === 503) failedKey = key
			else assert.notEqual(key, failedKey)
		}
		assert.equal(reply.status(), status)
		return reply.json()
	}
	const quickInput = quickTitle + ' *unknownlabel'
	const draft = await addTask(quickInput)
	// Advance the lease before opening the short retry window. Trigger
	// renewal separately while the first receipt is still outstanding.
	await mobilePage.evaluate(() => (globalThis.leaseAdvance = 365 * 86400000))
	await mobilePage.route(
		createEndpoint,
		(route) =>
			route.request().method() === 'POST' ? route.fulfill({ status: 503, json: {} }) : route.fallback(),
		{ times: 1 },
	)
	await submitTask(draft, 503)
	await expect(draft).toHaveValue(quickInput)
	await expect(mobilePage.getByRole('alert')).toBeVisible()
	const renewal = response(mobilePage, 'POST', api + '/user/token')
	await mobilePage.evaluate(() => {
		document.dispatchEvent(new Event('visibilitychange'))
	})
	const renewed = await renewal
	assert.equal(renewed.status(), 200)
	assert.equal(await renewed.request().headerValue('cookie'), null)
	await expect(draft).toHaveValue(quickInput)
	await expect(draft).not.toBeEditable()
	const quick = await submitTask(draft, 201, false, true)
	await expect(
		mobilePage.getByText('Labels could not be applied from a shared link.', { exact: false }),
	).toBeVisible()
	const currentGuestToken = protect((await renewed.json()).token)
	const currentGuestHeaders = { Authorization: 'Bearer ' + currentGuestToken }
	const writableLabels = `/tasks/${quick.id}/labels`
	await mobilePage.getByText(quickTitle, { exact: true }).click()
	const writingDetail = mobilePage.locator('dialog.detail')
	await expect(writingDetail).toContainText(quickTitle)
	await button(writingDetail, 'Add label').click()
	const findLabel = writingDetail.getByRole('searchbox', { name: 'Find labels' })
	await findLabel.fill('unknown label that must not be made')
	await expect(writingDetail.getByText('New labels cannot be created from a shared link.')).toBeVisible()
	await expect(writingDetail.getByRole('button', { name: /Create and add/ })).toHaveCount(0)
	await call(mobile.client, '/labels', {
		method: 'POST',
		data: { title: 'Guest would like to create' },
		headers: currentGuestHeaders,
		status: 403,
	})
	await findLabel.fill(labelTitle)
	const sameName = button(writingDetail, labelTitle)
	await expect(sameName).toHaveCount(1)
	const scope = await call(mobile.client, '/labels?q=' + encodeURIComponent(labelTitle), {
		headers: currentGuestHeaders,
	})
	assert.deepEqual(
		scope.items.map((label) => label.id),
		[known.id],
	)
	const linked = response(mobilePage, 'POST', api + writableLabels)
	await sameName.click()
	assert.equal((await linked).status(), 201)
	await expect(button(writingDetail, 'Unlink label ' + labelTitle)).toBeVisible()
	await call(mobile.client, writableLabels, {
		method: 'POST',
		data: { label_id: hidden.id },
		headers: currentGuestHeaders,
		status: 403,
	})
	assert.deepEqual(
		(await call(owner.client, writableLabels, { headers: owner.headers })).items.map((label) => label.id),
		[known.id],
	)
	await mobile.screenshot('guest-scoped-label-320')
	await guestAttachment(mobile, owner, quick.id)
	await button(writingDetail, 'Close').first().click()
	const literal = await submitTask(await addTask(literalTitle))
	assert.equal(literal.title, literalTitle)
	await mobilePage.getByRole('combobox', { name: 'Project view' }).selectOption(String(board.id))
	const inLane = await submitTask(await addTask(boardTitle + ' *lane-tag', true), 201, true)
	await expect(
		mobilePage.getByText('Labels could not be applied from a shared link.', { exact: false }),
	).toBeVisible()
	const quoted = await submitTask(await addTask('"' + quotedTitle + '"', true), 201, true)
	assert.deepEqual([quick.title, inLane.title, quoted.title], [quickTitle, boardTitle, quotedTitle])
	const tasks = await call(owner.client, projectPath + '/tasks', { headers: owner.headers })
	for (const task of [quick, literal, inLane, quoted]) {
		assert.equal(tasks.items.filter((saved) => saved.id === task.id).length, 1)
		if (task.id !== quick.id) assert.ok(!task.labels?.length)
	}
	assert.deepEqual(guestWrites, [503, 201, 201, 201, 201])
	await mobile.screenshot('guest-write-320')

	const readPage = reader.page
	const taskEntry = `/tasks/${existing.id}#share-auth-token=${publicLink.hash}`
	const publicAuth = response(readPage, 'POST', api + '/shares/' + publicLink.hash + '/auth')
	await readPage.goto(taskEntry)
	const readToken = protect((await (await publicAuth).json()).token)
	const detail = readPage.locator('dialog.detail')
	await expect(detail).toContainText(originalTask)
	await expect(button(detail, 'Delete task')).toHaveCount(0)
	await expect(button(detail, 'Upload')).toHaveCount(0)
	await expect(detail.getByText(labelTitle, { exact: true })).toBeVisible()
	await expect(button(detail, 'Add label')).toHaveCount(0)
	await call(reader.client, '/tasks/' + existing.id + '/labels', {
		method: 'POST',
		headers: { Authorization: 'Bearer ' + readToken },
		status: 403,
		data: { label_id: known.id },
	})
	await button(detail, 'Close').first().click()
	await expect(button(readPage, 'New task')).toHaveCount(0)
	await expect(readPage.locator('[data-add]')).toHaveCount(0)
	await call(reader.client, projectPath + '/tasks', {
		method: 'POST',
		headers: { Authorization: 'Bearer ' + readToken },
		status: 403,
		data: { title: 'Forbidden write' },
	})
	assert.ok(await readPage.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1))
	await reader.screenshot('guest-read-390')
	await readPage.reload()
	await expect(readPage.getByRole('heading', { name: 'Reopen the original link' })).toBeVisible()
	assert.ok(!readPage.url().includes(publicLink.hash))

	// A saved .81 link can address a non-default list. Keep the requested
	// task only when the project in the link matches the share's project.
	for (const prefix of ['projects', 'lists']) {
		await readPage.goto(
			`/${prefix}/${project.id}/${list.id}?task=${existing.id}#share-auth-token=${publicLink.hash}`,
		)
		await expect(detail).toContainText(originalTask)
		await expect(button(detail, 'Delete task')).toHaveCount(0)
		await expect(readPage).toHaveURL(base + projectPath + '/' + list.id + '?task=' + existing.id)
		await button(detail, 'Close').first().click()
		await expect(readPage.getByRole('combobox', { name: 'Project view' })).toHaveValue(String(list.id))
		await expect(button(readPage, 'New task')).toHaveCount(0)
	}
	await reader.screenshot('guest-list-alias-390')
	await readPage.goto(`/lists/${other.id}/${list.id}?task=${existing.id}#share-auth-token=${publicLink.hash}`)
	await expect(readPage).toHaveURL(base + projectPath + '/' + board.id)
	await expect(readPage.getByRole('combobox', { name: 'Project view' })).toHaveValue(String(board.id))
	await expect(detail).toHaveCount(0)
	console.log(
		'PASS matching legacy and current shared list links select the requested task, mismatch drops view and task',
	)

	await button(linkRow(ownerPage, protectedName), 'Revoke').click()
	const revoke = ownerPage.getByRole('dialog', { name: 'Revoke link' })
	await expect(revoke).toContainText('including for current visitors')
	await button(revoke, 'Revoke link').click()
	await expect(linkRow(ownerPage, protectedName)).toHaveCount(0)
	await expect(linkRow(ownerPage, publicName)).toBeVisible()
	await mobilePage.getByRole('combobox', { name: 'Project view' }).selectOption(String(list.id))
	await expect(mobilePage.getByRole('heading', { name: 'Reopen the original link' })).toBeVisible()
	await expect(mobilePage.getByText(originalTask, { exact: true })).toHaveCount(0)
	await call(mobile.client, '/labels?q=' + encodeURIComponent(labelTitle), {
		headers: currentGuestHeaders,
		status: 400,
	})
	const restored = mobilePage.waitForResponse((response) => {
		const target = new URL(response.url())
		return target.pathname === api + '/tasks' && target.searchParams.get('per_page') === '8'
	})
	await button(mobilePage, 'Leave').click()
	await expect(mobilePage.locator('button.action.identity')).toBeVisible()
	const agenda = await restored
	assert.equal(agenda.status(), 200)
	const ownAgenda = await agenda.json()
	assert.ok(ownAgenda.items.some((entry) => entry.id === hiddenTask.id))
	assert.ok(ownAgenda.items.every((entry) => entry.project_id !== project.id))
	await expect(mobilePage.getByText(hiddenTask.title, { exact: true }).first()).toBeVisible()
	await mobilePage.goto(`/projects/${other.id}`)
	await expect(mobilePage.getByText('Other account private work', { exact: true }).first()).toBeVisible()
	await reader.page.goto(legacy)
	await expect(reader.page.getByRole('heading', { name: 'Reopen the original link' })).toBeVisible()
	await expect(button(reader.page, 'Retry')).toHaveCount(0)
	assert.equal(
		quick.title,
		quickTitle,
		'Guest quick entry should omit an unavailable label from the saved title',
	)
	assert.ok(rememberedView, 'Reopening a link after creating another link should keep its chosen view')
	console.log(
		'PASS password recovery, 320px writes and 390px read-only, scoped labels, renewal and revocation, original account recovery',
	)
})
