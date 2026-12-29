import assert from 'node:assert/strict'
import { compassCreateRequest } from './compass-flow-create-receipt.mjs'

const query = (page, key) => new URL(page.url()).searchParams.get(key)

export async function libraryJourney(owner, { legacy, expect, entry, shot, visit }) {
	const { page, context } = owner
	const space = await owner.call(
		'/compass/spaces',
		{
			title: 'The wetlands library',
			introduction: '<p>Foreword for a long collection of notes.</p>',
			theme: 'nebula',
		},
		'POST',
		201,
	)
	const path = `/compass/spaces/${space.id}`
	const lookout = await entry(owner, space, {
		title: 'A lookout for the next season',
		kind: 'vision',
		category: 'Field work',
		tags: ['marsh'],
		content: '<p>Observe the lantern by the marsh.</p>',
	})
	const journal = await entry(owner, space, { title: 'Notebook in the marsh', tags: ['marsh'] })
	const weather = await entry(owner, space, { title: 'Weather stations', category: 'Field work' })
	const rows = page.locator(legacy ? '.compass-entry-row__title' : '.archive .body strong')
	const allTitles = [weather.title, journal.title, lookout.title]
	const vision = page.getByRole('button', { name: /Visions?/i }).first()
	const every = page.getByRole('button', { name: /^(?:00\s*)?All$/, exact: true }).first()
	const results = page.locator(legacy ? '.compass-library__results' : '#compass-results')
	const probes = []
	for (const [width, height] of [
		[320, 844],
		[1366, 880],
	]) {
		await page.setViewportSize({ width, height })
		await visit(page, path)
		await expect(rows).toHaveText(allTitles)
		await every.hover()
		let release
		const hold = new Promise((resolve) => (release = resolve))
		const filter = (url) =>
			url.pathname === `/api/v2${path}/entries` && url.searchParams.get('kind') === 'vision'
		let reads = 0
		const intercept = async (route) => {
			reads++
			await hold
			await route.continue().catch(() => {})
		}
		await page.route(filter, intercept)
		try {
			await vision.click()
			await expect.poll(() => query(page, 'kind')).toBe('vision')
			await expect.poll(() => reads).toBeGreaterThan(0)
			const held = await rows.allTextContents()
			const busy = (await results.count()) ? await results.getAttribute('aria-busy') : null
			console.log('library held filter', width, 'retained rows', held.length, 'marked busy', busy === 'true')
			probes.push({ width, held, busy })
			await shot(page, `${width}-library-filter-held`)
		} finally {
			release()
			await page.unroute(filter, intercept)
		}
		await expect(rows).toHaveText([lookout.title])
		assert.equal(reads, 1)
		await shot(page, `${width}-library-filter-complete`)
	}
	await visit(page, `${path}?page=4`)
	const hasClampedPage = await expect
		.poll(() => query(page, 'page'), { timeout: 3500 })
		.toBe(null)
		.then(
			() => true,
			() => false,
		)
	console.log('library out-of-range corrected', hasClampedPage)
	if (hasClampedPage) await expect(rows).toHaveText(allTitles)
	await visit(page, `${path}?category=Field+work&tag=marsh&sort=title#compass-library`)
	await expect(rows).toHaveText([lookout.title])
	await page.reload()
	await expect(rows).toHaveText([lookout.title])
	const removal = page.getByRole('button', { name: 'Remove filter: Category: Field work', exact: true })
	const independent = (await removal.count()) === 1
	console.log('category can be removed independently', independent)
	if (independent) {
		await removal.click()
		await expect(rows).toHaveText([lookout.title, journal.title])
		assert.equal(query(page, 'category'), null)
		assert.equal(query(page, 'tag'), 'marsh')
		assert.equal(query(page, 'sort'), 'title')
	}
	await page.setViewportSize({ width: 320, height: 844 })
	await visit(page, `${path}?kind=memory`)
	await expect(rows).toHaveText([weather.title, journal.title])
	await context.setOffline(true)
	try {
		await vision.click()
		await expect.poll(() => query(page, 'kind')).toBe('vision')
		await expect(rows).toHaveText([weather.title, journal.title])
		await expect(
			page
				.getByRole('status')
				.filter({ hasText: /offline/i })
				.first(),
		).toBeVisible()
		await shot(page, '320-library-offline-category')
	} finally {
		await context.setOffline(false)
	}
	await expect(rows).toHaveText([lookout.title])
	await entry(owner, space, { title: '雨后观察日志', kind: 'vision' })
	const search = page.getByRole('searchbox', { name: legacy ? 'Search entries' : 'Search writings' })
	await search.focus()
	await search.dispatchEvent('compositionstart', { data: '' })
	await page.keyboard.insertText('雨后')
	await search.dispatchEvent('compositionupdate', { data: '雨后' })
	await page.waitForTimeout(420)
	assert.equal(query(page, 'q'), null, 'interim composition does not change the query')
	await search.dispatchEvent('compositionend', { data: '雨后' })
	await expect.poll(() => query(page, 'q')).toBe('雨后')
	await expect(rows).toHaveText(['雨后观察日志'])
	await search.press('Escape')
	await expect.poll(() => query(page, 'q')).toBe(null)
	assert.equal(query(page, 'kind'), 'vision')
	for (let index = 1; index <= 7; index++) {
		await entry(owner, space, {
			title: `Monitoring station ${index}`,
			quote: `Keep a record from station ${index}.`,
			pinned: true,
		})
	}
	await visit(page, path)
	const guides = page.getByRole('region', { name: 'Guiding lights', exact: true })
	await expect(guides.getByRole('listitem')).toHaveCount(6)
	await expect(guides.getByText('Keep a record from station 7.', { exact: true })).toBeVisible()
	await shot(page, '320-library-guiding-lights')
	await guides.getByRole('link', { name: 'See all 7 guiding lights', exact: true }).click()
	await expect.poll(() => query(page, 'pinned')).toBe('1')
	await expect(rows).toHaveCount(7)
	await expect(rows.filter({ hasText: journal.title })).toHaveCount(0)
	assert.deepEqual(owner.errors, [])
	await context.close()
	for (const { width, held, busy } of probes) {
		assert.deepEqual(held, allTitles, `${width}px retains existing results until new results arrive`)
		assert.equal(busy, 'true', `${width}px identifies the results as refreshing`)
	}
	assert.ok(hasClampedPage, 'out-of-range page is replaced with the last one')
	assert.ok(independent, 'a topic chip removes only its own filter')
}

