import assert from 'node:assert/strict'

async function sharedBook(owner, actor) {
	const member = await actor('reader', 320, 844)
	const team = await owner.call('/teams', { name: 'Low tide observers' }, 'POST', [200, 201])
	const roster = `/teams/${team.id}/members`
	await owner.request(roster, { username: 'reader' }, 'POST', [200, 201])
	const space = await owner.call(
		'/compass/spaces',
		{ title: 'The team watchbook', team_id: team.id },
		'POST',
		201,
	)
	return { member, team, roster, space, shelf: `/compass/spaces/${space.id}` }
}

function methodReply(page, path, method) {
	return page.waitForResponse(
		(response) =>
			new URL(response.url()).pathname === '/api/v2' + path && response.request().method() === method,
	)
}

function writesTo(page, path) {
	const writes = []
	page.on('request', (request) => {
		if (new URL(request.url()).pathname === '/api/v2' + path && request.method() !== 'GET')
			writes.push(request.method())
	})
	return writes
}

async function fits(page) {
	assert.equal(page.viewportSize().width, 320)
	assert.equal(await page.evaluate(() => matchMedia('(pointer: coarse)').matches), true)
	assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
}

function unavailable(page, legacy) {
	return legacy
		? page.getByRole('heading', { name: /can.t be opened|doesn.t exist or isn.t shared/i }).first()
		: page.getByRole('heading', { name: 'This page is unavailable to this account.' })
}

export async function activeWriterAccess(
	owner,
	{ legacy, actor, button, entry, expect, shot, visit, decoded },
) {
	const { member, roster, space } = await sharedBook(owner, actor)
	const file = await owner.upload(undefined, 'team-note-photo.png')
	const note = await entry(owner, space, {
		title: 'Unpublished tide measurements',
		content: `<p>These observations are for team members.</p><img data-compass-image="${file}" alt="Team photo">`,
	})
	const path = `/compass/entries/${note.id}`
	const { page } = member
	const title = page.getByRole('textbox', { name: legacy ? 'Title' : 'Entry title', exact: true })
	const photo = page.getByAltText('Team photo', { exact: true }).last()
	const save = legacy ? page.locator('.compass-desk__save') : button(page, 'Save')
	const writes = writesTo(page, path)
	await visit(page, path + '/edit')
	await expect(title).toHaveValue(note.title)
	const documentStart = await page.evaluate(() => performance.timeOrigin)
	await decoded(photo)
	await title.tap()
	await title.fill('Unsaved follow-up measurements')
	await fits(page)
	await shot(page, '320-writer-membership-before-revoke')
	await owner.request(roster + '/reader', undefined, 'DELETE', [200, 204])
	const denied = methodReply(page, path, 'PUT')
	await save.tap()
	assert.ok([403, 404].includes((await denied).status()))
	console.log('the open writer received one real permission denial')
	if (legacy) {
		// .81 keeps the open editor until navigating, even though its write failed.
		console.log('legacy editor still mounted after denial:', await title.isVisible())
		page.on('dialog', (dialog) => void dialog.accept())
		await visit(page, path)
	}
	await expect(unavailable(page, legacy)).toBeVisible()
	if (!legacy) {
		assert.equal(await page.evaluate(() => performance.timeOrigin), documentStart)
		await expect(page).toHaveURL(new RegExp(path + '/edit$'))
	}
	await expect(title).toHaveCount(0)
	await expect(photo).toHaveCount(0)
	await expect(page.getByText(space.title, { exact: true })).toHaveCount(0)
	await expect(page.getByText('These observations are for team members.', { exact: true })).toHaveCount(0)
	await expect(button(page, 'Retry')).toHaveCount(0)
	await page.keyboard.press('Control+s')
	assert.deepEqual(writes, ['PUT'])
	assert.equal((await owner.call(path)).revision, note.revision)
	assert.equal((await owner.call(path)).title, note.title)
	await fits(page)
	await shot(page, '320-writer-membership-revoked')
	assert.deepEqual(member.errors, [])
	await member.context.close()
}

