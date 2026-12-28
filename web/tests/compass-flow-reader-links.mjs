import assert from 'node:assert/strict'

export async function readerLinks(owner, { legacy, actor, button, entry, expect, shot, visit }) {
	const { page } = owner
	const book = await owner.call('/compass/spaces', { title: 'The upland atlas' }, 'POST', 201)
	const main = await entry(owner, book, {
		kind: 'principle',
		title: 'Plan for clear weather',
		subtitle: 'An observation in late spring',
		quote: 'Mark the waterline first.',
		category: 'Upper valley',
		tags: ['trail notes', 'camp'],
		content: '<h2>A single trailhead</h2><p>Bring a sample of the soil.</p>',
	})
	const sameTag = await entry(owner, book, {
		title: 'Notes by the river',
		category: 'River',
		tags: ['trail notes'],
	})
	const sameCategory = await entry(owner, book, { title: 'Climb in the valley', category: 'Upper valley' })
	const place = `/compass/spaces/${book.id}`
	const path = `/compass/entries/${main.id}`
	const heading = page.getByRole('heading', { name: main.title, level: 1 })
	const article = page.getByRole('article', { name: main.title })
	const author = page.locator(legacy ? '.compass-reader__meta' : '.byline')
	const footer = article.locator('footer')
	const requests = []
	page.on('request', (request) => {
		if (new URL(request.url()).pathname.startsWith('/api/v2/compass')) requests.push(request.method())
	})
	await visit(page, path)
	await expect(heading).toBeVisible()
	await expect(article.getByText('An observation in late spring', { exact: true })).toBeVisible()
	await expect(article.getByText('Mark the waterline first.', { exact: true })).toBeVisible()
	await expect(article.getByText('Bring a sample of the soil.', { exact: true })).toBeVisible()
	await expect(author).not.toContainText(/\bby\b/i)
	await expect(page.getByRole('navigation', { name: 'Contents' })).toHaveCount(0)
	await expect(button(page, 'Contents')).toHaveCount(0)
	await shot(page, '1440-reader-one-heading-private')
	const back = legacy
		? page.getByRole('link', { name: `Back to ${book.title}`, exact: true })
		: button(page, 'Library')
	await back.click()
	await expect(page).toHaveURL(new RegExp(place + '$'))
	await page.goBack()
	await expect(heading).toBeVisible()

	const links = [
		['Upper valley', 'category', 'Upper valley', sameCategory.title, sameTag.title],
		['#trail notes', 'tag', 'trail notes', sameTag.title, sameCategory.title],
	]
	for (const [label, filter, value, included, excluded] of links) {
		await article.getByRole('link', { name: label, exact: true }).click()
		await expect.poll(() => new URL(page.url()).pathname).toBe(place)
		await expect.poll(() => new URL(page.url()).searchParams.get(filter)).toBe(value)
		await expect(page.getByText(included, { exact: true })).toBeVisible()
		await expect(page.getByText(excluded, { exact: true })).toHaveCount(0)
		await page.goBack()
		await expect(heading).toBeVisible()
	}
	await expect(footer).toContainText('Written')
	const history = footer.getByRole('link', { name: 'Version history', exact: true })
	await expect(history).toHaveAttribute('href', path + '/history')
	await history.click()
	await expect(page).toHaveURL(new RegExp(path + '/history$'))
	await page.goBack()
	await expect(heading).toBeVisible()
	await page.emulateMedia({ media: 'print' })
	await expect(history).toBeHidden()
	await page.emulateMedia({ media: 'screen' })
	assert.ok(requests.length && requests.every((method) => method === 'GET'))

	const member = await actor('reader', 320, 844)
	const team = await owner.call('/teams', { name: 'Upper valley observers' }, 'POST', [200, 201])
	await owner.request(`/teams/${team.id}/members`, { username: 'reader' }, 'POST', [200, 201])
	const shared = await owner.call(
		'/compass/spaces',
		{ title: 'Field handover', team_id: team.id },
		'POST',
		201,
	)
	const longBody = ['Before departure', 'Returning at dusk', 'Check the observations']
		.map((part) => `<h2>${part}</h2>` + '<p>Copy these field notes into the shared map.</p>'.repeat(22))
		.join('')
	const long = await entry(owner, shared, { title: 'A reader at the trailhead', content: longBody })
	const longPath = '/compass/entries/' + long.id
	const mobile = member.page
	const teamRequest = (url) => url.pathname === `/api/v2/teams/${team.id}`
	const release = Promise.withResolvers()
	let teamReads = 0
	async function waitForTeam(route) {
		teamReads++
		await release.promise
		await route.continue()
	}
	const paragraph = mobile.getByText('Copy these field notes into the shared map.', { exact: true }).first()
	if (!legacy) await mobile.route(teamRequest, waitForTeam, { times: 1 })
	try {
		await visit(mobile, longPath)
		await expect(mobile.getByRole('heading', { name: long.title, level: 1 })).toBeVisible()
		await expect(paragraph).toBeInViewport()
		if (!legacy) await expect.poll(() => teamReads).toBe(1)
		await shot(mobile, '320-reader-first-view')
	} finally {
		release.resolve()
	}
	const ownerName = await owner.call('/user')
	const byline = mobile.locator(legacy ? '.compass-reader__meta' : '.byline')
	await expect(byline).toContainText(ownerName.name || ownerName.username)
	const preferences = button(mobile, legacy ? 'Reading settings' : 'Reading preferences')
	await preferences.tap()
	if (legacy) {
		await button(mobile, 'Small').tap()
		await preferences.tap()
	} else {
		const dialog = mobile.getByRole('dialog', { name: 'Reading preferences' })
		await dialog.getByLabel('Size').selectOption('small')
		await button(dialog, 'Save preferences').tap()
	}
	const checkSize = async () => {
		if (legacy) await expect(mobile.locator('.compass-reader__body')).toHaveClass(/compass-prose--small/)
		else await expect(mobile.getByRole('article', { name: long.title })).toHaveAttribute('data-size', 'small')
	}
	await checkSize()
	await mobile.reload()
	await checkSize()
	await expect(paragraph).toBeInViewport()
	assert.ok(
		await mobile
			.getByRole('article', { name: long.title })
			.evaluate((el) => el.scrollWidth <= el.clientWidth + 1),
	)
	const before = (await paragraph.boundingBox()).y
	const cdp = await member.context.newCDPSession(mobile)
	await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: 165, y: 680 }] })
	for (const y of [620, 550, 470, 370, 290])
		await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: 165, y }] })
	await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
	await expect.poll(async () => (await paragraph.boundingBox()).y).toBeLessThan(before - 140)
	await cdp.detach()
	assert.equal(await mobile.evaluate(() => matchMedia('(pointer: coarse)').matches), true)
	await shot(mobile, '320-reader-scrolled-by-touch')
	assert.deepEqual(member.errors, [])
	assert.deepEqual(owner.errors, [])
	await member.context.close()
	console.log(
		'category and tag open filtered results, browser back restores the article and touch scrolls the long read',
	)
}

