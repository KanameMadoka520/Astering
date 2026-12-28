import assert from 'node:assert/strict'

export async function libraryTails(owner, { legacy, actor, button, entry, expect, shot, visit }) {
	const { page, context } = owner
	const space = await owner.call(
		'/compass/spaces',
		{ title: 'The lighthouse technical journal' },
		'POST',
		201,
	)
	const path = `/compass/spaces/${space.id}`
	const row = (page) => page.locator(legacy ? '.compass-entry-row__title' : '#compass-results .body strong')
	const category = 'Field work'
	const tag = 'marsh'
	const lookout = await entry(owner, space, { title: 'Next lookout', kind: 'vision', category, tags: [tag] })
	const journal = await entry(owner, space, { title: 'Notes after the tide', tags: [tag] })
	const weather = await entry(owner, space, { title: 'Weather stations', category })
	const allTitles = [weather.title, journal.title, lookout.title]
	const search = (page, key) => new URL(page.url()).searchParams.get(key)
	const filters = (page) => page.getByRole('list', { name: 'Active filters' })
	const picks = (page) => page.getByRole('dialog', { name: 'Filters and order' })
	await visit(page, path)
	await expect(row(page)).toHaveText(allTitles)
	if (legacy) {
		const topics = page.getByRole('complementary', { name: 'Categories and tags' })
		const work = topics.getByRole('button', { name: /^Field work\s*2 entries$/ })
		await expect(work).toHaveAttribute('aria-pressed', 'false')
		await work.click()
		await expect(work).toHaveAttribute('aria-pressed', 'true')
		await expect(row(page)).toHaveText([weather.title, lookout.title])
		await topics.getByRole('button', { name: /^#marsh\s*2 entries$/ }).click()
	} else {
		await button(page, 'Filters').click()
		const work = picks(page)
			.getByRole('group', { name: 'Existing categories' })
			.getByRole('button', { name: /^Field work\s*2$/ })
		await expect(work).toHaveAttribute('aria-pressed', 'false')
		await work.press('Space')
		await expect(work).toHaveAttribute('aria-pressed', 'true')
		await picks(page)
			.getByRole('group', { name: 'Existing tags' })
			.getByRole('button', { name: /^#marsh\s*2$/ })
			.click()
		await expect(picks(page).locator('input[list="cs-categories"]')).toHaveValue(category)
		await shot(page, '1440-category-and-tag-keyboard-selectable')
		await button(picks(page), 'Apply').click()
	}
	await expect(filters(page).getByRole('listitem')).toHaveText(['Category: Field work', 'Tag: #marsh'])
	await expect(row(page)).toHaveText([lookout.title])
	await shot(page, '1440-intersecting-topics')
	await visit(page, new URL(page.url()).pathname + new URL(page.url()).search + new URL(page.url()).hash)
	await expect(row(page)).toHaveText([lookout.title])
	await button(page, 'Remove filter: Category: Field work').click()
	await expect.poll(() => search(page, 'category')).toBe(null)
	assert.equal(search(page, 'tag'), tag)
	await expect(row(page)).toHaveText([journal.title, lookout.title])
	await button(page, legacy ? 'Clear all' : 'Reset').click()
	await expect(filters(page)).toHaveCount(0)
	await expect(row(page)).toHaveText(allTitles)

	await visit(page, `${path}?kind=memory`)
	await expect(row(page)).toHaveText([weather.title, journal.title])
	let onlineReads = 0
	page.on('response', (response) => {
		const url = new URL(response.url())
		if (
			response.ok() &&
			url.pathname === '/api/v2' + path + '/entries' &&
			url.searchParams.get('kind') === 'vision'
		)
			onlineReads++
	})
	await context.setOffline(true)
	try {
		await page
			.getByRole('button', { name: /Visions?/i })
			.first()
			.click()
		await expect.poll(() => search(page, 'kind')).toBe('vision')
		await expect(row(page)).toHaveText([weather.title, journal.title])
		await expect(
			page
				.getByRole('status')
				.filter({ hasText: /offline/i })
				.first(),
		).toBeVisible()
		assert.equal(onlineReads, 0)
		await shot(page, '1440-library-offline-kind')
	} finally {
		await context.setOffline(false)
	}
	await expect(row(page)).toHaveText([lookout.title])
	assert.equal(onlineReads, 1)
	await shot(page, '1440-library-reconnected-kind')

	const long = 'Unbrokenwordthatismuchtoolongforanarrowphonescreenandmustwrap'
	const longCategory = 'A category with a long name that has to wrap'
	const longTag = 'long-tag-for-small-screens'
	const active = await entry(owner, space, {
		title: `${long} principle`,
		category: longCategory,
		tags: [longTag, 'tide', 'craft'],
		pinned: true,
		quote: `${long} as an epigraph`,
	})
	const discarded = await entry(owner, space, { title: `${long} draft` })
	const inTrash = await owner.call(
		`/compass/entries/${discarded.id}`,
		{ ...discarded, state: 'trashed' },
		'PUT',
	)
	const mobile = await actor('mapper', 390, 844, false)
	const touch = mobile.page
	const writes = []
	touch.on('request', (request) => {
		if (request.method() !== 'GET' && new URL(request.url()).pathname.startsWith('/api/v2/compass/'))
			writes.push(request.method())
	})
	await touch.emulateMedia({ reducedMotion: 'reduce' })
	for (const theme of ['light', 'dark']) {
		await owner.request(
			'/user/settings/general',
			{ frontend_settings: { color_schema: theme } },
			'PATCH',
			[200, 204],
			{
				'content-type': 'application/merge-patch+json',
			},
		)
		await touch.emulateMedia({ colorScheme: theme })
		await visit(touch, path)
		const html = touch.locator('html')
		if (legacy) await expect(html).toHaveClass(new RegExp(`\\b${theme}\\b`))
		else await expect(html).toHaveAttribute('data-tone', theme)
		await expect(touch.getByRole('region', { name: 'Guiding lights' })).toBeVisible()
		if (legacy) {
			const details = touch.locator('details.compass-topics')
			await details.locator('summary').tap()
			await details.getByRole('button', { name: new RegExp(`^#${longTag}\\s*1 entry$`) }).tap()
			await expect(details).toHaveAttribute('open', '')
		} else {
			await button(touch, 'Filters').tap()
			const tagInput = picks(touch).locator('input[list="cs-tags"]')
			await tagInput.fill(longTag.slice(0, 8))
			await picks(touch)
				.getByRole('group', { name: 'Existing tags' })
				.getByRole('button', { name: new RegExp(`^#${longTag}\\s*1$`) })
				.tap()
			await expect(tagInput).toHaveValue(longTag)
			await shot(touch, `390-${theme}-long-topic-picker`)
			await button(picks(touch), 'Apply').tap()
		}
		await expect.poll(() => search(touch, 'tag')).toBe(longTag)
		await expect(row(touch)).toHaveText([active.title])
		await expect(touch.getByText(longCategory, { exact: true }).last()).toBeVisible()
		await shot(touch, `390-${theme}-long-topic-result`)
		await visit(touch, `${path}?state=trashed&q=${long}#compass-library`)
		await expect(row(touch)).toHaveText([discarded.title])
		await expect(button(touch, `Restore “${discarded.title}”`)).toBeVisible()
		await shot(touch, `390-${theme}-long-trash-row`)
		if (legacy) await expect(button(touch, `Delete permanently: ${discarded.title}`)).toBeVisible()
		else {
			await row(touch).tap()
			await expect(touch.getByRole('heading', { name: discarded.title, exact: true, level: 1 })).toBeVisible()
			await button(touch, 'Entry actions').tap()
			await expect(button(touch.getByRole('dialog'), 'Delete permanently')).toBeVisible()
			await shot(touch, `390-${theme}-long-trash-reader-actions`)
		}
		const persisted = await owner.call(`/compass/entries/${discarded.id}`)
		assert.equal(persisted.state, 'trashed')
		assert.equal(persisted.revision, inTrash.revision)
	}
	assert.deepEqual(writes, [])
	assert.deepEqual([...owner.errors, ...mobile.errors], [])
	await mobile.context.close()
	console.log(
		'PASS direct topic selection and clearing, one desktop reconnect read, and narrow trash in light and dark',
	)
}
