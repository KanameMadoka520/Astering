import assert from 'node:assert/strict'

export async function libraryPaths(owner, dependencies) {
	const { actor, entry, shot } = dependencies
	const space = await owner.call('/compass/spaces', { title: 'Light stations' }, 'POST', 201)
	const path = '/compass/spaces/' + space.id
	const titles = []
	for (let index = 1; index <= 7; index++) {
		const title = `Coastal light ${index}`
		titles.unshift(title)
		await entry(owner, space, { title, quote: `Survey record ${index}`, pinned: true })
	}
	const unpinned = await entry(owner, space, { title: 'Ordinary observation' })
	const { archivedPath, records } = await archiveFixture(owner, entry)
	for (const width of [320, 1440]) {
		const person = width === 320 ? owner : await actor('mapper', width, 844, false)
		try {
			await reviewLibrary(person, { path, titles, unpinned, archivedPath, records }, dependencies)
		} catch (error) {
			await shot(person.page, `${width}-library-paths-failed`).catch(() => {})
			throw error
		} finally {
			if (person !== owner) await person.context.close()
		}
	}
	console.log('PASS pinned filters, archive-only navigation and stateful returns at 320 and 1440')
}

const articleText = 'Read the article in the state where you found it.'

async function archiveFixture(owner, entry) {
	const archive = await owner.call('/compass/spaces', { title: 'Old reference notes' }, 'POST', 201)
	const archivedPath = '/compass/spaces/' + archive.id
	const records = []
	for (const state of ['archived', 'trashed']) {
		const row = await entry(owner, archive, {
			title: `Former lighthouse ${state} note`,
			content: `<p>${articleText}</p>`,
		})
		const stored = await owner.call('/compass/entries/' + row.id, { ...row, state }, 'PUT')
		records.push({ state, row: stored })
	}
	return { archive, archivedPath, records }
}

export async function privateArchive(owner, { actor, entry, expect, shot, visit }) {
	const { archive, archivedPath, records } = await archiveFixture(owner, entry)
	const outsider = await actor('reader', 1440, 900)
	const { page } = outsider
	const deniedSpace = page.getByText(
		/this space (is not|isn.t) available|unavailable to this account|you can no longer see it/i,
	)
	const deniedArticle = page.getByText(/unavailable to this account|doesn.t exist or isn.t shared/i)
	for (const { state, row } of records) {
		const article = '/compass/entries/' + row.id
		await outsider.request(`${archivedPath}/entries?state=${state}`, undefined, 'GET', [403, 404])
		await outsider.request(article, undefined, 'GET', [403, 404])
		await outsider.request(article, { ...row, state: 'active' }, 'PUT', [403, 404])
		const unchanged = await owner.call(article)
		assert.equal(unchanged.state, state)
		assert.equal(unchanged.revision, row.revision)
		await visit(page, `${archivedPath}?state=${state}`)
		await expect(deniedSpace).toBeVisible()
		await expect(page.getByText(archive.title, { exact: true })).toHaveCount(0)
		await expect(page.getByRole('button', { name: 'Show the archive', exact: true })).toHaveCount(0)
		await visit(page, article)
		await expect(deniedArticle).toBeVisible()
		await expect(page.getByText(row.title, { exact: true })).toHaveCount(0)
		await expect(page.getByText(articleText, { exact: true })).toHaveCount(0)
	}
	await shot(page, '1440-private-archive-article-denied')
	assert.deepEqual(outsider.errors, [])
	await outsider.context.close()
	console.log('PASS another account cannot list, read or restore private articles in the archive or trash')
}

async function reviewLibrary(
	person,
	{ path, titles, unpinned, archivedPath, records },
	{ legacy, button, expect, shot, visit },
) {
	const { page } = person
	const { width } = page.viewportSize()
	const activate = (target) => (width === 320 ? target.tap() : target.click())
	const rows = page.locator(legacy ? '.compass-entry-row__title' : '#compass-results .body strong')
	const writes = []
	page.on('request', (request) => {
		if (request.method() !== 'GET' && new URL(request.url()).pathname.startsWith('/api/v2/compass/'))
			writes.push(request.method())
	})
	await visit(page, path)
	const lights = page.getByRole('region', { name: 'Guiding lights', exact: true })
	await expect(lights.getByRole('listitem')).toHaveCount(6)
	const more = lights.getByRole('link', { name: 'See all 7 guiding lights', exact: true })
	await activate(more)
	await expect(page).toHaveURL(/[?&]pinned=1#compass-library$/)
	await expect(rows).toHaveText(titles)
	if (!legacy) await expect(lights).toHaveCount(0)
	await page.reload()
	await expect(rows).toHaveText(titles)
	const clear = button(page, `Remove filter: ${legacy ? 'Guiding lights only' : 'Pinned only'}`)
	await expect(clear).toBeVisible()
	await shot(page, `${width}-all-seven-pinned-after-reload`)
	await activate(clear)
	await expect.poll(() => new URL(page.url()).search).toBe('')
	await expect(rows).toHaveText([...titles, unpinned.title])
	await expect(lights.getByRole('listitem')).toHaveCount(6)
	await shot(page, `${width}-eighth-entry-back-after-unfilter`)

	await visit(page, archivedPath)
	await expect(
		page.getByText(
			legacy
				? 'Everything in this space is archived for now.'
				: 'Archived entries are available in this space.',
			{ exact: true },
		),
	).toBeVisible()
	await shot(page, `${width}-archive-only-entry-point`)
	await activate(button(page, 'Show the archive'))
	if (!legacy) await expect(page.getByRole('heading', { name: /^Archive/ })).toBeFocused()
	for (const { state, row } of records) {
		if (state === 'trashed') await visit(page, `${archivedPath}?state=trashed#compass-library`)
		await expect.poll(() => new URL(page.url()).searchParams.get('state')).toBe(state)
		await expect(rows).toHaveText([row.title])
		const source = page.url()
		await activate(rows)
		await expect(page.getByRole('heading', { name: row.title, level: 1 })).toBeVisible()
		await expect(page.getByText(articleText, { exact: true })).toBeVisible()
		if (legacy) await page.goBack()
		else await activate(button(page, 'Library'))
		await expect(page).toHaveURL(source)
		await expect(rows).toHaveText([row.title])
		assert.equal((await person.call('/compass/entries/' + row.id)).state, state)
		await shot(page, `${width}-returned-to-${state}`)
	}
	assert.deepEqual(writes, [])
	assert.deepEqual(person.errors, [])
}