export async function readerDeleteRace(
	owner,
	{ legacy, actor, button, entry, expect, shot, visit, decoded },
) {
	const member = await actor('reader', 320, 844)
	const team = await owner.call('/teams', { name: 'Field record custodians' }, 'POST', [200, 201])
	const roster = `/teams/${team.id}/members`
	await owner.request(roster, { username: 'reader' }, 'POST', [200, 201])
	assert.equal((await owner.call(roster + '/reader/admin', {}, 'POST')).admin, true)
	const space = await owner.call(
		'/compass/spaces',
		{ title: 'The shared trail archive', team_id: team.id },
		'POST',
		201,
	)
	const image = await owner.upload(undefined, 'retained-trail.png')
	const initial = await entry(owner, space, {
		title: 'An older trail record',
		content: `<p>Old route notes.</p><img data-compass-image="${image}" alt="The trail">`,
	})
	const path = `/compass/entries/${initial.id}`
	const trashed = await owner.call(path, { ...initial, state: 'trashed' }, 'PUT')
	const { page, context } = member
	const attempts = []
	page.on('request', (request) => {
		const url = new URL(request.url())
		if (url.pathname === '/api/v2' + path && request.method() === 'DELETE')
			attempts.push(url.searchParams.get('revision'))
	})
	const state = page.locator(legacy ? '.compass-state-banner' : '.state-note')
	const confirmation = page.getByRole('dialog', {
		name: legacy ? 'Delete permanently' : 'Delete entry and history forever?',
	})
	async function authorize(title) {
		await button(state, 'Delete permanently').tap()
		if (legacy) await confirmation.getByLabel('I understand this cannot be undone').check()
		else await confirmation.getByRole('textbox', { name: 'Type the full title' }).fill(title)
	}
	await visit(page, path)
	await expect(page.getByRole('heading', { name: trashed.title, level: 1 })).toBeVisible()
	await authorize(trashed.title)
	const restored = await owner.call(path, { ...trashed, state: 'active' }, 'PUT')
	const latest = await owner.call(path, { ...restored, title: 'A new trail record', state: 'trashed' }, 'PUT')
	assert.equal(latest.revision, trashed.revision + 2)
	const deletion = page.waitForResponse(
		(response) =>
			new URL(response.url()).pathname === '/api/v2' + path && response.request().method() === 'DELETE',
	)
	await button(confirmation, legacy ? 'Delete forever' : 'Confirm').tap()
	assert.equal((await deletion).status(), 409)
	if (legacy) await visit(page, path)
	else await expect(page.getByRole('alert').filter({ hasText: 'This item changed.' })).toBeVisible()
	await expect(page.getByRole('heading', { name: latest.title, level: 1 })).toBeVisible()
	await expect(confirmation).toHaveCount(0)
	await decoded(page.getByAltText('The trail', { exact: true }))
	assert.deepEqual(attempts, [String(trashed.revision)])
	assert.equal((await owner.call(path)).revision, latest.revision)
	assert.equal((await owner.call(path + '/revisions/' + initial.revision)).revision, initial.revision)
	await authorize(latest.title)
	await page.keyboard.press('Escape')
	await expect(confirmation).toHaveCount(0)
	assert.deepEqual(attempts, [String(trashed.revision)])
	await shot(page, '320-reader-stale-delete-rejected')
	assert.deepEqual(member.errors, [])
	await context.close()
	console.log(
		'the second administrator protected the later revision, history and image from a stale deletion, with no replay',
	)
}