export async function libraryRecoveryJourney(owner, { legacy, expect, entry, shot, visit }) {
	const { page, context, call } = owner
	const space = await call('/compass/spaces', { title: 'Barometer test library', theme: 'ink' }, 'POST', 201)
	const vision = await entry(owner, space, { title: 'Next season forecast', kind: 'vision' })
	const note = await entry(owner, space, { title: 'Daily wind log', kind: 'note' })
	const path = `/compass/spaces/${space.id}`
	const endpoint = `${path}/entries`
	const rows = page.locator(legacy ? '.compass-entry-row__title' : '.archive .body strong')
	const visions = page.getByRole('button', { name: /Visions?/i }).first()
	const notes = page.getByRole('button', { name: /^(?:\d{2}\s*)?Notes?$/ }).first()
	const retry = page.getByRole('button', { name: 'Retry', exact: true }).first()
	const only = (url) => url.pathname === `/api/v2${endpoint}` && url.searchParams.get('kind') === 'vision'
	const failed = (route) => route.fulfill({ status: 503, json: { message: 'Synthetic temporary outage' } })
	await page.setViewportSize({ width: 320, height: 844 })
	await page.route(only, failed)
	await visit(page, `${path}?kind=vision`)
	await expect(page.getByRole('heading', { name: space.title, exact: true, level: 1 })).toBeVisible()
	await expect(retry).toBeVisible()
	await expect(rows).toHaveCount(0)
	await shot(page, '320-library-first-read-failed')
	await page.unroute(only, failed)
	await retry.click()
	await expect(rows).toHaveText([vision.title])
	await notes.click()
	await expect(rows).toHaveText([note.title])

	const calls = []
	page.on('request', (req) => {
		const url = new URL(req.url())
		if (req.method() === 'GET' && url.pathname.startsWith('/api/v2' + path)) {
			calls.push(url.pathname.slice('/api/v2'.length))
		}
	})
	await page.clock.setFixedTime(new Date(Date.now() + 65_000))
	const release = Promise.withResolvers()
	let intercepted = 0
	const failRefresh = async (route) => {
		intercepted++
		await release.promise
		return failed(route)
	}
	await page.route(only, failRefresh)
	try {
		const started = await page.evaluate(() => performance.now())
		await visions.click()
		await expect.poll(() => intercepted).toBe(1)
		await expect(rows).toHaveText([vision.title], { timeout: 1_000 })
		const elapsed = Math.round((await page.evaluate(() => performance.now())) - started)
		console.log('cached category shown before releasing 503 after', elapsed, 'ms')
	} finally {
		release.resolve()
	}
	await expect(retry).toBeVisible()
	await expect(rows).toHaveText([vision.title])
	await shot(page, '320-library-cached-refresh-failed')
	await page.unroute(only, failRefresh)
	await retry.click()
	await expect(retry).toHaveCount(0)
	await expect(rows).toHaveText([vision.title])
	assert.ok(calls.length >= 2 && calls.every((call) => call === endpoint))
	if (!legacy) assert.equal(calls.length, 2)
	assert.deepEqual(owner.errors, [])
	await context.close()
	console.log(
		'PASS cold read failure, cached category before server reply, inline retry with listing reads',
		calls.length,
	)
}

