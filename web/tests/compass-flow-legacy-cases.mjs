import assert from 'node:assert/strict'
import { compassCreateRequest } from './compass-flow-create-receipt.mjs'

export async function readerContinuity(owner, { legacy, actor, button, entry, expect, shot, visit }) {
	const { page } = owner
	await page.setViewportSize({ width: 320, height: 844 })
	const space = await owner.call('/compass/spaces', { title: 'Winter ledger' }, 'POST', 201)
	const body = '<p>The lamps stay lit while the ice melts.</p>'
	const row = await entry(owner, space, { title: 'Lantern watch', content: body })
	const path = '/compass/entries/' + row.id
	const endpoint = (url) => url.pathname === '/api/v2' + path
	const attempted = { reads: 0, writes: 0 }
	let fault = true
	await page.route(endpoint, async (route) => {
		const method = route.request().method()
		if (method === 'PUT') {
			attempted.writes++
			const response = await route.fetch({ maxRetries: 0 })
			assert.equal(response.status(), 200)
			fault = attempted.writes === 1
			await route.fulfill({ response })
		} else if (method === 'GET') {
			attempted.reads++
			const response = await route.fetch()
			assert.equal(response.status(), 200)
			await route.fulfill(
				fault ? { response, status: 503, json: { code: 0, message: 'Synthetic read outage' } } : { response },
			)
		} else {
			await route.continue()
		}
	})
	const reading = page.getByText('The lamps stay lit while the ice melts.', { exact: true })
	const retry = page.getByRole('button', { name: /Retry/ })
	const title = page.getByRole('heading', { name: row.title, level: 1 })
	const pin = button(page, legacy ? 'Guiding light' : 'Pin entry')
	await visit(page, path)
	await expect(retry).toBeVisible()
	await expect(
		page.getByRole('heading', { level: 1, name: /couldn.t be loaded|could not load/i }),
	).toBeVisible()
	await expect(reading).toHaveCount(0)
	assert.equal(attempted.writes, 0)
	await shot(page, '320-reader-first-load-failed')
	fault = false
	await retry.tap()
	await expect(title).toBeVisible()
	await expect(reading).toBeVisible()
	await pin.tap()
	await expect(pin).toHaveAttribute('aria-pressed', 'true')
	await expect(retry).toBeVisible()
	await expect(reading).toBeVisible()
	const pinned = await owner.call(path)
	assert.equal(pinned.pinned, true)
	assert.equal(pinned.revision, row.revision + 1)
	assert.equal(pinned.content, body)
	await shot(page, '320-reader-pinned-refresh-failed')
	fault = false
	await retry.tap()
	await expect(retry).toHaveCount(0)
	assert.equal(attempted.writes, 1)
	await page.reload()
	await expect(pin).toHaveAttribute('aria-pressed', 'true')
	await pin.tap()
	await expect(pin).toHaveAttribute('aria-pressed', 'false')
	const cleared = await owner.call(path)
	assert.equal(cleared.pinned, false)
	assert.equal(cleared.revision, pinned.revision + 1)
	assert.equal(cleared.content, body)
	assert.equal(attempted.writes, 2)
	console.log('Reader cold retry and pinned background retry with real PUTs', attempted)

	const other = await actor('reader', 320, 844)
	const messages = []
	for (const target of [path, '/compass/entries/987654', path + '/history']) {
		await other.request(
			target.endsWith('/history') ? path + '/revisions' : target,
			undefined,
			'GET',
			[403, 404],
		)
		await visit(other.page, target)
		const unavailable = other.page.getByText(/unavailable to this account|doesn.t exist or isn.t shared/i)
		await expect(unavailable).toBeVisible()
		await expect(other.page.getByText(row.title, { exact: true })).toHaveCount(0)
		await expect(
			other.page.getByText('The lamps stay lit while the ice melts.', { exact: true }),
		).toHaveCount(0)
		messages.push(await unavailable.textContent())
	}
	assert.equal(new Set(messages).size, 1)
	// Denials and absent entries use the same rendered state, without a futile retry or stale author controls.
	await expect(other.page.getByRole('button', { name: 'Retry', exact: true })).toHaveCount(0)
	console.log('Private, missing and private history share one denial and omit Retry')

	await shot(other.page, '320-reader-account-denied')
	assert.deepEqual(other.errors, [])
	assert.deepEqual(owner.errors, [])
	await other.context.close()
}

