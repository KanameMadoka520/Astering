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
	let writes = 0
	page.on('request', (request) => {
		if (request.method() !== 'GET' && request.url().includes('/api/v2' + path)) writes++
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
	assert.equal(writes, 0, 'browse, failure and retry do not write')
	assert.equal((await owner.call(path)).content, 'Keep this.')
	await outsider.call(path, undefined, 'GET', 404)
	await outsider.call(path + '/segments?after_id=' + boundary, undefined, 'GET', 404)
	assert.deepEqual([...owner.errors, ...second.errors, ...outsider.errors], [])
	output(
		'PASS 103 stored segments across two devices, stable selection, forward cursor retry and private access',
	)
}