export async function readerJourney(owner, { legacy, expect, button, entry, shot, visit, decoded }) {
	const { page, context } = owner
	const space = await owner.call(
		'/compass/spaces',
		{ title: 'Reader field notes', theme: 'nebula' },
		'POST',
		201,
	)
	const first = await owner.upload(undefined, 'first.png')
	const red = await page.evaluate(() => {
		const canvas = document.createElement('canvas')
		canvas.width = 96
		canvas.height = 64
		const paint = canvas.getContext('2d')
		paint.fillStyle = '#983d36'
		paint.fillRect(0, 0, canvas.width, canvas.height)
		return canvas.toDataURL('image/png').split(',')[1]
	})
	const second = await owner.upload(Buffer.from(red, 'base64'), 'second.png')
	assert.notEqual(first, second)
	const paragraphs = `<p>${'The quiet work leaves a record that can be read again. '.repeat(15)}</p>`.repeat(
		5,
	)
	const picture = (id, name) => `<img data-compass-image="${id}" alt="${name}" width="96" height="64">`
	const writing = await entry(owner, space, {
		title: 'The water rises slowly',
		category: 'Field work',
		tags: ['marsh', 'tide'],
		subtitle: 'Notes for the next observer',
		quote: 'Every wave leaves a mark.',
		content:
			`<h2>At the edge</h2>${picture(first, 'First illustration')}${paragraphs}` +
			`<h2>The next marker</h2>${paragraphs}<h2>Returning home</h2>${picture(second, 'Second illustration')}` +
			`<p>${'long-word-without-a-space'.repeat(20)}</p>` +
			`<table><tbody><tr>${'<td>wide cell content</td>'.repeat(8)}</tr></tbody></table>`,
	})
	const place = `/compass/entries/${writing.id}`
	const imageReads = []
	page.on('request', (request) => {
		const route = new URL(request.url()).pathname
		if (route.startsWith(`/api/v2/compass/spaces/${space.id}/images/`))
			imageReads.push(route.split('/').at(-1))
	})
	let placeLinks = false
	let articleNamed = false
	for (const [width, height] of [
		[320, 844],
		[1440, 900],
	]) {
		imageReads.length = 0
		await page.setViewportSize({ width, height })
		await visit(page, place)
		await expect(page.getByRole('heading', { name: writing.title, level: 1 })).toBeVisible()
		await decoded(page.locator(`img[data-compass-image="${first}"]`))
		await expect(page.getByText('Every wave leaves a mark.', { exact: true })).toBeVisible()
		placeLinks = (await page.getByRole('link', { name: '#marsh', exact: true }).count()) === 1
		articleNamed = (await page.getByRole('article', { name: writing.title, exact: true }).count()) === 1
		await shot(page, `${width}-reader-opening`)
		const openingReads = imageReads.slice()
		if (width === 1440) {
			await page.emulateMedia({ reducedMotion: 'reduce' })
			const rail = page.getByRole('navigation', { name: 'Contents' })
			const sections = rail.getByRole(legacy ? 'link' : 'button')
			await expect(sections).toHaveText(['At the edge', 'The next marker', 'Returning home'])
			const progress = legacy
				? page.locator('.compass-reading-progress')
				: page.locator('.marker').filter({ has: page.locator('i[style*="scaleX"]') })
			await expect(progress).toHaveAttribute('aria-hidden', 'true')
			const readProgress = () =>
				progress.evaluate((element) => {
					const value = element.style.getPropertyValue('--compass-progress')
					return Number(value || element.firstElementChild.style.transform.slice(7, -1))
				})
			await expect.poll(readProgress).toBe(0)
			const before = page.url()
			await sections.nth(1).click()
			await expect(page.getByRole('heading', { name: 'The next marker' })).toBeFocused()
			await expect(page).toHaveURL(before)
			const current = rail.locator('[aria-current="location"]')
			await expect(current).toHaveText(['The next marker'])
			await expect.poll(readProgress).toBeGreaterThan(0)
			await shot(page, '1440-reader-progress-at-middle')
			await page.mouse.move(900, 708)
			await page.mouse.wheel(0, 12000)
			await expect.poll(readProgress).toBe(1)
			await expect(current).toHaveText(['Returning home'])
			await expect(page).toHaveURL(before)
			await shot(page, '1440-reader-progress-at-end')
			console.log(
				'desktop contents focuses the selected section; actual wheel reaches 100% and only the last section is current',
			)
		}
		if (legacy) {
			if (width < 600) await page.locator('details.compass-toc summary').click()
			await page
				.getByRole('navigation', { name: 'Contents' })
				.getByRole('link', { name: 'Returning home' })
				.click()
		} else {
			const rail = page.getByRole('navigation', { name: 'Contents' })
			if (await rail.isVisible()) await button(rail, 'Returning home').click()
			else {
				await button(page, 'Contents').click()
				await button(page.getByRole('dialog'), 'Returning home').click()
			}
		}
		await expect(page.getByRole('heading', { name: 'Returning home' })).toBeFocused()
		await expect.poll(() => new URL(page.url()).pathname + new URL(page.url()).hash).toBe(place)
		await decoded(page.locator(`img[data-compass-image="${second}"]`))
		console.log('reader image GETs', width, 'opening', openingReads.length, 'after jump', imageReads.length)
		if (!legacy) {
			assert.deepEqual(openingReads, [String(first)])
			assert.deepEqual(imageReads, [String(first), String(second)])
		}
		await shot(page, `${width}-reader-contents-jump`)
	}
	const empty = await entry(owner, space, { title: 'Notes to be written' })
	await visit(page, `/compass/entries/${empty.id}`)
	await expect(page.getByRole('heading', { name: empty.title, level: 1 })).toBeVisible()
	const starts = page.getByRole('link', { name: 'Start writing', exact: true })
	const emptyInvitation = (await starts.count()) === 1
	await shot(page, '1366-reader-empty')
	await owner.call(`/compass/entries/${empty.id}`, { ...empty, quote: 'Begin anywhere.' }, 'PUT')
	await page.reload()
	await expect(page.getByText('Begin anywhere.', { exact: true })).toBeVisible()
	await expect(starts).toHaveCount(0)
	const openPreferences = button(page, legacy ? 'Reading settings' : 'Reading preferences')
	await openPreferences.click()
	if (legacy) {
		await button(page.getByRole('group', { name: 'Typeface' }), 'Sans').click()
		await button(page.getByRole('group', { name: 'Size', exact: true }), 'Large').click()
	} else {
		const preferences = page.getByRole('dialog', { name: 'Reading preferences' })
		await preferences.getByLabel('Text style').selectOption('sans')
		await preferences.getByLabel('Size').selectOption('large')
		await button(preferences, 'Save preferences').click()
	}
	await visit(page, place)
	if (legacy)
		await expect(page.locator('.compass-reader__body')).toHaveClass(
			/compass-prose--sans.*compass-prose--large/,
		)
	else {
		await expect(page.getByRole('article', { name: writing.title })).toHaveAttribute('data-size', 'large')
		await expect(page.getByRole('article', { name: writing.title })).toHaveClass(/\bsans\b/)
	}
	console.log(
		'reader metadata links',
		placeLinks,
		'named article',
		articleNamed,
		'blank article writing invitation',
		emptyInvitation,
	)
	assert.deepEqual(owner.errors, [])
	await context.close()
	assert.ok(placeLinks, 'reader links back to categorised and tagged entries')
	assert.ok(articleNamed, 'the article is named by its heading')
	assert.ok(emptyInvitation, 'an empty article provides a writing action')
}

export async function draftJourney(owner, { legacy, expect, button, entry, shot, visit }) {
	const { page, context } = owner
	const space = await owner.call('/compass/spaces', { title: 'The almanac', theme: 'aurora' }, 'POST', 201)
	const row = await entry(owner, space, {
		title: 'Notes for the cold season',
		content: '<p>Weather remains mild.</p>',
	})
	const spacePath = `/compass/spaces/${space.id}`
	const path = `/compass/entries/${row.id}`
	const title = page.getByRole('textbox', { name: legacy ? 'Title' : 'Entry title', exact: true })
	const back = (isNew = false) =>
		legacy
			? page.getByRole('link', { name: isNew ? 'Back to The almanac' : 'Back to the entry', exact: true })
			: button(page, isNew ? 'Back to library' : 'Read entry')
	const modal = page.getByRole('dialog', { name: 'Leave without saving?' })
	const writes = []
	page.on('request', (request) => {
		if (new URL(request.url()).pathname === '/api/v2' + path && request.method() === 'PUT')
			writes.push(request)
	})
	await visit(page, path + '/edit')
	await expect(title).toHaveValue(row.title)
	await title.fill('雨后给自己的信')
	await back().click()
	await expect(button(modal, 'Keep editing')).toBeFocused()
	await shot(page, '390-draft-leave-choices')
	await button(modal, 'Keep editing').click()
	await expect(title).toHaveValue('雨后给自己的信')
	await back().click()
	await button(modal, 'Leave and keep the draft').click()
	await expect.poll(() => new URL(page.url()).pathname).toBe(path)
	await expect(page.getByText(/^Unsaved changes on this device/)).toBeVisible()
	await page.getByRole(legacy ? 'link' : 'button', { name: 'Continue draft', exact: true }).click()
	await expect(title).toHaveValue('雨后给自己的信')
	assert.equal((await owner.call(path)).revision, row.revision)
	await owner.call(path, { ...row, quote: 'Updated from another tab.' }, 'PUT')
	await page.reload()
	const discard = button(page, legacy ? 'Discard my draft' : 'Discard draft and use saved')
	await expect(discard).toBeVisible()
	await page.keyboard.press('Control+s')
	assert.equal(writes.length, 0)
	await shot(page, '390-draft-conflicting-revision')
	await discard.click()
	const warning = page.getByRole('dialog', { name: legacy ? 'Discard the draft?' : 'Discard local draft?' })
	await expect(warning).toBeVisible()
	await page.keyboard.press('Escape')
	await expect(discard).toBeVisible()
	await discard.click()
	await button(warning, 'Discard draft').click()
	await expect(title).toHaveValue(row.title)
	await expect(title).toBeFocused()
	assert.equal(writes.length, 0)
	const saved = await owner.call(path)
	assert.equal(saved.revision, row.revision + 1)
	assert.equal(saved.quote, 'Updated from another tab.')
	await visit(page, spacePath + '/write')
	await title.fill('尚未写完的段落')
	await back(true).click()
	await button(modal, 'Leave and keep the draft').click()
	await expect(page.getByText('An unsaved new entry is waiting on this device.')).toBeVisible()
	await page.getByRole(legacy ? 'link' : 'button', { name: 'Continue writing', exact: true }).click()
	await expect(title).toHaveValue('尚未写完的段落')
	await back(true).click()
	await button(modal, 'Discard changes and leave').click()
	await expect(page.getByText('An unsaved new entry is waiting on this device.')).toHaveCount(0)
	assert.equal((await owner.call(spacePath + '/entries')).total, 1)
	assert.deepEqual(owner.errors, [])
	await context.close()
	console.log(
		'real newer revision, zero accidental saves, Chinese text restored and explicit leave/discard for existing and new drafts',
	)
}

