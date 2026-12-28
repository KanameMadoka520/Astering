import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { base, expect, launch, account, session, shot } from './notebook-fixture.mjs'

const browser = await launch()
const owner = await account()
const outsider = await account('zh-CN')
const title = 'Harbor archive · 钟表与现场记录'
const intro = '## Original article\n\nThe northern walkway opens at dawn.'
const note = await owner.call('/notes', { title, content: intro }, { status: 201 })
const path = '/notes/' + note.id
const segmentPath = path + '/segments'
await owner.call(
	segmentPath,
	{
		client_id: randomUUID(),
		text: 'Capture date unknown in the historical record.',
		start_ms: 0,
		end_ms: 2000,
	},
	{ status: 201 },
)
const clock = {
	client_id: randomUUID(),
	text: 'Synthetic capture at a known second.',
	start_ms: 1000,
	end_ms: 3000,
	recording_id: randomUUID(),
	recording_started_at: '2026-11-09T07:08:09.123Z',
	recording_offset_ms: 1000,
	timezone: 'Asia/Shanghai',
	append_to_article: true,
}
const receipt = await owner.call(segmentPath + '/import', clock, { status: 201 })
assert.equal(receipt.segment.captured_at, '2026-11-09T07:08:10.123Z')
assert.equal(
	(await owner.call(segmentPath + '/import', clock, { status: 201 })).segment.id,
	receipt.segment.id,
)
assert.equal(receipt.segment.start_ms, 3000)
const { context, page, errors } = await session(browser, { width: 320, height: 640 }, owner.credentials)
let changes = 0
let messages = 0
page.on('request', (req) => {
	if (req.method() === 'POST' && /\/conversations\/[^/]+\/messages$/.test(new URL(req.url()).pathname)) {
		messages++
	}
})

