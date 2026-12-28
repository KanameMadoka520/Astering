import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { expect, visit } from './notebook-fixture.mjs'

export async function transcriptClock({ actor, legacy, picture, output }) {
	const owner = await actor('mapper', 320)
	const { page, context, call } = owner
	const zone = (timezone) =>
		call(
			'/user/settings/general',
			{ frontend_settings: { live_notes_timezone: timezone } },
			'PATCH',
			[200, 204],
		)
	const articleContent = 'Weather log.'
	const note = await call('/notes', { title: 'The repeated hour', content: articleContent }, 'POST', 201)
	const path = '/notes/' + note.id
	const observations = [
		{
			text: 'The patrol reports the first reading.',
			instant: '2026-11-01T05:30:00Z',
			ny: /01:30:00.*GMT-4/,
			utc: /05:30:00.*GMT/,
		},
		{
			text: 'The patrol reports the second reading.',
			instant: '2026-11-01T06:30:00Z',
			ny: /01:30:00.*GMT-5/,
			utc: /06:30:00.*GMT/,
		},
	]
	const unknown = 'The time of the historic report is unknown.'
	await call(
		path + '/segments',
		{ client_id: randomUUID(), text: unknown, start_ms: 0, end_ms: 6000 },
		'POST',
		201,
	)
	for (const row of observations) {
		const receipt = await call(
			path + '/segments/import',
			{
				client_id: randomUUID(),
				text: row.text,
				start_ms: 8000,
				end_ms: 16000,
				recording_id: randomUUID(),
				recording_started_at: row.instant,
				recording_offset_ms: 0,
				timezone: 'Asia/Shanghai',
			},
			'POST',
			201,
		)
		assert.equal(Date.parse(receipt.segment.captured_at), Date.parse(row.instant))
		assert.equal(receipt.segment.timezone, 'Asia/Shanghai')
	}
	const button = (parent, name) => parent.getByRole('button', { name, exact: true })
	const rows = page.locator(legacy ? '.note-transcript' : '[data-segment]')
	const named = (value) => rows.filter({ has: page.getByText(value, { exact: true }) })
	const open = async () => {
		await visit(owner, path + (legacy ? '' : '?section=transcript'), output)
		if (legacy) await page.getByRole('tab', { name: /^Raw transcript/ }).tap()
		await expect(rows).toHaveCount(3)
	}
	const writes = []
	page.on('request', (req) => {
		const url = new URL(req.url())
		if (req.method() !== 'GET' && url.pathname.startsWith('/api/v2' + path)) writes.push(req.method())
	})
	async function verifyClocks(format) {
		for (const row of observations) {
			const time = named(row.text).locator('time[datetime]')
			await expect(time).toHaveText(row[format])
			assert.equal(Date.parse(await time.getAttribute('datetime')), Date.parse(row.instant))
		}
		await expect(named(unknown)).toContainText(legacy ? 'Recording date unknown' : 'Capture time unknown')
		await expect(named(unknown).locator('time[datetime]')).toHaveCount(0)
	}
	await zone('America/New_York')
	await open()
	await verifyClocks('ny')
	await picture(page, '320-clock-fall-back-distinct-offsets')
	const transcript = page.locator(legacy ? '#note-transcript-panel' : '.workspace .transcript')
	await button(transcript, legacy ? 'Select this page' : 'Select page').tap()
	await button(transcript, legacy ? 'Work with Arona' : 'Ask Arona').tap()
	const dialog = page.getByRole('dialog')
	const draft = dialog.getByRole('textbox', { name: legacy ? 'Selected source text' : 'Chat draft' })
	await expect(draft).toBeVisible()
	const quote = await draft.inputValue()
	const quotedLine = (text) =>
		quote
			.split('\n')
			.find((line) => line.endsWith(text))
			?.trim()
	assert.match(quotedLine(unknown), /^\[00:00–00:06\] /)
	for (const row of observations) assert.match(quotedLine(row.text), row.ny)
	await picture(page, '320-clock-in-unsent-draft')
	await button(dialog, legacy ? 'Cancel' : 'Close').tap()
	await button(transcript, legacy ? 'Add to article' : 'Append').tap()
	const article = page.getByRole('textbox', { name: legacy ? 'Article in Markdown' : 'Article', exact: true })
	const savedContent =
		articleContent + '\n\n' + [unknown, ...observations.map((row) => row.text)].map(quotedLine).join('\n\n')
	await expect(article).toHaveValue(savedContent)
	assert.deepEqual(writes, [])
	assert.equal((await call(path)).content, articleContent)
	const saved = page.waitForResponse(
		(response) =>
			response.request().method() === 'PUT' && new URL(response.url()).pathname === '/api/v2' + path,
	)
	await button(page.locator(legacy ? '.note-editor__actions' : '.workspace'), 'Save').tap()
	assert.equal((await saved).status(), 200)
	assert.deepEqual(writes, ['PUT'])
	const savedRow = await call(path)
	assert.equal(savedRow.content, savedContent)
	assert.equal(savedRow.revision, note.revision + 1)
	await zone('UTC')
	await open()
	await verifyClocks('utc')
	await picture(page, '320-clock-same-segments-in-utc')
	assert.equal((await call(path)).content, savedContent)
	assert.deepEqual(writes, ['PUT'])
	assert.deepEqual(owner.errors, [])
	await context.close()
	output(
		'PASS retained original instants; repeated New York hour, UTC redraw, unknown capture and one explicit quote write',
	)
}