export async function versionConflictJourney(owner, { legacy, expect, button, entry, shot, visit }) {
	const { page, context, call } = owner
	const space = await call(
		'/compass/spaces',
		{ title: 'Field logs and revisions', theme: 'aurora' },
		'POST',
		201,
	)
	const first = await entry(owner, space, {
		kind: 'principle',
		title: 'Original field log',
		content: '<p>The first watch observed clear air.</p>',
	})
	const path = `/compass/entries/${first.id}`
	const second = await call(
		path,
		{
			...first,
			title: 'Updated field log',
			content: '<p>The next watch reported fog.</p>',
			tags: ['fog'],
		},
		'PUT',
	)
	const third = await call(path, { ...second, pinned: true }, 'PUT')
	const title = page.getByRole('textbox', { name: legacy ? 'Title' : 'Entry title', exact: true })
	await visit(page, path + '/edit')
	await expect(title).toHaveValue(second.title)
	const local = 'A fresh local observation still in draft'
	await title.fill(local)
	if (legacy) await page.getByRole('link', { name: 'Back to the entry', exact: true }).click()
	else await button(page, 'Read entry').click()
	await button(page.getByRole('dialog'), 'Leave and keep the draft').click()
	await expect(page.getByText(/^Unsaved changes on this device/)).toBeVisible()

	await page.setViewportSize({ width: 1440, height: 900 })
	await visit(page, path + `/history?revision=${second.revision}`)
	await expect(page.getByRole('heading', { name: second.title, exact: true, level: 3 })).toBeVisible()
	const same = page.getByText('Same as the current version.', { exact: true })
	const sameVisible = await same.isVisible()
	await visit(page, path + `/history?revision=${first.revision}`)
	const snapshot = page.getByRole('heading', { name: first.title, exact: true, level: 3 })
	await expect(snapshot).toBeVisible()
	const diff = page.getByText(/Changed compared with the current version:.*Title.*Body.*Tags/)
	const diffVisible = await diff.isVisible()
	await shot(page, '1440-old-version-fields')

	await page.setViewportSize({ width: 390, height: 690 })
	await button(page, legacy ? 'Restore this version' : 'Restore version').click()
	const dialog = page.getByRole('dialog')
	const confirm = button(dialog, legacy ? `Restore version ${first.revision}` : 'Confirm restore')
	const draftWarning = dialog.getByText(/^This device has an unsaved draft of this entry\./)
	const warned = await draftWarning.isVisible()
	const restorePath = path + `/revisions/${first.revision}/restore`
	const attempt = () =>
		page.waitForResponse((res) => res.request().method() === 'POST' && res.url().endsWith(restorePath))
	const writes = []
	page.on('request', (req) => {
		if (req.method() === 'POST' && req.url().endsWith(restorePath)) {
			writes.push(req.postDataJSON().expected_revision)
		}
	})
	const remote = await call(path, { ...third, subtitle: 'A new observation saved by another tab' }, 'PUT')
	const release = Promise.withResolvers()
	await page.route(
		'**/api/v2' + restorePath,
		async (route) => {
			await release.promise
			return route.continue()
		},
		{ times: 1 },
	)
	const rejected = attempt()
	void rejected.catch(() => {})
	try {
		await confirm.press('Enter')
		await expect.poll(() => writes.length).toBe(1)
		await expect(confirm).toBeDisabled()
		await confirm.press('Enter')
		assert.deepEqual(writes, [third.revision])
	} finally {
		release.resolve()
	}
	assert.equal((await rejected).status(), 409)
	await expect(dialog).toBeVisible()
	await expect(dialog.getByRole('alert')).toContainText(/changed.*(check|review)/i)
	await expect(dialog).toContainText(new RegExp(`new (version|revision) ${remote.revision + 1}`))
	await expect(confirm).toBeFocused()
	assert.equal((await call(path)).subtitle, remote.subtitle)
	await shot(page, '390-restore-conflict-review')
	const accepted = attempt()
	void accepted.catch(() => {})
	await confirm.press('Enter')
	assert.equal((await accepted).status(), 200)
	await expect(dialog).toHaveCount(0)
	await expect.poll(() => new URL(page.url()).searchParams.get('revision')).toBe(String(remote.revision + 1))
	const restored = await call(path)
	assert.equal(restored.revision, remote.revision + 1)
	assert.equal(restored.content, first.content)
	assert.equal(restored.title, first.title)
	assert.equal(restored.pinned, true)
	assert.equal(restored.subtitle, '')
	assert.deepEqual(writes, [third.revision, remote.revision])
	await shot(page, '390-restored-new-version')
	await visit(page, path + '/edit')
	await button(
		page,
		legacy ? 'Continue with my draft (saving replaces the latest version)' : 'Keep draft and edit',
	).click()
	await expect(title).toHaveValue(local)
	assert.equal((await call(path)).revision, restored.revision)
	assert.ok(sameVisible, 'an earlier version with the same writing is identified')
	assert.ok(diffVisible, 'the read-only snapshot lists changed fields')
	assert.ok(warned, 'the restore dialog warns about the retained local draft')
	assert.deepEqual(owner.errors, [])
	await context.close()
	console.log(
		'PASS real 409 then explicit historical restoration, snapshot change summary, pin and local draft retained',
	)
}

