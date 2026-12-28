import assert from 'node:assert/strict'
import { writeFileSync } from 'node:fs'
import { expect, visit } from './notebook-fixture.mjs'

const button = (parent, name) => parent.getByRole('button', { name, exact: true })
const raw = 'Unchanged raw source for the shared-model job.'
const content =
	'Record sample readings for fixture-tide. Keep the original account of the conditions.\n\n'.repeat(250)
const result = '# Notes from fixture-tide\n\nReview the tide observations before deciding.'

export async function sharedJobJourney(owner, recipient, { legacy, picture, output, add, peer }) {
	const { page, context, call } = recipient
	const ownerSettings = await owner.call('/ai/settings', {
		connections: [
			{
				id: peer.connection,
				name: 'Isolated organization model',
				model: 'notebook-organizer',
				kind: 'chat',
				protocol: 'openai-chat',
				api_key: peer.key,
				base_url: peer.base,
				context_window: 12000,
				max_output_tokens: 2048,
				input_types: ['text'],
			},
		],
		assistant: peer.connection,
		cleanup: peer.connection,
		transcription: '',
		persona: 'none',
	})
	const control = ownerSettings.share_controls?.find((row) => row.connection_id === peer.connection)
	assert.ok(control, 'synthetic account may share its own organization connection')
	const { id, username } = await call('/user')
	await call('/ai/settings', {
		connections: [],
		assistant: '',
		transcription: '',
		cleanup: '',
		persona: 'none',
	})
	const grant = await owner.call(
		'/ai/connection-shares',
		{
			connection_id: peer.connection,
			version: control.version,
			recipients: [{ id, username }],
			days: 1,
			allow_automations: false,
		},
		'POST',
		201,
	)
	assert.equal(grant.added, 1)
	const me = await call('/ai/settings')
	assert.equal((me.connections ?? []).length, 0)
	const [shared] = me.shared_connections
	assert.equal(me.shared_connections.length, 1)
	assert.match(shared.id, /^shared-[0-9a-f-]+$/)
	assert.ok(!JSON.stringify(me).includes(peer.key))
	for (const field of ['api_key', 'base_url', 'user_id']) assert.ok(!(field in shared))
	const note = await call('/notes', { title: 'Notebook shared model test', content }, 'POST', 201)
	const path = '/notes/' + note.id
	await add(recipient, path, raw)
	const usage = async (viewer) => (await viewer.call('/user/storage')).note_organization_bytes
	const [ownerUsage, recipientUsage] = await Promise.all([usage(owner), usage(recipient)])
	for (const bytes of [ownerUsage, recipientUsage]) assert.equal(typeof bytes, 'number')
	const activity = async () => (await call(path + '/organization')).job
	const writes = []
	page.on('request', (request) => {
		const url = new URL(request.url())
		if (request.method() === 'POST' && url.pathname.startsWith('/api/v2' + path + '/organization'))
			writes.push(request.postDataJSON())
	})
	async function reopen() {
		await visit(recipient, path, output)
		if (legacy) await page.locator('.note-organization__toggle').click()
		else await button(page, 'Organize').click()
		const panel = page.locator(legacy ? '.note-organization' : '.organize')
		await expect(panel).toBeVisible()
		return panel
	}
	const panel = await reopen()
	const model = panel.getByLabel(legacy ? 'Organization model' : 'Language model')
	const provider = model.locator(`option[value="${shared.id}"]`)
	await expect(provider).toContainText('mapper')
	await expect(model).toHaveValue('')
	const start = button(panel, legacy ? 'Organize into an article' : 'Start job')
	await expect(start).toBeDisabled()
	assert.equal(Boolean(await activity()), false)
	assert.deepEqual(writes, [])
	await picture(page, '390-shared-model-waits-for-selection')
	const source = panel.locator('select').filter({ has: page.locator('option[value=article]') })
	await source.selectOption('article')
	await model.selectOption(shared.id)
	await start.click()
	await expect.poll(async () => (await activity())?.status).toBe('running')
	const working = await activity()
	assert.deepEqual(writes, [{ connection_id: shared.id, source: 'article' }])
	await owner.call(path, undefined, 'GET', [403, 404])
	await owner.call(path + '/organization', undefined, 'GET', [403, 404])
	await owner.call(
		path + '/organization/' + working.id + '/control',
		{ action: 'cancel' },
		'POST',
		[403, 404],
	)
	await visit(recipient, '/notes', output)
	writeFileSync(peer.mode, 'release')
	await expect.poll(async () => (await activity())?.status, { timeout: 35_000 }).toBe('completed')
	assert.ok((await activity()).completed_steps > 2)
	assert.equal((await call(path)).content, content)
	assert.ok((await usage(recipient)) > recipientUsage)
	assert.equal(await usage(owner), ownerUsage)
	await reopen()
	await expect(panel.getByText('Review the tide observations before deciding.')).toBeVisible()
	await picture(page, '390-shared-model-tls-preview')
	await button(panel, legacy ? 'Append to article' : 'Append').click()
	const applied = page.waitForResponse(
		(response) =>
			response.request().method() === 'POST' &&
			response.url().endsWith(path + '/organization/' + working.id + '/apply'),
	)
	await button(page.getByRole('dialog'), legacy ? 'Apply this preview' : 'Confirm').click()
	assert.ok((await applied).ok())
	const stored = await call(path)
	assert.ok(
		stored.content === content + '\n\n' + result,
		'append preserves all original article and adds the reviewed result',
	)
	assert.equal(stored.segment_count, 1)
	await reopen()
	await button(panel, legacy ? 'Discard preview and checkpoints' : 'Discard job').click()
	await button(page.getByRole('dialog'), legacy ? 'Discard preview and checkpoints' : 'Confirm').click()
	await expect.poll(async () => Boolean(await activity())).toBe(false)
	assert.equal(await usage(recipient), recipientUsage)
	assert.equal(await usage(owner), ownerUsage)
	assert.equal((await call(path)).content, stored.content)
	assert.equal((await call(path + '/segments')).items[0].text, raw)
	await owner.call('/ai/connection-shares/' + shared.id.replace(/^shared-/, ''), undefined, 'DELETE', 204)
	await reopen()
	await expect(provider).toHaveCount(0)
	await expect(start).toBeDisabled()
	await call(path + '/organization', { connection_id: shared.id, source: 'article' }, 'POST', [400, 403, 404])
	assert.equal(Boolean(await activity()), false)
	await picture(page, '390-shared-model-revoked')
	assert.deepEqual([...owner.errors, ...recipient.errors], [])
	await owner.context.close()
	await context.close()
	output(
		'PASS shared model requires selection, applies separately, charges only recipient and leaves original text after discard and revoke',
	)
}
