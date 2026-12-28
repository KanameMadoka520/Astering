import assert from 'node:assert/strict'

export async function editTags(owner, { legacy, button, entry, expect, shot, visit }) {
	const { page, context } = owner
	await page.setViewportSize({ width: 320, height: 844 })
	const book = await owner.call('/compass/spaces', { title: 'Field index' }, 'POST', 201)
	const original = Array.from({ length: 24 }, (_, i) => `strand ${i + 1}`)
	const article = await entry(owner, book, { title: 'Shoreline strata', tags: original })
	const path = `/compass/entries/${article.id}`
	const details = legacy ? page.locator('details.compass-desk__aside summary') : button(page, 'Entry details')
	const field = page.getByRole(legacy ? 'combobox' : 'textbox', { name: /^Tags(?:$| \()/ })
	const accessibleTags = page.getByRole('list', { name: 'Tags on this entry' }).getByRole('listitem')
	const tags = legacy ? accessibleTags : accessibleTags.or(page.locator('.details .chip'))
	const panel = legacy ? page.locator('.compass-tag-input') : page.locator('.tag-field')
	const announce = panel.locator('[aria-live="polite"]')
	async function openDetails() {
		await expect(details).toBeVisible()
		if (legacy) {
			const open = await details.evaluate((node) => node.closest('details').open)
			if (!open) await details.click()
		} else if (!(await field.isVisible())) await details.tap()
		await expect(field).toBeVisible()
	}
	const writes = []
	page.on('request', (request) => {
		if (new URL(request.url()).pathname === '/api/v2' + path && request.method() === 'PUT') writes.push('PUT')
	})
	await visit(page, path + '/edit')
	await openDetails()
	await expect(tags).toHaveCount(24)
	await field.fill('One tag too many')
	await field.press('Enter')
	await expect(field).toHaveAttribute('aria-invalid', 'true')
	await expect(field).toHaveValue('One tag too many')
	const countExplain = page.getByText('An entry can have up to 24 tags.', { exact: true }).first()
	await expect(countExplain).toBeVisible()
	if (!legacy) await expect(countExplain).toBeInViewport({ ratio: 1 })
	await expect(tags).toHaveCount(24)
	assert.deepEqual(writes, [])
	await shot(page, '320-writer-tag-count-limit')

	await button(panel, 'Remove tag strand 24').tap()
	await expect(field).toBeFocused()
	await expect(field).not.toHaveAttribute('aria-invalid', 'true')
	await field.fill('字'.repeat(41))
	await field.press('Enter')
	await expect(field).toHaveAttribute('aria-invalid', 'true')
	await expect(tags).toHaveCount(23)
	await expect(panel.getByText('A tag can be at most 40 characters.', { exact: true }).first()).toBeVisible()
	assert.deepEqual(writes, [])
	await field.fill('Long walks')
	await field.press('Enter')
	await expect(tags.last()).toHaveText('Long walks')
	await field.fill('LONG WALKS')
	await field.press('Enter')
	await expect(tags).toHaveCount(24)
	await expect(field).toHaveValue('')
	await expect(announce).toHaveText('“LONG WALKS” is already here.')
	await field.press('Backspace')
	await expect(tags).toHaveCount(23)
	await expect(announce).toHaveText('Removed tag Long walks.')

	// This engages the Chromium input method, including an actual compositionstart/end sequence.
	await field.tap()
	const cdp = await context.newCDPSession(page)
	await cdp.send('Input.imeSetComposition', { text: '慢慢来、', selectionStart: 4, selectionEnd: 4 })
	await expect(field).toHaveValue('慢慢来、')
	await expect(tags).toHaveCount(23)
	await cdp.send('Input.insertText', { text: '慢慢来、' })
	await expect(tags.last()).toHaveText('慢慢来')
	await expect(field).toHaveValue('')
	await cdp.detach()
	await shot(page, '320-writer-tags-ime-committed')
	await tags.last().scrollIntoViewIfNeeded()
	await shot(page, '320-writer-new-tag-chip')
	const result = page.waitForResponse(
		(response) => response.url().endsWith(path) && response.request().method() === 'PUT',
	)
	await page.keyboard.press('Control+s')
	assert.equal((await result).status(), 200)
	const persisted = await owner.call(path)
	const stored = [...original.slice(0, 23), '慢慢来']
	assert.deepEqual(persisted.tags, stored)
	assert.equal(persisted.revision, article.revision + 1)
	assert.deepEqual(writes, ['PUT'])
	await page.reload()
	await openDetails()
	await expect(tags).toHaveText(stored)
	assert.deepEqual(owner.errors, [])
	await context.close()
	console.log(
		'tag limits, case-insensitive duplicates, empty-input removal and IME enumeration comma persisted in order',
	)
}