export async function orphanDraftJourney(owner, { legacy, expect, button, entry, shot, visit }) {
	const { page, context, call, request } = owner
	await page.setViewportSize({ width: 320, height: 844 })
	const space = await call('/compass/spaces', { title: 'Storm observations', theme: 'ink' }, 'POST', 201)
	const first = await entry(owner, space, {
		title: 'Before the storm',
		content: '<p>Watch the cloud line.</p>',
	})
	const neighbor = await entry(owner, space, { title: 'The other observation stays' })
	const path = `/compass/entries/${first.id}`
	const creation = `/compass/spaces/${space.id}/entries`
	const title = page.getByRole('textbox', { name: legacy ? 'Title' : 'Entry title', exact: true })
	const body = page.locator('.ProseMirror[contenteditable="true"]').last()
	await visit(page, path + '/edit')
	await expect(title).toHaveValue(first.title)
	await title.fill('雨后保留的记录')
	const draft = 'The writing continues after the original record was removed.'
	await body.fill(draft)
	const trashed = await call(path, { ...first, state: 'trashed' }, 'PUT')
	await request(path + '?revision=' + trashed.revision, undefined, 'DELETE', [200, 204])
	const writes = []
	page.on('request', (req) => {
		const url = new URL(req.url()).pathname
		if (compassCreateRequest(req, '/api/v2' + creation, legacy)) writes.push('create')
		if (req.method() === 'PUT' && url === '/api/v2' + path) writes.push('update')
	})
	const rejected = page.waitForResponse((res) => res.request().method() === 'PUT' && res.url().endsWith(path))
	void rejected.catch(() => {})
	await button(page, 'Save').click()
	assert.equal((await rejected).status(), 404)
	const saveCopy = button(page, legacy ? 'Save as a new entry' : 'Save as new')
	await expect(saveCopy).toBeVisible()
	await expect(title).toHaveValue('雨后保留的记录')
	await expect(body).toHaveText(draft)
	const unexpected = page
		.waitForRequest((req) => compassCreateRequest(req, '/api/v2' + creation, legacy), { timeout: 800 })
		.then(
			() => true,
			() => false,
		)
	await body.press('Control+s')
	assert.equal(await unexpected, false, 'ordinary keyboard save does not silently create another entry')
	if (!legacy) await expect(page.getByRole('alert')).toContainText('Your draft is still here')
	await shot(page, '320-orphan-draft-still-editable')
	const created = page.waitForResponse((res) =>
		compassCreateRequest(res.request(), '/api/v2' + creation, legacy),
	)
	void created.catch(() => {})
	await saveCopy.click()
	const response = await created
	assert.equal(response.status(), 201)
	const copy = await response.json()
	assert.notEqual(copy.id, first.id)
	await expect.poll(() => new URL(page.url()).pathname).toBe(`/compass/entries/${copy.id}/edit`)
	await expect(title).toHaveValue('雨后保留的记录')
	const stored = await call(`/compass/entries/${copy.id}`)
	assert.equal(stored.revision, 1)
	assert.equal(stored.space_id, space.id)
	assert.ok(stored.content.includes(draft))
	await request(path, undefined, 'GET', 404)
	assert.deepEqual((await call(creation)).items.map((item) => item.id).sort(), [neighbor.id, copy.id].sort())
	assert.equal(writes.filter((write) => write === 'create').length, 1)
	if (!legacy) assert.deepEqual(writes, ['update', 'create'])
	await shot(page, '320-orphan-draft-saved-as-new')
	assert.deepEqual(owner.errors, [])
	await context.close()
	console.log('PASS actual permanent deletion, retained draft, one explicit new entry')
}

export async function recoveryJourney(owner, { legacy, expect, button, entry, shot, visit }) {
	const { page, context } = owner
	const space = await owner.call(
		'/compass/spaces',
		{ title: 'The tidal register', theme: 'ink' },
		'POST',
		201,
	)
	const row = await entry(owner, space, {
		title: 'A trail under the tide',
		content: '<p>Record the quiet shore.</p>',
		pinned: true,
	})
	const path = `/compass/entries/${row.id}`
	const pin = button(page, legacy ? 'Guiding light' : 'Pin entry')
	const actions = button(page, legacy ? 'More actions' : 'Entry actions')
	const note = page.locator(legacy ? '.compass-state-banner' : '.state-note')
	const writes = []
	page.on('request', (request) => {
		if (new URL(request.url()).pathname === '/api/v2' + path && ['PUT', 'DELETE'].includes(request.method()))
			writes.push(request.method())
	})
	await visit(page, path)
	await expect(pin).toHaveAttribute('aria-pressed', 'true')
	await actions.click()
	await button(page, 'Archive').click()
	await expect(note).toContainText('Archived')
	await expect(page.getByText('Record the quiet shore.', { exact: true })).toBeVisible()
	await expect(pin).toHaveCount(0)
	assert.equal((await owner.call(path)).state, 'archived')
	await button(note, legacy ? 'Return to the library' : 'Restore to library').click()
	await expect(page.getByRole('heading', { name: row.title, level: 1 })).toBeFocused()
	assert.equal((await owner.call(path)).state, 'active')
	const askTrash = async () => {
		await actions.click()
		await button(page, legacy ? 'Move to the trash' : 'Move to trash').click()
		return page.getByRole('dialog', { name: legacy ? 'Move to the trash?' : 'Move to trash?' })
	}
	let confirmation = await askTrash()
	await expect(confirmation).toBeVisible()
	await page.keyboard.press('Escape')
	await expect(confirmation).toHaveCount(0)
	assert.deepEqual(writes, ['PUT', 'PUT'])
	confirmation = await askTrash()
	await button(confirmation, legacy ? 'Do it!' : 'Confirm').click()
	await expect(note).toContainText('In the trash')
	const trashed = await owner.call(path)
	assert.equal(trashed.state, 'trashed')
	assert.equal(trashed.pinned, false)
	await shot(page, '390-reader-in-trash')
	await visit(page, path + '/edit')
	const deskTitle = page.getByRole('textbox', { name: legacy ? 'Title' : 'Entry title', exact: true })
	await expect(deskTitle).toHaveCount(0)
	await button(page, 'Restore').click()
	await expect(deskTitle).toBeFocused()
	await expect(deskTitle).toHaveValue(row.title)
	const restored = await owner.call(path)
	assert.equal(restored.state, 'active')
	assert.equal(restored.pinned, false)
	await owner.call(path, { ...restored, state: 'trashed' }, 'PUT')
	await visit(page, path)
	await button(note, 'Delete permanently').click()
	const purge = page.getByRole('dialog', {
		name: legacy ? 'Delete permanently' : 'Delete entry and history forever?',
	})
	const confirm = button(purge, legacy ? 'Delete forever' : 'Confirm')
	if (legacy) {
		await expect(confirm).toHaveAttribute('aria-disabled', 'true')
		await purge.getByLabel('I understand this cannot be undone').check()
	} else {
		await expect(confirm).toBeDisabled()
		await purge.getByRole('textbox', { name: 'Type the full title' }).fill(row.title)
	}
	await shot(page, '390-reader-permanent-delete-confirmation')
	await confirm.click()
	await expect.poll(() => query(page, 'state')).toBe('trashed')
	await owner.request(path, undefined, 'GET', 404)
	await owner.request(path + '/revisions/1', undefined, 'GET', 404)
	assert.deepEqual(writes, ['PUT', 'PUT', 'PUT', 'PUT', 'DELETE'])
	assert.deepEqual(owner.errors, [])
	await context.close()
	console.log(
		'archive and restore, cancel move sends nothing, edit restores trash without pin, one opt-in delete removes entry and history',
	)
}