export async function activeReaderAccess(
	owner,
	{ legacy, actor, button, entry, expect, shot, visit, decoded },
) {
	const { member, team, roster, space, shelf } = await sharedBook(owner, actor)
	const { page } = member
	const photoId = await owner.upload(undefined, 'team-reading-photo.png')
	const note = await entry(owner, space, {
		title: 'Instructions for the next observer',
		content: `<p>Meet the team at the north pier.</p><img data-compass-image="${photoId}" alt="North pier">`,
	})
	const path = `/compass/entries/${note.id}`
	const trashed = await owner.call(path, { ...note, state: 'trashed' }, 'PUT')
	const headline = page.getByRole('heading', { name: note.title, level: 1 })
	const state = page.locator(legacy ? '.compass-state-banner' : '.state-note')
	const photo = page.getByAltText('North pier', { exact: true }).last()
	const writes = writesTo(page, path)
	assert.equal((await owner.call(roster + '/reader/admin', {}, 'POST')).admin, true)
	await visit(page, path)
	await expect(headline).toBeVisible()
	await decoded(photo)
	const documentStart = await page.evaluate(() => performance.timeOrigin)
	await button(state, 'Delete permanently').tap()
	const dialog = page.getByRole('dialog', {
		name: legacy ? 'Delete permanently' : 'Delete entry and history forever?',
	})
	if (legacy) await dialog.getByLabel('I understand this cannot be undone').check()
	else await dialog.getByRole('textbox', { name: 'Type the full title' }).fill(note.title)
	const scope = (url) => url.pathname === '/api/v2' + shelf
	let failedReads = 0
	const breakRead = (route) => {
		if (route.request().method() !== 'GET' || failedReads) return route.continue()
		failedReads++
		return route.fulfill({ status: 503, contentType: 'application/problem+json', body: '{}' })
	}
	if (!legacy) await page.route(scope, breakRead)
	assert.equal((await owner.call(roster + '/reader/admin', {}, 'POST')).admin, false)
	const deletion = methodReply(page, path, 'DELETE')
	await button(dialog, legacy ? 'Delete forever' : 'Confirm').tap()
	assert.equal((await deletion).status(), 403)
	console.log('the open purge dialog received one real administrative denial')
	if (legacy) await visit(page, path)
	else {
		await expect(
			page.getByRole('alert', { name: '' }).filter({ hasText: 'Could not verify access.' }),
		).toBeVisible()
		await expect(headline).toHaveCount(0)
		await expect(photo).toHaveCount(0)
		await expect(page.getByText(space.title, { exact: true })).toHaveCount(0)
		assert.deepEqual(writes, ['DELETE'])
		assert.equal(failedReads, 1)
		await shot(page, '320-reader-access-check-failed')
		await page.unroute(scope, breakRead)
		await button(page, 'Retry').tap()
		await expect(headline).toBeFocused()
	}
	await expect(headline).toBeVisible()
	await expect(dialog).toHaveCount(0)
	await expect(button(page, 'Delete permanently')).toHaveCount(0)
	await decoded(photo)
	const shared = await member.call(shelf)
	assert.equal(shared.max_permission, 1)
	assert.equal(shared.team_id, team.id)
	const stillTrashed = await owner.call(path)
	assert.equal(stillTrashed.revision, trashed.revision)
	await fits(page)
	await shot(page, '320-reader-admin-demoted')

	await button(state, legacy ? 'Restore' : 'Restore to library').tap()
	await expect(state).toHaveCount(0)
	const active = await owner.call(path)
	assert.equal(active.state, 'active')
	const actions = button(page, legacy ? 'More actions' : 'Entry actions')
	await actions.tap()
	const archive = methodReply(page, path, 'PUT')
	await button(page, 'Archive').tap()
	assert.equal((await archive).status(), 200)
	await expect(state).toContainText('Archived')
	await expect(headline).toBeVisible()
	const archived = await owner.call(path)
	assert.equal(archived.state, 'archived')
	assert.equal(archived.revision, active.revision + 1)
	await shot(page, '320-reader-member-archived')

	await owner.request(roster + '/reader', undefined, 'DELETE', [200, 204])
	// The old reader first fetched the current revision, so the GET failed before it could issue a PUT.
	const restoration = methodReply(page, path, legacy ? 'GET' : 'PUT')
	await button(state, legacy ? 'Return to the library' : 'Restore to library').tap()
	assert.ok([403, 404].includes((await restoration).status()))
	if (legacy) {
		console.log('legacy archived article still visible after denial:', await headline.isVisible())
		await visit(page, path)
	}
	await expect(unavailable(page, legacy)).toBeVisible()
	if (!legacy) {
		assert.equal(await page.evaluate(() => performance.timeOrigin), documentStart)
		await expect(page).toHaveURL(new RegExp(path + '$'))
	}
	await expect(headline).toHaveCount(0)
	await expect(photo).toHaveCount(0)
	await expect(page.getByText('Meet the team at the north pier.', { exact: true })).toHaveCount(0)
	await expect(page.getByText(space.title, { exact: true })).toHaveCount(0)
	await expect(actions).toHaveCount(0)
	await expect(button(page, 'Retry')).toHaveCount(0)
	await member.request(shelf + `/images/${photoId}`, undefined, 'GET', [403, 404])
	assert.deepEqual(writes, legacy ? ['DELETE', 'PUT', 'PUT'] : ['DELETE', 'PUT', 'PUT', 'PUT'])
	assert.equal((await owner.call(path)).revision, archived.revision)
	await fits(page)
	await shot(page, '320-reader-membership-revoked')
	assert.deepEqual(member.errors, [])
	await member.context.close()
}

