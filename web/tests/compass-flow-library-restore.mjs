import assert from 'node:assert/strict'

export async function libraryRestore(owner, { legacy, actor, button, entry, expect, shot, visit }) {
	const member = await actor('reader', 320, 844)
	const { page } = member
	const team = await owner.call('/teams', { name: 'Coastal chart readers' }, 'POST', [200, 201])
	const membership = '/teams/' + team.id + '/members'
	await owner.request(membership, { username: 'reader' }, 'POST', [200, 201])
	const space = await owner.call(
		'/compass/spaces',
		{ title: 'Coastal chart workroom', team_id: team.id },
		'POST',
		201,
	)
	const body = '<p>Retain the chart and its full description.</p>'
	const row = await entry(owner, space, { title: 'Tidal sounding chart', content: body, category: 'Maps' })
	const path = '/compass/entries/' + row.id
	const place = '/compass/spaces/' + space.id
	const trashed = await owner.call(path, { ...row, state: 'trashed' }, 'PUT')
	const action = button(page, `Restore “${row.title}”`)
	const method = legacy ? 'PUT' : 'PATCH'
	let reads = 0
	const writes = []
	page.on('request', (request) => {
		if (new URL(request.url()).pathname !== '/api/v2' + path) return
		if (request.method() === 'GET') reads++
		if (request.method() === method) writes.push(request.postDataJSON())
	})
	const visitTrash = async () => {
		await visit(page, place + '?state=trashed')
		if (legacy) await page.getByRole('combobox', { name: 'Show', exact: true }).selectOption('trashed')
		await expect(action).toBeVisible()
	}
	await visitTrash()
	await expect(page.getByRole('button', { name: /^Delete permanently/ })).toHaveCount(0)
	await member.request(path + '?revision=' + trashed.revision, undefined, 'DELETE', 403)
	await shot(page, '320-member-can-restore-in-trash')
	const endpoint = (url) => url.pathname === '/api/v2' + path
	const patch = (revision) => [
		{ op: 'replace', path: '/revision', value: revision },
		{ op: 'replace', path: '/state', value: 'active' },
	]
	if (!legacy) {
		const replacement = await owner.call(
			path,
			{ ...trashed, content: '<p>Owner corrected the bearings.</p>' },
			'PUT',
		)
		const stale = page.waitForResponse(
			(response) => endpoint(new URL(response.url())) && response.request().method() === method,
		)
		await action.tap()
		assert.equal((await stale).status(), 409)
		await expect(page.getByRole('alert')).toContainText('This item changed')
		await expect(action).toBeEnabled()
		assert.deepEqual(writes, [patch(trashed.revision)])
		assert.equal((await owner.call(path)).state, 'trashed')
		assert.equal((await owner.call(path)).revision, replacement.revision)
		await shot(page, '320-member-stale-restore-waits-for-confirmation')
	}
	const beforeRestore = await owner.call(path)
	const result = page.waitForResponse(
		(response) => endpoint(new URL(response.url())) && response.request().method() === method,
	)
	if (legacy) await action.tap()
	else {
		let release
		let arrived
		const gate = new Promise((resolve) => (release = resolve))
		const requestReachedServerGate = new Promise((resolve) => (arrived = resolve))
		const hold = async (route) => {
			if (route.request().method() !== method) return route.continue()
			arrived()
			await gate
			return route.continue()
		}
		await page.route(endpoint, hold)
		try {
			await action.focus()
			await action.press('Enter')
			await requestReachedServerGate
			await expect(action).toBeDisabled()
			await action.press('Enter')
			assert.equal(writes.length, 2)
		} finally {
			release()
		}
		await result
		await page.unroute(endpoint, hold)
	}
	assert.equal((await result).status(), 200)
	await expect(action).toHaveCount(0)
	await expect(page.getByText(row.title, { exact: true })).toHaveCount(0)
	await expect(page).toHaveURL(/[?&]state=trashed(?:&|#|$)/)
	const restored = await owner.call(path)
	assert.equal(restored.state, 'active')
	assert.equal(restored.content, beforeRestore.content)
	assert.equal(restored.category, 'Maps')
	assert.equal(restored.revision, beforeRestore.revision + 1)
	if (legacy) assert.equal(writes.length, 1)
	else {
		assert.deepEqual(writes, [patch(trashed.revision), patch(beforeRestore.revision)])
		await expect(page.getByRole('heading', { name: /^Trash/ })).toBeFocused()
	}
	assert.equal(reads, legacy ? 1 : 0)
	await shot(page, '320-member-restored-without-leaving-trash')
	assert.deepEqual(member.errors, [])
	assert.deepEqual(owner.errors, [])
	await member.context.close()
	console.log(
		'PASS a team member used a single state restore from Trash, retained the full article, and could not purge',
	)
}