export async function settingsJourney(owner, { legacy, expect, button, shot, visit, actor }) {
	const { page, context } = owner
	const guest = await actor('reader')
	const name = page.getByRole('textbox', { name: legacy ? 'Name' : 'Space name', exact: true })
	const motto = page.getByRole('textbox', { name: 'Motto', exact: true })
	const create = button(page, 'Create space')
	const writes = []
	page.on('request', (request) => {
		if (
			/^\/api\/v2\/compass\/spaces(?:\/\d+)?$/.test(new URL(request.url()).pathname) &&
			['POST', 'PUT'].includes(request.method())
		)
			writes.push(request.method())
	})
	await visit(page, '/compass/new')
	await expect(name).toHaveValue('Compass')
	await name.fill('Discard these words')
	await button(page, 'Cancel').click()
	await expect.poll(() => new URL(page.url()).pathname).toBe('/compass')
	assert.deepEqual(writes, [])
	await visit(page, '/compass/new')
	await name.fill('')
	await create.click()
	await expect(name).toHaveAttribute('aria-invalid', 'true')
	await expect(name).toBeFocused()
	await name.fill('A private glacier journal')
	await motto.fill('Write down changes as they happen.')
	if (legacy) {
		await page.getByRole('radio', { name: 'Share with a team', exact: true }).check()
		await create.click()
		await expect(page.getByRole('alert').filter({ hasText: /Choose a team/ })).toBeVisible()
		await page.getByRole('radio', { name: 'Private (recommended)' }).check()
		await page.locator('.compass-theme-picker__option').filter({ hasText: 'Solar' }).click()
		await expect(page.locator('.compass-space-preview')).toHaveAttribute('data-compass-theme', 'solar')
	} else {
		const sharing = page.getByRole('checkbox', { name: 'Share with a team' })
		await sharing.check()
		await create.click()
		await expect(page.getByRole('alert').filter({ hasText: /Choose a team/ })).toBeVisible()
		await sharing.uncheck()
		await page.getByRole('combobox', { name: 'Theme', exact: true }).selectOption('solar')
		await expect(page.locator('.preview .poster')).toHaveAttribute('data-theme', 'solar')
	}
	assert.deepEqual(writes, [])
	await shot(page, '390-settings-private-solar-preview')
	const creation = page.waitForResponse(
		(response) => response.request().method() === 'POST' && response.url().endsWith('/api/v2/compass/spaces'),
	)
	await create.click()
	const response = await creation
	assert.equal(response.status(), 201)
	const privateSpace = await response.json()
	const privatePath = `/compass/spaces/${privateSpace.id}`
	await expect.poll(() => new URL(page.url()).pathname).toBe(privatePath)
	assert.equal((await owner.call(privatePath)).theme, 'solar')
	await guest.request(privatePath, undefined, 'GET', [403, 404])
	const team = await guest.call('/teams', { name: 'Shared observations' }, 'POST', [200, 201])
	const membership = `/teams/${team.id}/members`
	await guest.request(membership, { username: 'mapper' }, 'POST', [200, 201])
	const admin = membership + '/mapper/admin'
	assert.equal((await guest.call(admin, {}, 'POST')).admin, true)
	const shared = await guest.call(
		'/compass/spaces',
		{ title: 'Glacier safety register', theme: 'ink', team_id: team.id },
		'POST',
		201,
	)
	const sharedPath = `/compass/spaces/${shared.id}`
	await visit(page, sharedPath + '/settings')
	await expect(name).toHaveValue(shared.title)
	await motto.fill('Keep this proposed edit while the role changes.')
	assert.equal((await guest.call(admin, {}, 'POST')).admin, false)
	const rejected = page.waitForResponse(
		(response) => response.request().method() === 'PUT' && response.url().endsWith('/api/v2' + sharedPath),
	)
	await button(page, legacy ? 'Save' : 'Save space').click()
	assert.equal((await rejected).status(), 403)
	await expect(page.getByRole('alert').filter({ hasText: /no longer change these settings/ })).toBeVisible()
	await expect(motto).toHaveValue('Keep this proposed edit while the role changes.')
	const current = await owner.call(sharedPath)
	assert.equal(current.motto ?? '', '')
	assert.equal(current.max_permission, 1)
	assert.equal(current.revision, shared.revision)
	assert.deepEqual(writes, ['POST', 'PUT'])
	await shot(page, '390-settings-after-team-demotion')
	await guest.context.close()
	await context.close()
	assert.deepEqual(owner.errors, [])
	console.log(
		'private preview persists theme, invalid forms and cancel send zero writes, real team demotion rejects write and keeps local text',
	)
}

