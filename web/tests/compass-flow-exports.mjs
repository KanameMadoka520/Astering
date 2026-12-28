import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'

export async function markdownJourney(owner, { legacy, expect, button, entry, shot, visit, output }) {
	const { page, context } = owner
	const title = 'Keep the long view: notes'
	const space = await owner.call(
		'/compass/spaces',
		{ title: 'Night garden', motto: 'Write it down while it is still true.' },
		'POST',
		201,
	)
	const article = await entry(owner, space, {
		kind: 'principle',
		title,
		subtitle: 'Notes for slow years',
		quote: 'Plant trees whose shade you will not sit in.',
		category: 'Craft',
		tags: ['patience', 'craft'],
		content:
			'<h2>First light</h2><p>Begin before you feel ready.</p><ul><li><p>Walk daily</p></li><li><p>Write it down</p></li></ul>',
	})
	for (const [title, state] of [
		['Put away for winter', 'archived'],
		['Torn page', 'trashed'],
	]) {
		const row = await entry(owner, space, { title })
		await owner.request(`/compass/entries/${row.id}`, { revision: row.revision, state }, 'PATCH', [200, 204])
	}
	const downloads = []
	page.on('download', (download) => downloads.push(download.suggestedFilename()))
	async function downloadWith(trigger, filename) {
		const pending = page.waitForEvent('download')
		await trigger.click()
		const download = await pending
		assert.equal(download.suggestedFilename(), filename)
		const file = join(output, filename)
		await download.saveAs(file)
		return readFile(file, 'utf8')
	}
	await page.setViewportSize({ width: 1440, height: 900 })
	await visit(page, `/compass/entries/${article.id}`)
	const readerTrigger = legacy
		? button(page.getByRole('group', { name: 'Entry actions' }), 'Export')
		: button(page, 'Entry actions')
	await readerTrigger.click()
	if (!legacy) {
		await button(page.getByRole('dialog'), 'Export entry').click()
		await page.getByRole('checkbox', { name: 'Include images in a ZIP' }).uncheck()
	}
	const markdown = await downloadWith(button(page, 'Download Markdown'), 'Keep the long view notes.md')
	const [, frontMatter, body] = markdown.match(/^---\n([\s\S]*?)\n---\n\n([\s\S]*)$/) ?? []
	assert.ok(frontMatter && body)
	for (const field of [
		`title: "${title}"`,
		'kind: "principle"',
		'category: "Craft"',
		'tags: ["patience", "craft"]',
		'revision: 1',
	])
		assert.ok(frontMatter.includes(field), field)
	for (const date of ['created', 'updated'])
		assert.match(frontMatter, new RegExp(`^${date}: "\\d{4}-\\d{2}-\\d{2}`, 'm'))
	assert.doesNotMatch(frontMatter, /^(pinned|state):/m)
	assert.ok(
		body.includes(
			[
				`# ${title}`,
				'*Notes for slow years*',
				'> Plant trees whose shade you will not sit in.',
				'## First light',
				'Begin before you feel ready.',
				'- Walk daily\n- Write it down',
			].join('\n\n'),
		),
	)
	const focused = await expect(readerTrigger)
		.toBeFocused({ timeout: 1500 })
		.then(
			() => true,
			() => false,
		)
	console.log('reader focus returned after Markdown', focused)
	await shot(page, '1440-reader-markdown-saved')

	await page.setViewportSize({ width: 320, height: 844 })
	await visit(page, `/compass/spaces/${space.id}`)
	const spaceTrigger = legacy
		? button(page.getByRole('group', { name: 'Space actions' }), 'Export')
		: button(page, 'Export space')
	await spaceTrigger.click()
	const dialog = page.getByRole('dialog', { name: legacy ? 'Export this space' : 'Export space' })
	if (!legacy) await dialog.getByRole('checkbox', { name: 'Include images in a ZIP' }).uncheck()
	const detail = (url) => /\/api\/v2\/compass\/entries\/\d+$/.test(url.pathname)
	let reads = 0
	const held = Promise.withResolvers()
	const intercept = async (route) => {
		reads++
		await held.promise
		await route.continue().catch(() => {})
	}
	await page.route(detail, intercept)
	let cancelled
	try {
		await button(dialog, legacy ? 'Start export' : 'Download Markdown').click()
		await expect.poll(() => reads).toBe(1)
		await expect(dialog.getByText(legacy ? 'Reading 0 of 2…' : 'Reading entries · 0 / 2')).toBeVisible()
		await button(dialog, 'Cancel').click()
		cancelled = await expect(dialog.getByText('Export cancelled. Nothing was saved.'))
			.toBeVisible({ timeout: 1500 })
			.then(
				() => true,
				() => false,
			)
		console.log('space announces that the cancelled export saved nothing', cancelled)
		assert.deepEqual(downloads, ['Keep the long view notes.md'])
		await shot(page, '320-space-markdown-cancelled')
	} finally {
		held.resolve()
		await page.unroute(detail, intercept)
	}
	const library = await downloadWith(
		button(dialog, legacy ? 'Export again' : 'Download Markdown'),
		'Night garden.md',
	)
	assert.match(library, /^# Night garden\n/)
	assert.match(library, /^> Write it down while it is still true\.$/m)
	assert.match(library, /^## Keep the long view: notes$/m)
	assert.match(library, /^## Put away for winter$/m)
	assert.match(library, /^Begin before you feel ready\.$/m)
	assert.doesNotMatch(library, /Torn page/)
	assert.deepEqual(downloads, ['Keep the long view notes.md', 'Night garden.md'])
	if (legacy) await button(dialog.getByRole('contentinfo'), 'Close').click()
	await expect(dialog).toBeHidden()
	const spaceFocused = await expect(spaceTrigger)
		.toBeFocused({ timeout: 1500 })
		.then(
			() => true,
			() => false,
		)
	console.log('space focus returned after Markdown', spaceFocused)
	await shot(page, '320-space-markdown-saved')
	assert.deepEqual(owner.errors, [])
	await context.close()
	assert.ok(
		focused && spaceFocused && cancelled,
		'restore focus after both exports and announce cancellation',
	)
	console.log(
		'both downloadable artifacts match the legacy Markdown contract; one cancelled run saved nothing',
	)
}