export async function historyNavigation(owner, { legacy, actor, button, entry, expect, shot, visit }) {
	const { page: mobile, note } = owner
	let page = mobile
	const space = await owner.call('/compass/spaces', { title: 'Cliff notes' }, 'POST', 201)
	const long = 'a-very-long-path-segment-'.repeat(12)
	const body = '<p>An old path: ' + long + '</p>'
	const row = await entry(owner, space, { title: 'First survey of the cliff', content: body, pinned: true })
	const path = '/compass/entries/' + row.id
	const history = path + '/history'
	const newer = await owner.call(path, { ...row, title: 'The northern cliff' }, 'PUT')
	const list = () => page.getByRole('region', { name: 'Saved versions', exact: true })
	const detail = (revision) => page.getByRole('region', { name: 'Version ' + revision, exact: true })
	const restore = () => button(page, legacy ? 'Restore this version' : 'Restore version')
	const url = (suffix = '') => new RegExp(history + suffix + '$')

	note('Open history list')
	await visit(page, history)
	await expect(list().getByRole('link')).toHaveCount(2)
	await expect(detail(1)).toBeHidden()
	await shot(page, '390-history-list')
	note('Select old version')
	await list()
		.getByRole('link', { name: /First survey of the cliff/ })
		.tap()
	await expect(page).toHaveURL(url('\\?revision=1'))
	await expect(detail(1).getByText(/An old path/)).toBeVisible()
	await expect(list()).toBeHidden()
	await expect(detail(1).getByRole('heading', { name: 'Version 1', exact: true })).toBeFocused()
	await shot(page, '390-history-old-revision')
	note('Open list in app')
	await page.getByRole('link', { name: 'Back to the list', exact: true }).tap()
	await expect(page).toHaveURL(url())
	await expect(list().getByRole('heading', { name: 'Saved versions' })).toBeFocused()
	note('Use browser Back')
	await page.goBack()
	await expect(page).toHaveURL(url('\\?revision=1'))
	await expect(detail(1)).toBeVisible()

	const transition = process.env.COMPASS_HISTORY_TRANSITION ?? 'rapid'
	const desktop = transition === 'desktop' ? await actor(owner.username, 1440, 900, false) : owner
	page = desktop.page
	const back = page.getByRole('link', { name: 'Back to the list', exact: true })
	const timeOrigin = transition === 'same-document' ? await page.evaluate(() => performance.timeOrigin) : null
	if (transition === 'same-document') await back.focus()
	if (transition === 'rapid' || transition === 'same-document') {
		note('Resize the active document to desktop')
		await page.setViewportSize({ width: 1440, height: 900 })
	}
	if (transition === 'same-document') {
		const heading = detail(1).getByRole('heading', { name: 'Version 1', exact: true })
		await expect(heading).toBeFocused()
		note('Select another revision in the resized document')
		const current = list().getByRole('link', { name: /Current/ })
		await current.focus()
		await page.keyboard.press('Enter')
		await expect(page).toHaveURL(url('\\?revision=2'))
		await expect(detail(2)).toBeVisible()
		await page.goBack()
		await expect(page).toHaveURL(url('\\?revision=1'))
		await expect(detail(1)).toBeVisible()
		await current.focus()
		await page.setViewportSize({ width: 390, height: 844 })
		await expect(list()).toBeHidden()
		await expect(heading).toBeFocused()
		await page.keyboard.press('Shift+Tab')
		await expect(back).toBeFocused()
		for (const width of [1440, 390, 1440]) await page.setViewportSize({ width, height: 844 })
		await expect(list()).toBeVisible()
		await expect(heading).toBeFocused()
		assert.equal(await page.evaluate(() => performance.timeOrigin), timeOrigin)
		await shot(page, '1440-history-resize-focus')
	}
	if (transition === 'cold-list') {
		note('Open a revision directly on mobile and finish the hidden list read')
		const indexPath = '/api/v2' + path + '/revisions'
		const indexRead = (request) => request.method() === 'GET' && new URL(request.url()).pathname === indexPath
		let listReads = 0
		const countIndex = (request) => {
			if (indexRead(request)) listReads++
		}
		page.on('request', countIndex)
		const listReceipt = page.waitForResponse((response) => indexRead(response.request()))
		await visit(page, history + '?revision=1')
		const loaded = await listReceipt
		assert.equal(loaded.status(), 200)
		assert.equal((await loaded.json()).items.length, 2)
		await expect(detail(1).getByText(/An old path/)).toBeVisible()
		await expect(list()).toBeHidden()
		await page.evaluate(
			() => new Promise((ready) => requestAnimationFrame(() => requestAnimationFrame(ready))),
		)
		await page.setViewportSize({ width: 1440, height: 900 })
		await expect(list().getByRole('link')).toHaveCount(2)
		assert.equal(listReads, 1, 'show the already loaded history without another list read')
		page.off('request', countIndex)
	}
	await owner.request(path + '/revisions/99', undefined, 'GET', 404)
	note('Open missing revision')
	await visit(page, history + '?revision=99')
	await expect(detail(99).getByText(/doesn.t exist|does not exist/i)).toBeVisible()
	await expect(list().getByRole('link', { name: /Current/ })).toHaveCount(1)
	await expect(restore()).toHaveCount(0)
	await shot(page, '1440-history-missing-revision')

	const archived = await owner.call(path, { ...newer, state: 'archived' }, 'PUT')
	note('Open archived revision')
	await visit(page, history + '?revision=1')
	await restore().click()
	const receipt = page.waitForResponse(
		(response) =>
			response.url().endsWith(path + '/revisions/1/restore') && response.request().method() === 'POST',
	)
	note('Confirm archive restore')
	await button(page.getByRole('dialog'), legacy ? 'Restore version 1' : 'Confirm restore').click()
	assert.equal((await receipt).status(), 200)
	const restored = await owner.call(path)
	assert.equal(restored.state, 'archived')
	assert.equal(restored.pinned, archived.pinned)
	assert.equal(restored.title, row.title)
	assert.equal(restored.content, body)
	assert.equal(restored.revision, archived.revision + 1)
	const trash = await owner.call(path, { ...restored, state: 'trashed' }, 'PUT')
	note('Reopen revision after trashing')
	await visit(page, history + '?revision=1')
	await expect(detail(1).getByText('Restore the entry from the trash first.')).toBeVisible()
	await expect(restore()).toHaveCount(0)
	await shot(page, '1440-history-trashed')
	assert.equal((await owner.call(path)).revision, trash.revision)
	assert.deepEqual(owner.errors, [])
	if (desktop !== owner) {
		assert.deepEqual(desktop.errors, [])
		await desktop.context.close()
	}
	console.log('History tap, focus, back, real missing revision, archived restore, and blocked trash restore')
}