export async function settingsConflictJourney(owner, { legacy, expect, button, shot, visit }) {
	const { page, context, call } = owner
	const background = await owner.upload(undefined, 'settings-comparison.png')
	const original = await call(
		'/compass/spaces',
		{
			title: 'Weather log settings',
			motto: 'Keep observing the sky.',
			theme: 'aurora',
		},
		'POST',
		201,
	)
	const path = `/compass/spaces/${original.id}`
	const name = page.getByRole('textbox', { name: legacy ? 'Name' : 'Space name', exact: true })
	const motto = page.getByRole('textbox', { name: 'Motto', exact: true })
	const save = button(page, legacy ? 'Save' : 'Save space')
	const panel = page.getByRole('region', {
		name: legacy
			? 'These settings were changed elsewhere while you were editing.'
			: 'A newer version is available',
	})
	const writes = []
	page.on('request', (req) => {
		if (req.method() === 'PUT' && new URL(req.url()).pathname === '/api/v2' + path) {
			writes.push(req.postDataJSON().revision)
		}
	})
	const saveFromPage = async (result) => {
		const response = page.waitForResponse(
			(res) => res.request().method() === 'PUT' && new URL(res.url()).pathname === '/api/v2' + path,
		)
		void response.catch(() => {})
		await save.click()
		assert.equal((await response).status(), result)
	}
	await visit(page, path + '/settings')
	await expect(name).toHaveValue(original.title)
	await name.fill('A new name kept on my device')
	const remote = await call(
		path,
		{
			...original,
			title: 'The other tab changed its name',
			theme: 'ink',
			introduction: '<p>Preface by the previous observer.</p>',
			background_file_id: background,
			background_focus_x: 70,
			background_focus_y: 35,
			background_scrim: 'strong',
		},
		'PUT',
	)
	await saveFromPage(409)
	await expect(panel.getByRole('alert')).toBeVisible()
	if (legacy) await panel.scrollIntoViewIfNeeded()
	else {
		await expect(panel.getByRole('alert')).toBeFocused()
		await expect(panel.getByRole('alert')).toBeInViewport()
		await expect(button(panel, 'Keep draft and save manually')).toBeInViewport()
	}
	await expect(panel).toContainText(remote.title)
	await expect(panel).toContainText(remote.motto)
	await expect(panel).toContainText('Preface by the previous observer.')
	await expect(panel).toContainText('Ink')
	await expect(panel).toContainText(/(?:Image, Strong veil|Drive image, strong overlay)/i)
	await expect(name).toHaveValue('A new name kept on my device')
	await expect(save).toBeDisabled()
	await page.keyboard.press('Enter')
	assert.deepEqual(writes, [original.revision])
	await shot(page, '390-settings-review-remote')
	await button(panel, legacy ? 'Keep my changes' : 'Keep draft and save manually').click()
	await expect(save).toBeFocused()
	assert.equal((await call(path)).revision, remote.revision)
	await saveFromPage(200)
	const retained = await call(path)
	assert.equal(retained.title, 'A new name kept on my device')
	assert.equal(retained.theme, 'aurora')
	assert.equal(retained.background_file_id ?? 0, 0)
	assert.equal(retained.revision, remote.revision + 1)
	await expect(name).toHaveValue(retained.title)
	await motto.fill('A second draft I will discard')
	const latest = await call(
		path,
		{
			...retained,
			motto: 'Read this after the storm.',
			theme: 'solar',
			introduction: '<p>The final observation uses a new preface.</p>',
			background_file_id: background,
			background_focus_x: 70,
		},
		'PUT',
	)
	await saveFromPage(409)
	await expect(panel).toContainText(latest.motto)
	await button(panel, legacy ? 'Use the latest' : 'Use latest').click()
	await expect(motto).toHaveValue(latest.motto)
	await expect(save).toBeDisabled()
	assert.deepEqual(writes, [original.revision, remote.revision, retained.revision])
	assert.equal((await call(path)).revision, latest.revision)
	await page.reload()
	await expect(motto).toHaveValue(latest.motto)
	await expect(
		page.getByText('The final observation uses a new preface.', { exact: true }).first(),
	).toBeVisible()
	assert.equal((await call(path)).background_file_id, background)
	await expect
		.poll(async () =>
			page
				.locator('img[src^="blob:"]:visible')
				.evaluateAll((images) => images.some((img) => img.complete && img.naturalWidth > 0)),
		)
		.toBe(true)
	await shot(page, '390-settings-latest-after-reload')
	assert.deepEqual(owner.errors, [])
	await context.close()
	console.log('PASS real settings conflicts, local and latest decisions, exact writes and reload readback')
}

