import assert from 'node:assert/strict'
import {
	actor,
	button,
	expect,
	legacy,
	report,
	response,
	shot,
	step,
	visit,
	witness,
} from './history-journey-fixture.mjs'

const restore = legacy ? 'Restore this version' : 'Restore version'
const original = 'Earlier thought with a saved body'
const latest = 'Later thought from a separate session'
const layout = legacy ? '.compass-history' : '.cs-page .layout'

await witness(async () => {
	step('create-private-writing-and-archive')
	const owner = await actor('mapper', { width: 320 })
	const { page, json } = owner
	const space = await json('/compass/spaces', { title: 'Private history journey', theme: 'aurora' })
	const first = await json(`/compass/spaces/${space.id}/entries`, {
		kind: 'memory',
		theme: 'inherit',
		state: 'active',
		title: original,
		content: '<p>Words worth saving.</p>',
	})
	const item = `/compass/entries/${first.id}`
	const history = item + '/history'
	const version = (revision) =>
		page.getByRole('link', {
			name: legacy ? new RegExp(`Version ${revision}(?!\\d)`) : new RegExp(`REV ${revision}(?!\\d)`),
		})
	const current = await json(
		item,
		{ ...first, title: latest, content: '<p>Current words.</p>', pinned: true },
		'PUT',
	)
	const archived = await json(item, { ...current, state: 'archived' }, 'PUT')
	assert.equal(archived.state, 'archived')

	step('missing-version-preserves-verified-list')
	const unknown = 99999
	assert.equal((await owner.request(item + '/revisions/' + unknown)).status(), 404)
	let rechecked = 0
	page.on('response', (result) => {
		if (new URL(result.url()).pathname === '/api/v2' + item + '/revisions' && result.status() === 200)
			rechecked++
	})
	await visit(
		page,
		`${history}?revision=${unknown}`,
		page.getByRole('heading', { name: 'Version history', exact: true }),
	)
	const unavailable = page.getByText(
		legacy ? "This version doesn't exist." : 'This revision does not exist.',
		{ exact: true },
	)
	await expect(unavailable).toBeVisible()
	await expect(button(page, restore)).toHaveCount(0)
	await shot(page, 'compass-missing-320', layout)
	if (!legacy)
		assert.equal(rechecked, 2, 'The initial list read and one authorization recheck both return 200')
	await page.evaluate(() => {
		window.historyJourneyDocument = true
	})
	await page.getByRole('link', { name: 'Back to the list', exact: true }).press('Enter')
	await expect(version(1)).toBeVisible()
	await expect(version(archived.revision)).toBeVisible()
	assert.equal(await page.evaluate(() => window.historyJourneyDocument), true)
	await expect(page.getByRole('heading', { name: 'Saved versions', exact: true })).toBeFocused()
	await expect(unavailable).toBeHidden()
	await expect(page.getByText('Words worth saving.', { exact: true })).toBeHidden()
	await shot(page, 'compass-list-320', layout)

	step('restore-archive-as-a-new-revision')
	await version(1).press('Enter')
	await expect(page.getByText('Words worth saving.', { exact: true })).toBeVisible()
	await expect(version(1)).toBeHidden()
	await expect(page.getByRole('heading', { name: 'Version 1', exact: true })).toBeFocused()
	await button(page, restore).click()
	const prompt = page.getByRole('dialog')
	await expect(prompt).toContainText(/new version|new revision/i)
	const written = response(page, item + '/revisions/1/restore', 'POST')
	await button(prompt, legacy ? 'Restore version 1' : 'Confirm restore').click()
	assert.equal((await written).status(), 200)
	const restored = await json(item)
	assert.equal(restored.revision, archived.revision + 1)
	assert.equal(restored.title, original)
	assert.equal(restored.state, 'archived')
	assert.equal(restored.pinned, true)
	await expect(page).toHaveURL(new RegExp(`/history\\?revision=${restored.revision}(?:&|$)`))
	await expect(page.getByText('Words worth saving.', { exact: true })).toBeVisible()
	await expect(button(page, restore)).toHaveCount(0)
	await expect(page.getByRole('heading', { name: `Version ${restored.revision}`, exact: true })).toBeFocused()
	await shot(page, 'compass-restored-320', layout)
	await page.setViewportSize({ width: 1366, height: 900 })
	await visit(page, history, version(1))
	await expect(page.getByText('Words worth saving.', { exact: true })).toBeVisible()
	await expect(version(restored.revision)).toHaveAttribute('aria-current', 'true')
	await shot(page, 'compass-split-1366', layout)
	await page.setViewportSize({ width: 320, height: 900 })

	step('trashed-entry-shows-history-without-restore')
	const trashed = await json(item, { ...restored, state: 'trashed' }, 'PUT')
	assert.equal(trashed.state, 'trashed')
	await visit(page, history + '?revision=1', page.getByText('Words worth saving.', { exact: true }))
	await expect(button(page, restore)).toHaveCount(0)
	await expect(page.getByText(/Restore the entry from the trash first\./)).toBeVisible()
	assert.equal((await json(item)).revision, trashed.revision)
	await shot(page, 'compass-trash-320', layout)

	step('other-account-cannot-open-private-history')
	const outsider = await actor('reader', { width: 320 })
	const deniedRevision = (await outsider.request(item + '/revisions/1')).status()
	const deniedList = (await outsider.request(item + '/revisions')).status()
	const deniedWrite = (
		await outsider.request(item + '/revisions/1/restore', { expected_revision: trashed.revision })
	).status()
	assert.ok([deniedRevision, deniedList, deniedWrite].every((code) => [403, 404].includes(code)))
	await visit(outsider.page, history + '?revision=1')
	await expect(
		outsider.page.getByText(/unavailable to this account|not found|doesn.t exist or isn.t shared/i).first(),
	).toBeVisible()
	await expect(outsider.page.getByText('Words worth saving.', { exact: true })).toHaveCount(0)
	await expect(outsider.page.getByText(original, { exact: true })).toHaveCount(0)
	await outsider.context.close()
	await owner.context.close()
	report(
		`Missing revision 404, 320px keyboard focus without a page reload, 1366px split, archive restore with pin/state, trash read-only history, and other-account HTTP ${deniedRevision}/${deniedList}/${deniedWrite} verified.`,
	)
})
