import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { writeFileSync } from 'node:fs'
import { expect, visit } from './notebook-fixture.mjs'

export async function transcriptJob({
	actor,
	configureJobModel,
	legacy,
	open,
	output,
	peer,
	picture,
	transcript,
}) {
	const owner = await actor('mapper', 320)
	const device = await actor('mapper', 1440)
	const { page, context, call } = owner
	await configureJobModel(call)
	const article = 'The saved article is separate from the raw transcript.'
	const created = await call('/notes', { title: 'The complete river survey', content: article }, 'POST', 201)
	const path = '/notes/' + created.id
	const end = 105
	const marker = (id) => 'notebook-segment-' + String(id).padStart(3, '0')
	const text = (id) =>
		`fixture-tide ${`${marker(id)}. `.repeat(3)}${'Report the observed river stage. '.repeat(5)}`
	const recording = randomUUID()
	async function append(actor, id) {
		const receipt = await actor.call(
			path + '/segments/import',
			{
				client_id: randomUUID(),
				text: text(id),
				start_ms: 0,
				end_ms: 500,
				recording_id: recording,
				recording_started_at: '2026-07-14T01:00:00Z',
				recording_offset_ms: id * 1000,
				timezone: 'Asia/Shanghai',
			},
			'POST',
			201,
		)
		return receipt.segment
	}
	let last
	for (let id = 1; id <= end; id++) last = await append(owner, id)
	const activity = async () => (await call(path + '/organization')).job
	await open(owner, path)
	await expect(transcript(page, marker(end))).toBeVisible()
	await expect(transcript(page, marker(1))).toHaveCount(0)
	await expect(transcript(page, marker(end - 99))).toBeVisible()
	await expect(transcript(page, marker(end - 100))).toHaveCount(0)
	await picture(page, '320-tail-excludes-first-transcript-page')
	if (legacy) await page.getByRole('tab', { name: 'Article', exact: true }).tap()

	const button = (parent, name) => parent.getByRole('button', { name, exact: true })
	const organize = legacy ? page.locator('.note-organization__toggle') : button(page, 'Organize')
	const panel = page.locator(legacy ? '.note-organization' : '.organize')
	const writes = []
	page.on('request', (req) => {
		const url = new URL(req.url())
		if (req.method() !== 'GET' && url.pathname.startsWith('/api/v2' + path))
			writes.push(`${req.method()} ${url.pathname.slice(('/api/v2' + path).length)}`)
	})
	await organize.tap()
	const source = panel.locator('select').filter({ has: page.locator('option[value="transcript"]') })
	await expect(source).toHaveValue('transcript')
	const model = panel.locator('select').filter({ has: page.locator(`option[value="${peer.connection}"]`) })
	await model.selectOption(peer.connection)
	await button(panel, legacy ? 'Organize into an article' : 'Start job').tap()
	await expect.poll(async () => (await activity())?.status).toBe('running')
	const started = await activity()
	assert.equal(started.source, 'transcript')
	assert.equal(started.source_end_id, last.id)
	await picture(page, '320-active-job-for-full-transcript')

	const late = await append(device, end + 1)
	assert.ok(late.id > last.id)
	await visit(owner, '/notes', output)
	writeFileSync(peer.mode, 'release')
	await expect.poll(async () => (await activity())?.status, { timeout: 45_000 }).toBe('completed')
	const done = await activity()
	assert.equal(done.id, started.id)
	assert.equal(done.source_end_id, last.id)
	assert.ok(done.completed_steps > 2)
	assert.match(done.result, /Review the tide observations before deciding/)
	await visit(owner, path, output)
	await organize.tap()
	await expect(
		panel.getByText('Review the tide observations before deciding.', { exact: true }),
	).toBeVisible()
	if (!legacy) await expect(panel.getByText(`Transcript through segment #${last.id}`)).toBeVisible()
	await picture(page, '320-multipage-transcript-preview-after-return')
	const unchanged = await device.call(path)
	assert.equal(unchanged.content, article)
	assert.equal(unchanged.revision, created.revision)
	assert.equal(unchanged.segment_count, end + 1)
	await button(panel, legacy ? 'Append to article' : 'Append').tap()
	await button(page.getByRole('dialog'), legacy ? 'Apply this preview' : 'Confirm').tap()
	await expect.poll(async () => (await device.call(path)).content).toBe(`${article}\n\n${done.result}`)
	assert.deepEqual(writes, ['POST /organization', `POST /organization/${done.id}/apply`])
	const stored = await device.call(path)
	assert.equal(stored.revision, created.revision + 1)
	assert.equal(stored.segment_count, end + 1)
	const beyondSnapshot = await device.call(`${path}/segments?after_id=${last.id}&per_page=100`)
	assert.deepEqual(
		beyondSnapshot.items.map(({ id, text }) => [id, text]),
		[[late.id, late.text]],
	)
	assert.deepEqual(owner.errors, [])
	assert.deepEqual(device.errors, [])
	await device.context.close()
	await context.close()
	output(
		'PASS organized all original pages to the fixed last segment, excluded the other device’s late insert and applied after preview',
	)
}