try {
	const button = (name) => page.getByRole('button', { name, exact: true })
	const transcript = () => page.getByRole('button', { name: /^Transcript/ })
	const article = page.getByRole('textbox', { name: 'Article' })
	const rows = page.locator('[data-segment]')
	await page.goto(base + path)
	await expect(article).toHaveValue(/Original article[\s\S]*15:08:10[\s\S]*Synthetic capture/)
	await expect(article).toBeInViewport({ ratio: 0.27 })
	await shot(page, '01-article-320')
	await transcript().click()
	await expect(rows).toHaveCount(2)
	await expect(rows.nth(0)).toContainText('Capture time unknown')
	await expect(rows.nth(1)).toContainText('15:08:10')
	await expect(article).toBeHidden()
	await shot(page, '02-capture-clock-320')
	await transcript().focus()
	await page.keyboard.press('Home')
	await expect(button('Edit')).toBeFocused()
	await expect(article).toBeVisible()

	// Imports may advance the stored article while a local edit remains unsaved.
	await article.fill('A personal notebook draft must survive.')
	await owner.call(
		segmentPath + '/import',
		{
			...clock,
			client_id: randomUUID(),
			text: 'A later confirmed sentence.',
			start_ms: 4000,
			end_ms: 5000,
			recording_offset_ms: 4000,
		},
		{ status: 201 },
	)
	await button('Save').click()
	await expect(page.getByText('Version conflict', { exact: true })).toBeVisible()
	await expect(article).toHaveValue('A personal notebook draft must survive.')
	await button('Compare').click()
	const compare = page.getByRole('dialog', { name: 'Compare versions' })
	await expect(compare.getByRole('textbox', { name: 'Server article' })).toHaveValue(
		/A later confirmed sentence/,
	)
	await expect(compare.getByRole('textbox', { name: 'Draft article' })).toHaveValue(
		'A personal notebook draft must survive.',
	)
	await shot(page, '03-conflict-320')
	await compare.getByRole('button', { name: 'Keep draft' }).click()
	await button('Save').click()
	await expect(page.getByText('Saved', { exact: true })).toBeVisible()
	assert.equal((await owner.call(path)).content, 'A personal notebook draft must survive.')

	// A user-entered segment whose response is lost reuses its client ID on retry.
	const ids = []
	await page.route('**/api/v2' + segmentPath, async (route) => {
		if (route.request().method() !== 'POST') return route.continue()
		ids.push(route.request().postDataJSON().client_id)
		if (ids.length > 1) return route.continue()
		const committed = await route.fetch()
		assert.equal(committed.status(), 201)
		await route.abort('failed')
	})
	await transcript().click()
	await button('Add segment manually').click()
	const manual = page.getByRole('dialog', { name: 'Add segment manually' })
	await manual.getByRole('textbox', { name: 'Segment text' }).fill('Manual note after interrupted receipt.')
	await manual.getByLabel('Capture date and time (optional)').fill('2026-11-09T18:35')
	await manual.getByRole('checkbox', { name: 'Also append to the article' }).check()
	await manual.getByRole('button', { name: 'Save segment' }).click()
	await expect(manual).toContainText('Retry reuses the segment ID')
	await manual.getByRole('button', { name: 'Retry' }).click()
	await expect(manual).toHaveCount(0)
	assert.equal(ids.length, 2)
	assert.equal(ids[0], ids[1])
	await expect(rows).toHaveCount(4)
	await expect(rows.last()).toContainText('18:35:00')

	// The long-job state lives independently of the displayed modal. A shared
	// model must be selected by the user. The fixture never contacts a model.
	const orgPath = path + '/organization'
	const result = '## Organized fixture\n\nReview the first observation.'
	const job = {
		id: 173,
		note_id: note.id,
		attempt: 1,
		status: 'running',
		source: 'transcript',
		model: 'Synthetic organization',
		source_bytes: 4200,
		processed_bytes: 1000,
		source_end_id: Number(await rows.last().getAttribute('data-segment')),
	}
	let currentJob
	let applyRequests = 0
	await page.route('**/api/v2/ai/settings', (route) =>
		route.fulfill({
			json: {
				connections: [],
				shared_connections: [
					{
						id: 'shared-fixture',
						name: 'Shared fixture',
						model: 'Synthetic organization',
						kind: 'chat',
						shared_by: 'fixture-operator',
					},
				],
			},
		}),
	)
	await page.route('**/api/v2' + orgPath + '**', async (route) => {
		const req = route.request()
		const end = new URL(req.url()).pathname.slice(7 + orgPath.length)
		if (!end && req.method() === 'GET') return route.fulfill({ json: { job: currentJob } })
		if (!end) {
			assert.deepEqual(req.postDataJSON(), { connection_id: 'shared-fixture', source: 'transcript' })
			currentJob = job
			changes++
			return route.fulfill({ status: 201, json: { job } })
		}
		if (end === '/' + job.id + '/apply') {
			applyRequests++
			const body = req.postDataJSON()
			assert.equal(body.mode, 'append')
			const current = await owner.call(path)
			if (body.expected_revision !== current.revision) {
				return route.fulfill({ status: 409, json: { detail: 'note_conflict' } })
			}
			const updated = await owner.call(
				path,
				{
					title: current.title,
					pinned: current.pinned,
					content: current.content + '\n\n' + result,
					expected_revision: current.revision,
				},
				{ method: 'PUT' },
			)
			return route.fulfill({ status: 201, json: updated })
		}
		if (end === '/' + job.id + '/control') {
			assert.equal(req.postDataJSON().action, 'discard')
			currentJob = undefined
			return route.fulfill({ json: {} })
		}
		throw new Error('Unexpected organization request')
	})

	const organization = page.getByRole('dialog', { name: 'Organize with Arona' })
	await button('Organize').click()
	await expect(organization.getByLabel('Language model')).toHaveValue('')
	await expect(organization.getByText(/fixture-operator/)).toHaveCount(1)
	await expect(organization.getByRole('button', { name: 'Start job' })).toBeDisabled()
	await organization.getByLabel('Language model').selectOption('shared-fixture')
	await organization.getByRole('button', { name: 'Start job' }).click()
	await expect(organization).toContainText('The job continues when you leave.')
	await expect(organization.getByRole('progressbar')).toHaveAttribute('value', '1000')
	await shot(page, '04-organizing-320')
	await organization.getByRole('button', { name: 'Close' }).click()
	await button('Back to notes').click()
	await page.waitForURL(base + '/notes')
	currentJob = { ...job, status: 'completed', result, processed_bytes: 4200 }
	await page.locator('a[data-note="' + note.id + '"]').click()
	await button('Organize').click()
	await expect(organization.getByText('Review the first observation.')).toBeVisible()
	assert.equal(changes, 1)
	assert.equal(applyRequests, 0)
	await organization.getByRole('button', { name: 'Append', exact: true }).click()
	const prior = await owner.call(path)
	const concurrent = await owner.call(
		path,
		{
			title,
			content: prior.content + '\n\nCross-window edit.',
			expected_revision: prior.revision,
		},
		{ method: 'PUT' },
	)
	await organization.getByRole('button', { name: 'Confirm' }).click()
	await expect(organization).toContainText('Article or job changed. Refresh first.')
	assert.equal((await owner.call(path)).content, concurrent.content)
	await organization.getByRole('button', { name: 'Append', exact: true }).click()
	await organization.getByRole('button', { name: 'Confirm' }).click()
	await expect(organization).toHaveCount(0)
	const adopted = await owner.call(path)
	assert.equal(adopted.content, concurrent.content + '\n\n' + result)
	assert.equal(adopted.revision, concurrent.revision + 1)
	await expect(article).toHaveValue(adopted.content)
	await button('Organize').click()
	await organization.getByRole('button', { name: 'Discard job', exact: true }).click()
	await organization.getByRole('button', { name: 'Confirm' }).click()
	await expect(organization.getByRole('button', { name: 'Start job' })).toBeVisible()
	assert.equal((await owner.call(path)).content, adopted.content)
	await organization.getByRole('button', { name: 'Close' }).click()
	assert.equal((await owner.call(segmentPath)).total, 4)

	await button('More actions').click()
	const download = page.waitForEvent('download')
	await page
		.getByRole('dialog', { name: 'Note information' })
		.getByRole('button', { name: 'Export MD' })
		.click()
	const markdown = await download
	assert.match(markdown.suggestedFilename(), /\.md$/)
	const exported = []
	for await (const chunk of await markdown.createReadStream()) exported.push(chunk)
	assert.equal(Buffer.concat(exported).toString('utf8'), '# ' + title + '\n\n' + adopted.content + '\n')

	await page.setViewportSize({ width: 1366, height: 820 })
	await transcript().click()
	await expect(page.getByRole('region', { name: 'Raw transcript' })).toBeFocused()
	await expect(article).toBeVisible()
	await shot(page, '05-split-edit-1366')
	await button('Select page').click()
	await button('Ask Arona').click()
	const handoff = page.getByRole('dialog', { name: 'Ask Arona' })
	await expect(handoff.getByRole('textbox', { name: 'Chat draft' })).toHaveValue(
		/Synthetic capture at a known second/,
	)
	assert.ok((await handoff.getByRole('textbox', { name: 'Chat draft' }).inputValue()).includes(path))
	await shot(page, '06-handoff-1366')
	await handoff.getByRole('button', { name: 'Open draft' }).click()
	await expect.poll(() => page.url()).toContain('/ai?source=notes')
	assert.ok(!decodeURIComponent(page.url()).includes(title))
	await expect(page.locator('textarea').first()).toHaveValue(/Synthetic capture at a known second/)
	assert.ok((await page.locator('textarea').first().inputValue()).includes(path))
	assert.equal(messages, 0)

	const visitor = await session(browser, { width: 390, height: 844, language: 'zh-CN' }, outsider.credentials)
	try {
		await visitor.page.goto(base + path + '?section=transcript')
		await expect(visitor.page.getByText('笔记不存在或当前账号没有查看权限。')).toBeVisible()
		await expect(visitor.page.locator('.recorder')).toHaveCount(0)
		await expect(visitor.page.getByText(title)).toHaveCount(0)
		await outsider.call(path, undefined, { status: 404 })
		await outsider.call(segmentPath, undefined, { status: 404 })
		await shot(visitor.page, '07-private-note-denied-390')
		assert.deepEqual(visitor.errors, [])
	} finally {
		await visitor.context.close()
	}
	assert.deepEqual(errors, [])
	console.log(
		'Private note workflow: capture clock, retained draft, idempotent retry, job leave/reopen and revision guard, split edit and draft handoff.',
	)
} catch (error) {
	await shot(page, 'failure').catch(() => {})
	console.error({ errors, jobStarts: changes })
	throw error
} finally {
	await context.close()
	await browser.close()
}
