import assert from 'node:assert/strict'

export async function writerScope(owner, { legacy, actor, button, entry, expect, shot, visit }) {
	const member = await actor('reader', 320, 844)
	const team = await owner.call('/teams', { name: 'Field observers' }, 'POST', [200, 201])
	await owner.request('/teams/' + team.id + '/members', { username: 'reader' }, 'POST', [200, 201])
	const space = await owner.call(
		'/compass/spaces',
		{ title: 'Shared field record', team_id: team.id },
		'POST',
		201,
	)
	const item = await entry(owner, space, {
		title: 'Observation schedule',
		content: '<p>At the low tide.</p>',
	})
	const path = '/compass/entries/' + item.id
	const title = (page) => page.getByRole('textbox', { name: legacy ? 'Title' : 'Entry title', exact: true })
	const body = (page) => page.locator('.ProseMirror[contenteditable="true"]').last()
	const save = (page) => (legacy ? page.locator('.compass-desk__save') : button(page, 'Save'))
	const reply = (page, method) =>
		page.waitForResponse(
			(response) => response.url().endsWith(path) && response.request().method() === method,
		)

	console.log('the writer at 320px and the teammate at 1440px edit the same saved revision')
	const page = member.page
	const writes = []
	page.on('request', (request) => {
		if (new URL(request.url()).pathname === '/api/v2' + path && request.method() !== 'GET')
			writes.push(request.method())
	})
	await visit(page, path + '/edit')
	await expect(title(page)).toHaveValue(item.title)
	await title(page).fill('My unsaved tide schedule')
	await body(page).fill('At the incoming tide.')
	await owner.page.setViewportSize({ width: 1440, height: 900 })
	await visit(owner.page, path + '/edit')
	await title(owner.page).fill('Tide schedule from the field team')
	await body(owner.page).fill('Observe from the old lighthouse at dawn.')
	const saved = reply(owner.page, 'PUT')
	await save(owner.page).click()
	assert.equal((await saved).status(), 200)
	const newest = await member.call(path)
	assert.equal(newest.revision, item.revision + 1)
	const author = await owner.call('/user')
	assert.equal(newest.updated_by_id, author.id)
	const denied = reply(page, 'PUT')
	await save(page).tap()
	assert.equal((await denied).status(), 409)
	const panel = legacy
		? page.locator('.compass-conflict')
		: page.locator('.cs-paper').filter({ hasText: 'New revision found' })
	await expect(panel.getByRole('alert')).toContainText(author.name || author.username)
	const latest = panel.getByRole('region', { name: 'Latest saved version', exact: true })
	await expect(latest).toContainText('Tide schedule from the field team')
	await expect(latest).toContainText('Observe from the old lighthouse at dawn.')
	if (legacy) await expect(title(page)).toHaveValue('My unsaved tide schedule')
	else await expect(panel).toContainText('My unsaved tide schedule')
	await shot(page, '320-writer-identified-team-conflict')

	const useLatest = button(
		panel,
		legacy ? 'Discard my text and use the latest' : 'Discard draft and use saved',
	)
	await useLatest.tap()
	const confirmation = page.getByRole('dialog')
	await expect(confirmation).toBeVisible()
	await button(confirmation, legacy ? 'Keep editing' : 'Close').tap()
	await expect(latest).toBeVisible()
	assert.deepEqual(writes, ['PUT'])
	await useLatest.tap()
	await button(confirmation, legacy ? 'Discard my text and use the latest' : 'Discard draft').tap()
	await expect(title(page)).toHaveValue(newest.title)
	await expect(title(page)).toBeFocused()
	await expect(body(page)).toContainText('Observe from the old lighthouse at dawn.')
	assert.deepEqual(writes, ['PUT'])
	assert.equal((await member.call(path)).revision, newest.revision)
	await page.reload()
	await expect(title(page)).toHaveValue(newest.title)
	await shot(page, '320-writer-adopted-saved-team-revision')

	console.log('confirming two inaccessible editor deep links and one recoverable first read')
	const privateSpace = await owner.call('/compass/spaces', { title: 'Private planning book' }, 'POST', 201)
	const privateEntry = await entry(owner, privateSpace, { title: 'Private page title' })
	const isolated = '/compass/entries/' + privateEntry.id
	const scope = '/compass/spaces/' + privateSpace.id
	for (const [location, hint, inaccessibleTitle] of [
		[isolated + '/edit', isolated, privateEntry.title],
		[scope + '/write', scope, privateSpace.title],
	]) {
		await member.request(hint, undefined, 'GET', [403, 404])
		await visit(page, location)
		await expect(
			page.getByRole('heading', { name: /unavailable to this account|can.t be opened/i }),
		).toBeVisible()
		await expect(page.getByText(inaccessibleTitle, { exact: true })).toHaveCount(0)
		await expect(title(page)).toHaveCount(0)
		await expect(button(page, 'Retry')).toHaveCount(0)
	}
	await shot(page, '320-writer-private-route-denied')

	let release
	let reads = 0
	const held = new Promise((resolve) => (release = resolve))
	const endpoint = (url) => url.pathname === '/api/v2' + isolated
	const fail = async (route) => {
		if (route.request().method() !== 'GET') return route.continue()
		reads++
		await held
		return route.fulfill({ status: 503, contentType: 'application/problem+json', body: '{}' })
	}
	await owner.page.route(endpoint, fail)
	try {
		await visit(owner.page, isolated + '/edit')
		await expect.poll(() => reads).toBe(1)
		await expect(
			owner.page.getByRole('status').filter({ hasText: /opening the writing desk|loading writing/i }),
		).toBeAttached()
		await expect(title(owner.page)).toHaveCount(0)
	} finally {
		release()
	}
	const retry = button(owner.page, 'Retry')
	await expect(retry).toBeVisible()
	await shot(owner.page, '1440-writer-first-read-unavailable')
	await owner.page.unroute(endpoint, fail)
	await retry.click()
	await expect(title(owner.page)).toHaveValue(privateEntry.title)
	assert.equal((await owner.call(isolated)).revision, privateEntry.revision)
	assert.deepEqual(member.errors, [])
	assert.deepEqual(owner.errors, [])
	await member.context.close()
	console.log(
		'PASS genuine cross-account write conflict, explicit adoption, private denials and one failed read',
	)
}