export async function lockedSpaceScope(owner, { legacy, actor, button, entry, expect, shot, visit }) {
	const { member, team, space, shelf } = await sharedBook(owner, actor)
	const title = 'The private sea atlas'
	const privateSpace = await owner.call('/compass/spaces', { title }, 'POST', 201)
	const authored = await entry(owner, privateSpace, { title: 'Private soundings' })
	const privatePath = `/compass/spaces/${privateSpace.id}`
	const article = `/compass/entries/${authored.id}`
	const receiver = await member.call('/user')
	const unauthorized = { ...privateSpace, team_id: team.id, owner_id: receiver.id, motto: 'Check the scope.' }
	const updated = await owner.call(privatePath, unauthorized, 'PUT')
	assert.equal(updated.motto, unauthorized.motto)
	assert.equal(updated.revision, privateSpace.revision + 1)
	assert.equal(updated.owner_id, privateSpace.owner_id)
	assert.equal(updated.team_id, 0)
	await member.request(privatePath, undefined, 'GET', [403, 404])
	await member.request(article, undefined, 'GET', [403, 404])
	assert.ok(!(await member.call('/compass/spaces')).items.some(({ id }) => id === privateSpace.id))

	const teamUpdate = await owner.call(
		shelf,
		{ ...space, team_id: 0, owner_id: receiver.id, motto: 'Reading together.' },
		'PUT',
	)
	assert.equal(teamUpdate.motto, 'Reading together.')
	assert.equal(teamUpdate.owner_id, space.owner_id)
	assert.equal(teamUpdate.team_id, team.id)
	assert.equal(teamUpdate.revision, space.revision + 1)
	const memberView = await member.call(shelf)
	assert.equal(memberView.max_permission, 1)
	await member.request(shelf, { ...memberView, team_id: 0, owner_id: receiver.id }, 'PUT', 403)
	assert.equal((await owner.call(shelf)).revision, teamUpdate.revision)

	await owner.page.setViewportSize({ width: 1440, height: 900 })
	await visit(owner.page, privatePath + '/settings')
	const name = owner.page.getByRole('textbox', { name: legacy ? 'Name' : 'Space name', exact: true })
	if (legacy) {
		const reload = button(owner.page, 'Reload page')
		await expect(name.or(reload)).toBeVisible()
		if (await reload.isVisible()) {
			console.log('legacy startup reported a connection failure; retrying the settings read only')
			await reload.click()
		}
	}
	await expect(name).toHaveValue(title)
	await expect(owner.page.getByText('Check the scope.', { exact: true }).first()).toBeVisible()
	await shot(owner.page, '1440-settings-private-ownership-preserved')
	const page = member.page
	await visit(page, shelf + '/settings')
	await expect(page.getByText(space.title, { exact: true }).first()).toBeVisible()
	await expect(button(page, legacy ? 'Save' : 'Save space')).toHaveCount(0)
	await fits(page)
	await shot(page, '320-settings-team-member-read-only')
	await visit(page, privatePath + '/settings')
	await expect(
		legacy
			? page.getByRole('alert').filter({ hasText: /space doesn.t exist, or you can no longer see it/i })
			: unavailable(page, legacy),
	).toBeVisible()
	await expect(page.getByText(title, { exact: true })).toHaveCount(0)
	await expect(button(page, 'Retry')).toHaveCount(0)
	await shot(page, '320-settings-private-scope-denied')
	assert.deepEqual(member.errors, [])
	assert.deepEqual(owner.errors, [])
	await member.context.close()
	console.log(
		'normal settings writes keep owner and team; a member cannot change scope or read adapted private data',
	)
}