export async function libraryNavigation(owner, { legacy, actor, button, entry, expect, shot, visit }) {
	const { page } = owner
	await page.setViewportSize({ width: 320, height: 844 })
	const hidden = await actor('reader', 320, 844)
	const now = () => new URL(page.url())
	const spaces = '/compass/spaces'
	const quick = (p) => button(p, legacy ? 'Create my private Compass' : 'Start a private space')
	const names = ['principle', 'vision', 'action', 'memory', 'note']
	assert.deepEqual((await owner.call(spaces)).items, [])
	await visit(page, '/compass')
	await expect(quick(page)).toBeVisible()
	const disclosure = page.getByText(/without end-to-end encryption/i)
	await expect(disclosure).toBeVisible()
	await shot(page, '320-compass-welcome')
	let creates = 0
	page.on('request', (request) => {
		if (request.method() === 'POST' && new URL(request.url()).pathname === '/api/v2' + spaces) creates++
	})
	const created = page.waitForResponse(
		(response) => response.url().endsWith('/api/v2' + spaces) && response.request().method() === 'POST',
	)
	await quick(page).tap()
	const receipt = await created
	assert.equal(receipt.status(), 201)
	const personal = await receipt.json()
	const place = spaces + '/' + personal.id
	await expect(page).toHaveURL(new RegExp(place + '$'))
	assert.equal(personal.team_id, 0)
	assert.equal(personal.theme, 'aurora')
	assert.equal((await owner.call(spaces)).items.length, 1)
	await expect(page.getByRole('heading', { name: personal.title, level: 1 })).toBeVisible()
	for (const kind of names) {
		const link = page.locator('a[href="' + place + '/write?kind=' + kind + '"]')
		await expect(link).toBeVisible()
	}
	await shot(page, '320-compass-empty-library')
	await visit(page, '/compass')
	await expect(page).toHaveURL(new RegExp(place + '$'))
	assert.equal(creates, 1)

	const team = await owner.call('/teams', { name: 'Moonlit coast' }, 'POST', [200, 201])
	await owner.request('/teams/' + team.id + '/members', { username: 'reader' }, 'POST', [200, 201])
	const shared = await owner.call(spaces, { title: 'The shore team ledger', team_id: team.id }, 'POST', 201)
	const teamPath = spaces + '/' + shared.id
	const fresh = await actor('mapper', 320, 844, false)
	await visit(fresh.page, '/compass')
	await expect(fresh.page).toHaveURL(new RegExp(place + '$'))
	assert.deepEqual(fresh.errors, [])
	await fresh.context.close()

	await page.reload()
	await expect(page.getByRole('heading', { name: personal.title, level: 1 })).toBeVisible()
	await button(page, legacy ? 'Switch space' : personal.title).tap()
	const switcher = legacy
		? page.locator('.compass-switcher__menu').getByRole('link', { name: new RegExp(shared.title) })
		: page.getByRole('dialog', { name: 'My spaces' }).getByRole('button', { name: new RegExp(shared.title) })
	await switcher.tap()
	await expect(page).toHaveURL(new RegExp(teamPath + '$'))
	await expect(page.getByRole('heading', { name: shared.title, level: 1 })).toBeVisible()
	await visit(page, '/compass')
	await expect(page).toHaveURL(new RegExp(teamPath + '$'))
	await visit(hidden.page, '/compass')
	await expect(hidden.page).toHaveURL(new RegExp(teamPath + '$'))
	await visit(hidden.page, place)
	const denied = hidden.page.getByText(
		/this space (is not|isn.t) available|unavailable to this account|you can no longer see it/i,
	)
	await expect(denied).toBeVisible()
	const deniedText = await denied.textContent()
	await expect(hidden.page.getByRole('heading', { level: 1, name: personal.title })).toHaveCount(0)
	await visit(hidden.page, spaces + '/987654')
	await expect(denied).toHaveText(deniedText)
	assert.deepEqual(hidden.errors, [])
	await hidden.context.close()

	const first = await entry(owner, shared, {
		title: 'Amber and the lighthouse',
		quote: 'The epigraph takes priority.',
		subtitle: 'Secondary line',
		category: 'Coast',
		tags: ['night'],
		pinned: true,
	})
	const second = await entry(owner, shared, {
		title: 'Birch at the gate',
		subtitle: 'A weathered subtitle',
		pinned: true,
	})
	const third = await entry(owner, shared, {
		title: 'Cedar after dark',
		content: '<p>The body introduces the cedar.</p>',
		pinned: true,
	})
	const unpinned = await entry(owner, shared, { title: 'Dunes in late winter' })
	await visit(page, teamPath)
	const lights = page.getByRole('region', { name: 'Guiding lights' })
	const titles = page.locator(legacy ? '.compass-entry-row__title' : '.archive .body strong')
	await expect(titles).toHaveText([third.title, second.title, first.title, unpinned.title])
	for (const [row, line] of [
		[first, 'The epigraph takes priority.'],
		[second, 'A weathered subtitle'],
		[third, 'The body introduces the cedar.'],
	]) {
		await expect(lights.locator('a[href$="/compass/entries/' + row.id + '"]')).toContainText(line)
	}
	await lights.getByRole('link', { name: new RegExp(first.title) }).tap()
	await expect(page).toHaveURL(new RegExp('/compass/entries/' + first.id + '$'))
	await page.getByRole('link', { name: '#night', exact: true }).tap()
	await expect.poll(() => now().searchParams.get('tag')).toBe('night')
	await expect(titles).toHaveText([first.title])
	await page.goBack()
	await expect(page.getByRole('heading', { name: first.title, level: 1 })).toBeVisible()
	await page.getByRole('link', { name: 'Coast', exact: true }).tap()
	await expect.poll(() => now().searchParams.get('category')).toBe('Coast')
	await expect(titles).toHaveText([first.title])
	await visit(page, teamPath)
	if (legacy) await page.getByRole('combobox', { name: 'Sort', exact: true }).selectOption('title')
	else {
		await button(page, 'Filters').tap()
		const filters = page.getByRole('dialog', { name: 'Filters and order' })
		await filters.getByRole('combobox', { name: /^Order\b/ }).selectOption('title')
		await button(filters, 'Apply').tap()
	}
	await expect.poll(() => now().searchParams.get('sort')).toBe('title')
	await expect(titles).toHaveText([first.title, second.title, third.title, unpinned.title])
	await page.reload()
	await expect(titles).toHaveText([first.title, second.title, third.title, unpinned.title])
	await shot(page, '320-compass-library-order')
	if (!legacy) {
		const visitor = await actor('visitor', 320, 844)
		let attempts = 0
		await visitor.page.route(
			(url) => url.pathname === '/api/v2' + spaces,
			async (route) => {
				if (route.request().method() !== 'POST') return route.continue()
				attempts++
				const saved = await route.fetch({ maxRetries: 0 })
				assert.equal(saved.status(), 201)
				await route.abort('failed')
			},
		)
		await visit(visitor.page, '/compass')
		await quick(visitor.page).tap()
		await expect(quick(visitor.page)).toBeDisabled()
		const refresh = button(visitor.page, 'Refresh spaces')
		await expect(refresh).toBeVisible()
		assert.equal((await visitor.call(spaces)).items.length, 1)
		await shot(visitor.page, '320-compass-create-receipt-lost')
		await refresh.tap()
		await expect(quick(visitor.page)).toHaveCount(0)
		await expect(visitor.page).toHaveURL(new RegExp(spaces + '/[0-9]+$'))
		assert.equal((await visitor.call(spaces)).items.length, 1)
		assert.equal(attempts, 1)
		assert.deepEqual(visitor.errors, [])
		await visitor.context.close()
	}
	assert.deepEqual(owner.errors, [])
	console.log(
		'Quick private create once; independent account; guide excerpts; deep links and persisted sorting',
	)
}

