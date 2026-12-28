import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { expect } from './notebook-fixture.mjs'

const text = (ordinal) => 'Synthetic observation ' + String(ordinal).padStart(3, '0')

export async function transcriptPages({ actor, legacy, open, picture, transcript, output }) {
	const owner = await actor('mapper', 320)
	const second = await actor('mapper', 1440)
	const outsider = await actor('reader', 390)
	const note = await owner.call(
		'/notes',
		{ title: 'Notebook laboratory paging', content: 'Keep this.' },
		'POST',
		201,
	)
	const path = '/notes/' + note.id
	const recording = randomUUID()
	const store = (person, ordinal) =>
		person.call(
			path + '/segments/import',
			{
				client_id: randomUUID(),
				text: text(ordinal),
				start_ms: 0,
				end_ms: 250,
				recording_id: recording,
				recording_started_at: '2026-07-14T01:00:00Z',
				recording_offset_ms: ordinal * 1000,
				append_to_article: false,
				timezone: 'Asia/Shanghai',
			},
			'POST',
			201,
		)
	let boundary
	for (let ordinal = 1; ordinal <= 102; ordinal++) {
		const receipt = await store(owner, ordinal)
		if (ordinal === 100) boundary = receipt.segment.id
	}
	const { page } = owner
	const button = (name) => page.getByRole('button', { name, exact: true })
	const row = (ordinal) => transcript(page, text(ordinal))
	const rows = page.locator(legacy ? '.note-transcript__content p' : '[data-segment] p')
	const previous = button(legacy ? 'Earlier segments' : 'Previous segments')
	const next = button(legacy ? 'Later segments' : 'Next segments')
	const latest = button(legacy ? 'Latest records' : 'Latest')
	const first = button(legacy ? 'Browse from beginning' : 'First')
	const select = button(legacy ? 'Select this page' : 'Select page')
	const blocked = []
	let breakPage = false
	const writes = []
	let chatWrites = 0
	page.on('request', (request) => {
		const url = new URL(request.url())
		if (request.method() !== 'GET' && url.pathname.startsWith('/api/v2' + path))
			writes.push([request.method(), url.pathname])
		if (request.method() === 'POST' && /^\/api\/v2\/ai\/conversations(?:\/|$)/.test(url.pathname))
			chatWrites++
	})
	await page.route('**/api/v2' + path + '/segments?*', async (route) => {
		const parameters = new URL(route.request().url()).searchParams
		if (!breakPage || parameters.get('after_id') !== String(boundary)) return route.continue()
		blocked.push(parameters.get('per_page'))
		await route.fulfill({ status: 503, json: { message: 'Synthetic temporary outage' } })
	})

	output('checking current tail and preserved reading position on independent devices')
	await open(owner, path)
	await expect(rows).toHaveCount(100)
	await expect(row(3)).toHaveCount(1)
	await expect(row(2)).toHaveCount(0)
	await expect(row(102)).toHaveCount(1)
	await select.tap()
	await expect(select).toHaveAttribute('aria-pressed', 'true')
	await store(second, 103)
	await open(second, path)
	await expect(transcript(second.page, text(103))).toHaveCount(1)
	await expect(row(103)).toHaveCount(0)
	await expect(select).toHaveAttribute('aria-pressed', 'true')
	await latest.tap()
	await expect(row(103)).toHaveCount(1)
	await expect(row(3)).toHaveCount(0)
	await expect(select).toHaveAttribute('aria-pressed', 'false')

	output('checking cursor failure, return to cached history and explicit retry')
	await first.tap()
	await expect(rows).toHaveCount(100)
	await expect(row(1)).toHaveCount(1)
	await expect(row(100)).toHaveCount(1)
	await select.tap()
	await expect(select).toHaveAttribute('aria-pressed', 'true')
	breakPage = true
	await next.tap()
	const retry = page.getByRole('button', { name: /^(Retry|Try again)$/ })
	await expect(retry).toBeVisible()
	await expect(rows).toHaveCount(0)
	await picture(page, '320-second-page-outage')
	await previous.tap()
	await expect(row(1)).toHaveCount(1)
	await expect(select).toHaveAttribute('aria-pressed', 'false')
	await next.tap()
	await expect(retry).toBeVisible()
	breakPage = false
	await retry.tap()
	await expect(rows).toHaveCount(3)
	await expect(row(100)).toHaveCount(0)
	await expect(row(101)).toHaveCount(1)
	await expect(row(103)).toHaveCount(1)
	await expect(select).toHaveAttribute('aria-pressed', 'false')
	await picture(page, '320-second-page-recovered')
	assert.ok(blocked.length >= 2 && blocked.every((value) => value === '100'), 'cursor reads stay bounded')
	assert.deepEqual(writes, [], 'browse, failure and retry do not write')
	assert.equal((await owner.call(path)).content, 'Keep this.')
	output('checking the recovered page contributes only its three rows to a draft or article')
	await select.tap()
	const expectOnlyPageTwo = (source) => {
		assert.deepEqual(source.match(/Synthetic observation \d{3}/g), [text(101), text(102), text(103)])
	}
	const transcriptPanel = page.locator(legacy ? '#note-transcript-panel' : '.workspace .transcript')
	await transcriptPanel
		.getByRole('button', { name: legacy ? 'Work with Arona' : 'Ask Arona', exact: true })
		.tap()
	const handoff = page.getByRole('dialog')
	const draft = handoff.getByRole('textbox', {
		name: legacy ? 'Selected source text' : 'Chat draft',
		exact: true,
	})
	await expect(draft).toBeVisible()
	expectOnlyPageTwo(await draft.inputValue())
	await picture(page, '320-only-second-page-in-chat-draft')
	await handoff.getByRole('button', { name: legacy ? 'Cancel' : 'Close', exact: true }).tap()
	await expect(handoff).toHaveCount(0)
	assert.equal(chatWrites, 0)
	await transcriptPanel.getByRole('button', { name: legacy ? 'Add to article' : 'Append', exact: true }).tap()
	const article = page.getByRole('textbox', { name: legacy ? 'Article in Markdown' : 'Article', exact: true })
	await expect(article).toBeVisible()
	const value = await article.inputValue()
	assert.ok(value.startsWith('Keep this.\n\n'))
	expectOnlyPageTwo(value)
	assert.deepEqual(writes, [], 'selecting, cancelling, and adding to the editor do not write')
	assert.equal((await owner.call(path)).revision, note.revision)
	const saved = page.waitForResponse(
		(response) =>
			new URL(response.url()).pathname === '/api/v2' + path && response.request().method() === 'PUT',
	)
	await (legacy ? page.locator('.note-editor__actions') : page.locator('.workspace'))
		.getByRole('button', { name: 'Save', exact: true })
		.tap()
	assert.equal((await saved).status(), 200)
	const persisted = await owner.call(path)
	assert.equal(persisted.content, value)
	assert.equal(persisted.revision, note.revision + 1)
	assert.deepEqual(writes, [['PUT', '/api/v2' + path]])
	assert.equal(chatWrites, 0)
	await picture(page, '320-saved-only-second-page')
	await outsider.call(path, undefined, 'GET', 404)
	await outsider.call(path + '/segments?after_id=' + boundary, undefined, 'GET', 404)
	assert.deepEqual([...owner.errors, ...second.errors, ...outsider.errors], [])
	output(
		'PASS 103 segments, two devices, private cursor, retry, and precisely three selected rows saved once',
	)
}