export async function teamSettingsJourney(owner, { legacy, expect, button, shot, visit, actor }) {
	const { page, context } = owner
	const guest = await actor('reader')
	const observer = await actor('visitor')
	const deniedTeam = await guest.call('/teams', { name: 'Alpine Reading' }, 'POST', [200, 201])
	const demotedTeam = await guest.call('/teams', { name: 'Field Research' }, 'POST', [200, 201])
	const backupTeam = await guest.call('/teams', { name: 'Survey Partners' }, 'POST', [200, 201])
	for (const team of [deniedTeam, demotedTeam, backupTeam]) {
		await guest.request(`/teams/${team.id}/members`, { username: 'mapper' }, 'POST', [200, 201])
	}
	const admin = (team) => `/teams/${team.id}/members/mapper/admin`
	for (const team of [demotedTeam, backupTeam])
		assert.equal((await guest.call(admin(team), {}, 'POST')).admin, true)
	await page.setViewportSize({ width: 320, height: 844 })
	await visit(page, '/compass/new')
	const name = page.getByRole('textbox', { name: legacy ? 'Name' : 'Space name', exact: true })
	const motto = page.getByRole('textbox', { name: 'Motto', exact: true })
	await name.fill('A shared survey')
	await motto.fill('Keep the proposed field notes.')
	await page.getByRole(legacy ? 'radio' : 'checkbox', { name: 'Share with a team', exact: true }).check()
	const group = page.getByRole('group', { name: 'Choose a team', exact: true })
	const combo = page.getByRole('combobox', { name: 'Choose a team you manage', exact: true })
	const teamRadio = (team) => group.getByRole('radio', { name: new RegExp(`^${team.name}(?: |$)`) })
	const teamOption = (team) => combo.locator(`option[value="${team.id}"]`)
	const choose = (team) => (legacy ? teamRadio(team).check() : combo.selectOption(String(team.id)))
	const create = button(page, 'Create space')
	const writes = []
	let teamReads = 0
	page.on('response', (response) => {
		const url = new URL(response.url())
		if (url.pathname === '/api/v2/compass/spaces' && response.request().method() === 'POST')
			writes.push(response.status())
	})
	page.on('request', (request) => {
		if (new URL(request.url()).pathname === '/api/v2/teams' && request.method() === 'GET') teamReads++
	})
	await expect(legacy ? teamRadio(demotedTeam) : teamOption(demotedTeam)).toBeAttached()
	const visibleMembership = (await (legacy ? teamRadio(deniedTeam) : teamOption(deniedTeam)).count()) === 1
	if (visibleMembership) {
		if (legacy) await expect(teamRadio(deniedTeam)).toHaveAttribute('aria-disabled', 'true')
		else await expect(teamOption(deniedTeam)).toHaveJSProperty('disabled', true)
	}
	const search = page.getByRole('searchbox', { name: 'Find a team' })
	const canSearch = (await search.count()) === 1
	if (canSearch) {
		const beforeSearch = teamReads
		await search.fill('definitely absent')
		await search.press('Enter')
		await expect(page.getByText('No team matches “definitely absent”.')).toBeVisible()
		assert.deepEqual(writes, [])
		await search.fill('Field')
		await expect(legacy ? teamRadio(backupTeam) : teamOption(backupTeam)).toHaveCount(0)
		await search.clear()
		console.log('team search additional list requests', teamReads - beforeSearch)
		if (!legacy) assert.equal(teamReads, beforeSearch, 'team search uses the loaded membership list')
	}
	console.log('team picker filters by name, explains member-only team', canSearch, visibleMembership)
	if (visibleMembership) {
		if (legacy) await expect(teamRadio(demotedTeam)).toHaveAccessibleName('Field Research 2 members')
		else await expect(teamOption(demotedTeam)).toContainText('2 members')
	}
	await choose(demotedTeam)
	await expect(page.getByText('Shared with Field Research', { exact: true })).toBeVisible()
	await (legacy ? group : combo).evaluate((element) => element.scrollIntoView({ block: 'center' }))
	await shot(page, '320-team-selection')
	assert.equal((await guest.call(admin(demotedTeam), {}, 'POST')).admin, false)
	const creation = (status) =>
		page.waitForResponse(
			(response) =>
				response.request().method() === 'POST' &&
				response.url().endsWith('/api/v2/compass/spaces') &&
				response.status() === status,
		)
	const rejected = creation(403)
	await create.click()
	await rejected
	await expect(page.getByRole('alert').filter({ hasText: /Only admins|can no longer create/ })).toBeVisible()
	await expect(name).toHaveValue('A shared survey')
	await expect(motto).toHaveValue('Keep the proposed field notes.')
	assert.deepEqual(writes, [403])
	const afterDenial = await owner.call('/compass/spaces')
	assert.ok(!(afterDenial.items ?? []).some((space) => space.title === 'A shared survey'))
	await shot(page, '320-team-create-denied')
	await choose(backupTeam)
	const accepted = creation(201)
	await create.click()
	const space = await (await accepted).json()
	const path = `/compass/spaces/${space.id}`
	assert.equal(space.team_id, backupTeam.id)
	await expect.poll(() => new URL(page.url()).pathname).toBe(path)
	assert.equal((await guest.call(path)).title, 'A shared survey')
	await observer.request(path, undefined, 'GET', [403, 404])
	await page.setViewportSize({ width: 1440, height: 900 })
	await visit(page, path + '/settings')
	await expect(name).toHaveValue('A shared survey')
	await expect(page.getByText(/Current members of Survey Partners can read and write/)).toBeVisible()
	await expect(page.getByRole(legacy ? 'radio' : 'checkbox', { name: 'Share with a team' })).toHaveCount(0)
	await shot(page, '1440-team-sharing-fixed')
	assert.deepEqual(writes, [403, 201])
	assert.equal((await guest.call(admin(backupTeam), {}, 'POST')).admin, false)
	await page.setViewportSize({ width: 320, height: 844 })
	await visit(page, path + '/settings')
	await expect(page.getByText('Shared with Survey Partners', { exact: true })).toBeVisible()
	await expect(page.getByText('Keep the proposed field notes.', { exact: true })).toBeVisible()
	await expect(name).toHaveCount(0)
	await expect(button(page, legacy ? 'Save' : 'Save space')).toHaveCount(0)
	const memberView = await owner.call(path)
	assert.equal(memberView.max_permission, 1)
	await owner.request(path, { ...memberView, title: 'Forbidden change' }, 'PUT', 403)
	assert.equal((await guest.call(path)).title, 'A shared survey')
	await shot(page, '320-team-settings-read-only')
	assert.deepEqual(owner.errors, [])
	await observer.context.close()
	await guest.context.close()
	await context.close()
	assert.ok(
		canSearch && visibleMembership,
		'support search and explain why a member-only team cannot be picked',
	)
	console.log('demoted admin keeps the form and can create for another team; current membership gates access')
}

export async function identityJourney(owner, { expect, button, entry, shot, visit, password, actor }) {
	const peer = await actor('reader')
	const team = await owner.call('/teams', { name: 'Joint station observers' }, 'POST', [200, 201])
	await owner.request(`/teams/${team.id}/members`, { username: 'reader' }, 'POST', [200, 201])
	const space = await owner.call(
		'/compass/spaces',
		{ title: 'The joint register', theme: 'ink', team_id: team.id },
		'POST',
		201,
	)
	const left = await entry(owner, space, {
		title: 'Survey section east',
		content: '<p>Visible to both observers.</p>',
	})
	const right = await entry(owner, space, { title: 'Survey section west' })
	const leftPath = `/compass/entries/${left.id}`
	const { page, context } = owner
	await visit(page, leftPath + '/edit')
	await page.getByRole('textbox', { name: 'Entry title' }).fill('The first observer’s local draft')
	await button(page, 'Read entry').click()
	await button(page, 'Leave and keep the draft').click()
	await expect(button(page, 'Continue draft')).toBeVisible()
	await button(page, 'Reading preferences').click()
	await page.getByRole('dialog').getByLabel('Size').selectOption('large')
	await button(page, 'Save preferences').click()
	await expect(page.getByRole('article', { name: left.title })).toHaveAttribute('data-size', 'large')
	const marker = await page.evaluate(() => (window.__compassWitness = 'same-document'))
	await button(page, 'Library').click()
	await page.getByRole('button', { name: new RegExp(right.title) }).click()
	await expect.poll(() => new URL(page.url()).pathname).toBe(`/compass/entries/${right.id}`)
	assert.equal(await page.evaluate(() => window.__compassWitness), marker)
	await expect(button(page, 'Continue draft')).toHaveCount(0)
	await expect(page.getByRole('article', { name: right.title })).toHaveAttribute('data-size', 'large')
	await button(page, 'Account and display').click()
	await button(page, 'Sign out').click()
	await page.locator('input[autocomplete="username"]').fill('reader')
	await page.locator('input[autocomplete="current-password"]').fill(password)
	await button(page, 'Sign in').click()
	await expect(button(page, 'Account and display')).toBeVisible()
	await peer.request(leftPath)
	await visit(page, leftPath)
	await expect(page.getByRole('article', { name: left.title })).toHaveAttribute('data-size', 'medium')
	await expect(button(page, 'Continue draft')).toHaveCount(0)
	await expect(button(page, 'Edit')).toBeVisible()
	await shot(page, '390-reader-after-account-change')
	await button(page, 'Edit').click()
	await expect(page.getByRole('textbox', { name: 'Entry title' })).toHaveValue(left.title)
	assert.deepEqual(owner.errors, [])
	await peer.context.close()
	await context.close()
	console.log(
		'same document entry change cleared draft badge, real sign-out and second login used its own draft and preferences',
	)
}