export async function teamContribution(owner, { legacy, actor, button, expect, shot, visit }) {
	const member = await actor('reader', 320, 844)
	const { page } = member
	const team = await owner.call('/teams', { name: 'Shift observers' }, 'POST', [200, 201])
	await owner.request('/teams/' + team.id + '/members', { username: 'reader' }, 'POST', [200, 201])
	const space = await owner.call(
		'/compass/spaces',
		{ title: 'The shared watchbook', team_id: team.id },
		'POST',
		201,
	)
	const place = '/compass/spaces/' + space.id
	assert.equal((await member.call(place)).max_permission, 1)
	await visit(page, place)
	await expect(
		page.getByRole(legacy ? 'link' : 'button', { name: 'Space settings', exact: true }),
	).toHaveCount(0)
	await page.getByRole(legacy ? 'link' : 'button', { name: 'Write', exact: true }).tap()

	const title = 'The night handover'
	const body = 'Log the low water mark before handing over.'
	const writer = page.getByRole('textbox', { name: legacy ? 'Title' : 'Entry title', exact: true })
	await writer.tap()
	await writer.fill(title)
	const prose = page.locator('.ProseMirror[contenteditable="true"]').last()
	await prose.tap()
	await prose.fill(body)
	const response = page.waitForResponse((reply) =>
		compassCreateRequest(reply.request(), '/api/v2' + place + '/entries', legacy),
	)
	await (legacy ? page.locator('.compass-desk__save') : button(page, 'Save')).tap()
	const saved = await response
	assert.equal(saved.status(), 201)
	const row = await saved.json()
	const path = '/compass/entries/' + row.id
	await expect(page).toHaveURL(new RegExp(path + '/edit$'))
	await shot(page, '320-compass-member-written')
	const byMember = await owner.call(path)
	assert.equal(byMember.title, title)
	assert.match(byMember.content, new RegExp(body))
	const byOwner = await owner.call(path, { ...byMember, subtitle: 'Reviewed before sunrise' }, 'PUT')
	assert.notEqual(byOwner.updated_by_id, byMember.updated_by_id)

	await visit(page, path)
	const byline = page.locator(legacy ? '.compass-reader__meta' : '.byline')
	const actions = button(page, legacy ? 'More actions' : 'Entry actions')
	const state = page.locator(legacy ? '.compass-state-banner' : '.state-note')
	const ownerName = await owner.call('/user')
	await expect(byline).toContainText(legacy ? /by (mapper|member #)/ : ownerName.name || ownerName.username)
	await expect(page.getByText('Reviewed before sunrise', { exact: true })).toBeVisible()
	await actions.tap()
	await button(page, legacy ? 'Move to the trash' : 'Move to trash').tap()
	await button(page.getByRole('dialog'), legacy ? 'Do it!' : 'Confirm').tap()
	await expect(state).toContainText('In the trash')
	await expect(byline).toContainText(legacy ? 'by you' : 'By you')
	const trashed = await owner.call(path)
	assert.equal(trashed.state, 'trashed')
	assert.equal(trashed.updated_by_id, byMember.updated_by_id)
	await expect(button(page, 'Delete permanently')).toHaveCount(0)
	await member.request(path + '?revision=' + trashed.revision, undefined, 'DELETE', 403)
	await shot(page, '320-compass-member-trash')
	await visit(owner.page, path)
	await expect(button(owner.page, 'Delete permanently')).toBeVisible()

	await button(state, legacy ? 'Restore' : 'Restore to library').tap()
	await expect(state).toHaveCount(0)
	const restored = await owner.call(path)
	assert.equal(restored.state, 'active')
	assert.equal(restored.content, byMember.content)
	assert.equal(restored.revision, trashed.revision + 1)

	await owner.request('/teams/' + team.id + '/members/reader', undefined, 'DELETE', [200, 204])
	await visit(page, path + '/edit')
	await expect(writer).toHaveCount(0)
	await expect(page.getByText(title, { exact: true })).toHaveCount(0)
	await member.request(path, undefined, 'GET', [403, 404])
	await owner.request('/teams/' + team.id + '/members', { username: 'reader' }, 'POST', [200, 201])
	await visit(page, place)
	await expect(page.getByRole('heading', { name: space.title, level: 1 })).toBeVisible()
	await visit(page, path + '/edit')
	await expect(writer).toHaveValue(title)
	assert.deepEqual(member.errors, [])
	assert.deepEqual(owner.errors, [])
	await member.context.close()
	console.log(
		'Member saved, manager reviewed, member trashed and restored; server refused member purge; revoke and regrant reflected',
	)
}

export async function writerTouch(owner, { legacy, button, entry, expect, shot, visit, decoded }) {
	const { page } = owner
	await page.setViewportSize({ width: 320, height: 660 })
	const space = await owner.call('/compass/spaces', { title: 'Shoreline survey' }, 'POST', 201)
	const content = '<p>Rock, sand and several layers of mud.</p>'
	const row = await entry(owner, space, {
		title: 'Notes for the next fieldworker',
		content,
		pinned: true,
		state: 'archived',
	})
	const place = '/compass/spaces/' + space.id
	const path = '/compass/entries/' + row.id
	const writePath = path + '/edit'
	const save = legacy ? page.locator('.compass-desk__save') : button(page, 'Save')
	const draftTitle = page.getByRole('textbox', { name: legacy ? 'Title' : 'Entry title', exact: true })
	const field = page.getByLabel('Category', { exact: true })
	const expander = legacy
		? page.locator('details.compass-desk__aside summary')
		: button(page, 'Entry details')
	const prose = page.locator('.ProseMirror[contenteditable="true"]').last()
	const actualTitle = row.title + ' in winter'
	await visit(page, writePath)
	await expect(draftTitle).toHaveValue(row.title)
	const details = page.locator('details.compass-desk__aside')
	if (legacy && (await details.evaluate((node) => node.open))) await expander.click()
	await expect(field).toBeHidden()
	await draftTitle.tap()
	await draftTitle.fill(actualTitle)
	await (legacy ? expander.click() : expander.tap())
	await field.tap()
	await field.fill('m'.repeat(85))
	const writes = []
	page.on('request', (request) => {
		if (request.method() === 'PUT' && new URL(request.url()).pathname === '/api/v2' + path)
			writes.push(request.method())
	})
	await (legacy ? expander.click() : expander.tap())
	await expect(field).toBeHidden()
	await save.tap()
	await expect(field).toBeFocused()
	await expect(field).toHaveAttribute('aria-invalid', 'true')
	await expect(page.getByText('5 characters over the limit of 80.', { exact: true })).toBeVisible()
	await shot(page, '320-writer-details-error')
	assert.equal(writes.length, 0)
	await field.fill('Winter survey')

	await prose.locator('p').first().tap()
	await expect(prose).toBeFocused()
	await page.keyboard.press('End')
	await page.keyboard.insertText(' Mark each layer before taking its photo.')
	const changed = page.waitForResponse(
		(response) => response.url().endsWith(path) && response.request().method() === 'PUT',
	)
	await save.tap()
	assert.equal((await changed).status(), 200)
	await expect(page).toHaveURL(new RegExp(writePath + '$'))
	const server = await owner.call(path)
	assert.equal(server.state, 'archived')
	assert.equal(server.pinned, true)
	assert.equal(server.title, actualTitle)
	assert.equal(server.category, 'Winter survey')
	assert.match(server.content, /Mark each layer before taking its photo/)

	const sample = await page.evaluate(() => {
		const canvas = document.createElement('canvas')
		canvas.width = 48
		canvas.height = 32
		const brush = canvas.getContext('2d')
		brush.fillStyle = '#276b8c'
		brush.fillRect(0, 0, canvas.width, canvas.height)
		return canvas.toDataURL('image/png').split(',')[1]
	})
	const intake = page.locator(
		legacy ? '.compass-desk__media input[type=file]' : '.cs-writing input[type=file]',
	)
	await intake.setInputFiles({
		name: 'winter-layers.png',
		mimeType: 'image/png',
		buffer: Buffer.from(sample, 'base64'),
	})
	const upload = page.getByRole('dialog', {
		name: legacy ? 'Choose how to upload images' : 'Upload to Drive',
	})
	const held = Promise.withResolvers()
	const release = Promise.withResolvers()
	await page.route(
		(url) => url.pathname === '/api/v2/drive/files',
		async (route) => {
			if (route.request().method() !== 'POST') return route.continue()
			held.resolve()
			await release.promise
			await route.continue()
		},
	)
	try {
		await button(upload, legacy ? 'Upload images' : 'Start upload').tap()
		await Promise.race([
			held.promise,
			page.waitForTimeout(10000).then(() => assert.fail('upload never started')),
		])
		if (legacy) {
			await expect(page.getByRole('status').filter({ hasText: 'Images still uploading' })).toBeVisible()
			await page.getByRole('link', { name: 'Back to the entry', exact: true }).tap()
			const confirmation = page.getByRole('dialog', { name: 'Leave while images upload?' })
			await expect(confirmation).toBeVisible()
			await button(confirmation, 'Keep editing').tap()
		} else {
			await expect(upload.getByRole('status')).toContainText(/Uploading|Waiting for server/)
			await expect(save).toBeDisabled()
			await page.keyboard.press('Escape')
			await expect(upload).toBeVisible()
		}
		await expect(page).toHaveURL(new RegExp(writePath + '$'))
		assert.equal((await owner.call(path)).revision, server.revision)
		await shot(page, '320-writer-image-pending')
	} finally {
		release.resolve()
	}
	if (!legacy) {
		await expect(upload.getByRole('status')).toContainText('Uploaded 1 / 1')
		await button(upload, 'Done').tap()
	}
	await expect(upload).toBeHidden()
	await decoded(page.locator('.ProseMirror img'))
	const imageSaved = page.waitForResponse(
		(response) => response.url().endsWith(path) && response.request().method() === 'PUT',
	)
	await save.tap()
	assert.equal((await imageSaved).status(), 200)
	const saved = await owner.call(path)
	const photo = saved.content.match(/data-compass-image="(\d+)"/)?.[1]
	assert.ok(photo)
	assert.deepEqual(
		await (await owner.request(place + '/images/' + photo)).body(),
		Buffer.from(sample, 'base64'),
	)
	assert.deepEqual(writes, ['PUT', 'PUT'])
	await shot(page, '320-writer-saved-photo')
	assert.deepEqual(owner.errors, [])
	console.log(
		'Touch editor validation, archived/pinned edit, pending upload protection and authorized PNG persistence',
	)
}

export async function writerDetails(owner, { legacy, button, expect, shot, visit }) {
	const { page } = owner
	const space = await owner.call('/compass/spaces', { title: 'Phone notes' }, 'POST', 201)
	const path = '/compass/spaces/' + space.id
	const endpoint = '/api/v2' + path + '/entries'
	const title = page.getByRole('textbox', { name: legacy ? 'Title' : 'Entry title', exact: true })
	const category = page.getByLabel('Category', { exact: true })
	const summary = legacy ? page.locator('details.compass-desk__aside summary') : button(page, 'Entry details')
	const alert = page.getByText('5 characters over the limit of 80.', { exact: true })
	const save = legacy ? page.locator('.compass-desk__save') : button(page, 'Save')
	const body = page.locator('.ProseMirror[contenteditable="true"]').last()
	const heading = 'Walking without headphones'
	const text = 'Let the street be loud for a while.'
	const writes = []
	const creation = (message) => compassCreateRequest(message, endpoint, legacy)
	page.on('request', (request) => {
		if (creation(request)) writes.push(request.method())
	})
	const collapsed = () => expect(category).toBeHidden()
	const fits = () => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)
	await visit(page, path + '/write')
	await expect(title).toBeVisible()
	const nativeDetails = page.locator('details.compass-desk__aside')
	if (legacy && (await nativeDetails.evaluate((node) => node.open))) await summary.tap()
	await collapsed()
	await expect(
		legacy
			? page.getByRole('link', { name: 'Back to Phone notes', exact: true })
			: button(page, 'Back to library'),
	).toBeVisible()
	assert.equal(await fits(), true)
	await title.fill(heading)
	await body.fill(text)
	await summary.tap()
	await category.fill('m'.repeat(85))
	await expect(alert).toBeVisible()
	await summary.tap()
	await collapsed()
	await save.tap()
	await expect(category).toBeFocused()
	await expect(category).toHaveAttribute('aria-invalid', 'true')
	await expect(alert).toBeVisible()
	assert.deepEqual(writes, [])
	await shot(page, '390-new-writer-details-invalid')
	await category.fill('Mornings')
	const [reply] = await Promise.all([
		page.waitForResponse((response) => creation(response.request())),
		save.tap(),
	])
	assert.equal(reply.status(), 201)
	const { id } = await reply.json()
	await expect(page).toHaveURL(new RegExp('/compass/entries/' + id + '/edit$'))
	const article = await owner.call('/compass/entries/' + id)
	assert.equal(article.title, heading)
	assert.equal(article.category, 'Mornings')
	assert.ok(article.content.includes(text))
	assert.deepEqual(writes, ['POST'])
	assert.equal(await fits(), true)
	assert.deepEqual(owner.errors, [])
	await shot(page, '390-new-writer-details-saved')
	console.log('390 phone new entry: folded details, focused correction, one real POST, independent readback')
}

export async function settingsGuard(owner, { legacy, actor, button, expect, shot, visit }) {
	const { page } = owner
	const bounds = { width: 1100, height: 860 }
	await page.setViewportSize(bounds)
	const space = await owner.call('/compass/spaces', { title: 'Observatory record' }, 'POST', 201)
	const path = '/compass/spaces/' + space.id
	const settings = path + '/settings'
	const save = legacy ? button(page.locator('.compass-settings-form'), 'Save') : button(page, 'Save space')
	const motto = page.getByRole('textbox', { name: 'Motto', exact: true })
	const preface = page.locator('.ProseMirror[contenteditable="true"]').last()
	const settingsLink = page.getByRole(legacy ? 'link' : 'button', { name: 'Space settings', exact: true })
	const writes = []
	page.on('request', (request) => {
		if (request.method() === 'PUT' && new URL(request.url()).pathname === '/api/v2' + path)
			writes.push(request.method())
	})

	await visit(page, path)
	await settingsLink.click()
	await expect(page).toHaveURL(new RegExp(settings + '$'))
	await motto.fill('A small change before going back.')
	if (legacy) {
		await page.evaluate(() => history.back())
		const confirm = page.getByRole('dialog', { name: 'Leave without saving?' })
		await expect(confirm).toBeVisible()
		await button(confirm, 'Stay').click()
	} else {
		const sameDocument = await page.evaluate(() => performance.timeOrigin)
		await motto.evaluate((field) => (field.dataset.draftWitness = 'present'))
		const prompt = page.waitForEvent('dialog', { timeout: 13_000 })
		await page.evaluate(() => history.back())
		const confirm = await prompt
		assert.equal(confirm.type(), 'confirm')
		await confirm.dismiss()
		await expect(page).toHaveURL(new RegExp(settings + '$'))
		assert.equal(await page.evaluate(() => performance.timeOrigin), sameDocument)
		await expect(motto).toHaveAttribute('data-draft-witness', 'present')
	}
	await expect(page).toHaveURL(new RegExp(settings + '$'))
	await expect(motto).toHaveValue('A small change before going back.')
	const original = await owner.call(path)
	assert.equal(original.revision, space.revision)
	assert.equal(writes.length, 0)
	const backLink = page.getByRole(legacy ? 'link' : 'button', {
		name: legacy ? 'Back to the space' : 'Back',
		exact: true,
	})
	if (legacy) {
		await backLink.click()
		const confirm = page.getByRole('dialog', { name: 'Leave without saving?' })
		await expect(confirm).toBeVisible()
		await button(confirm, 'Discard and leave').click()
	} else {
		const prompt = page.waitForEvent('dialog', { timeout: 13_000 })
		const navigating = backLink.click()
		const confirm = await prompt
		assert.equal(confirm.type(), 'confirm')
		await confirm.accept()
		await navigating
	}
	await expect(page).toHaveURL(new RegExp(path + '$'))
	await expect(page.getByRole('heading', { name: space.title, level: 1 })).toBeVisible()
	await shot(page, '1100-settings-discard-return-to-space')
	const discarded = await owner.call(path)
	assert.equal(discarded.revision, original.revision)
	assert.equal(discarded.motto, original.motto)
	assert.equal(writes.length, 0)
	await settingsLink.click()
	await expect(motto).toHaveValue(original.motto ?? '')
	await motto.fill('A small change before going back.')

	// These characters are three UTF-8 bytes each, so the visual character count is below the byte cap.
	await preface.fill('海'.repeat(22_000))
	await expect(page.getByText(/at most 64 KB|preface up to 64 KiB/i)).toBeVisible()
	await page.keyboard.press('Control+s')
	assert.equal(writes.length, 0)
	await shot(page, '1100-settings-preface-byte-cap')
	await preface.fill('A revised preface short enough to store.')
	const response = page.waitForResponse((r) => r.url().endsWith(path) && r.request().method() === 'PUT')
	if (legacy) await save.click()
	else await page.keyboard.press('Control+s')
	assert.equal((await response).status(), 200)
	const saved = await owner.call(path)
	assert.equal(saved.motto, 'A small change before going back.')
	assert.match(saved.introduction, /A revised preface short enough to store/)
	assert.equal(saved.revision, space.revision + 1)
	assert.deepEqual(writes, ['PUT'])

	const stranger = await actor('reader', 390, 844)
	await visit(stranger.page, settings)
	const noAccess = stranger.page.getByText(
		/this space (is not|isn.t) available|unavailable to this account|you can no longer see it/i,
	)
	await expect(noAccess).toBeVisible()
	const message = await noAccess.textContent()
	await expect(stranger.page.getByRole('button', { name: 'Retry', exact: true })).toHaveCount(0)
	await visit(stranger.page, '/compass/spaces/999999/settings')
	await expect(noAccess).toHaveText(message)
	await expect(stranger.page.getByText(space.title, { exact: true })).toHaveCount(0)
	await stranger.context.close()

	const endpoint = (url) => url.pathname === '/api/v2' + path
	await page.route(endpoint, async (route) => {
		const response = await route.fetch()
		await route.fulfill({ response, status: 503, json: { code: 0, message: 'Temporary read outage' } })
	})
	await visit(page, settings)
	await expect(button(page, 'Retry')).toBeVisible()
	await page.unroute(endpoint)
	await button(page, 'Retry').click()
	await expect(motto).toHaveValue(saved.motto)
	await motto.click()
	await page.keyboard.insertText(' Not committed.')
	const unload = page.waitForEvent('dialog', { timeout: 13_000 })
	await page.close({ runBeforeUnload: true })
	const confirm = await unload
	assert.equal(confirm.type(), 'beforeunload')
	await confirm.accept()
	assert.equal((await owner.call(path)).revision, saved.revision)
	assert.deepEqual(owner.errors, [])
	console.log(
		'Browser Back stays and the settings back control discards without PUT; UTF-8 preface cap, save/readback, denial, 503 retry and beforeunload',
	)
}
