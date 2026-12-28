import assert from 'node:assert/strict'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { expect } from '@playwright/test'
import { api, base, browser, chats, english, evidence, login, sameOrigin, users } from './arona-flow-lab.mjs'

const original = 'Original private field log.'
const revised = 'Field log verified by the assistant.'
const finished = 'The field log was updated while you were away.'
const editorDraft = 'My unsaved local edits to the field log.'
const otherDraft = 'My private draft in the other conversation.'
const mode = process.env.ARONA_PRIVATE_MODE
assert.ok(mode?.endsWith('/peer/mode'))

const context = await browser.newContext({
	baseURL: base,
	locale: 'en',
	viewport: { width: 390, height: 900 },
	serviceWorkers: 'block',
})
const outsider = await browser.newContext({ baseURL: base })
const page = await context.newPage()
page.setDefaultTimeout(12000)
const issues = []
page.on('pageerror', (error) => issues.push(error.name))
await sameOrigin(context, issues)
await english(page, users[0].uid)
try {
	const headers = await login(context, users[0])
	const otherHeaders = await login(outsider, users[1])
	async function call(path, body, expected = [200, 201]) {
		const response = await context.request.fetch(path, {
			method: body ? 'POST' : 'GET',
			headers,
			data: body,
		})
		assert.ok(expected.includes(response.status()), `${path} HTTP ${response.status()}`)
		return response.json()
	}
	const note = await call(api + '/notes', { title: 'Field log', content: original })
	const chat = await call(chats, { title: 'Field log review' })
	const other = await call(chats, { title: 'Another conversation' })
	const notes = '/notes/' + note.id
	const resource = api + notes
	const detail = chats + '/' + chat.id
	const update = { id: note.id, expected_revision: note.revision, content: revised }
	const preferences = api + '/ai/preferences'
	const before = await call(preferences)
	await call(preferences, {
		revision: before.revision,
		default_profile: 'custom-only-notes',
		profiles: [
			{
				id: 'custom-only-notes',
				name: 'Review the private field log',
				options: {
					connection_id: 'arona-fixture',
					mode: 'write',
					approval: 'review',
					max_rounds: 6,
					max_operations: 8,
					timeout_seconds: 45,
					tool_modules: { notes: 'write', compass: 'off', project_tasks: 'off' },
				},
			},
		],
	})
	assert.ok([403, 404].includes((await outsider.request.get(resource, { headers: otherHeaders })).status()))
	assert.ok([403, 404].includes((await outsider.request.get(detail, { headers: otherHeaders })).status()))
	const turn = async () => (await call(detail)).turns?.at(-1)
	await page.goto(base + notes, { waitUntil: 'domcontentloaded' })
	const editor = page.getByRole('textbox', { name: 'Article', exact: true })
	const form = page.locator('input[autocomplete=username]')
	await form.or(editor).waitFor()
	if (await form.isVisible()) {
		await form.fill(users[0].username)
		await page.locator('#password').fill(users[0].password)
		await page.locator('button[type=submit]').click()
	}
	await expect(editor).toHaveValue(original)
	await page.route(base + resource, (route) =>
		route.request().method() === 'PUT' ? route.abort('failed') : route.fallback(),
	)
	await editor.fill(editorDraft)
	await page.getByRole('button', { name: 'Save', exact: true }).click()
	await expect(page.getByText('Save unconfirmed. Your draft is retained. Retry to check.')).toBeVisible()
	let navigations = 0
	let accepts = 0
	let readReceipts = 0
	const streams = []
	page.on('request', (request) => {
		if (request.isNavigationRequest() && request.frame() === page.mainFrame()) navigations++
		if (request.url() === base + detail + '/review') accepts++
		if (request.url() === base + detail + '/read') readReceipts++
	})
	page.on('response', (response) => {
		if (response.url().startsWith(base + detail + '/events')) {
			streams.push([response.status(), response.headers()['content-type']])
		}
	})
	const launch = page.getByRole('button', { name: 'Open Arona panel' })
	const dock = page.getByRole('dialog', { name: 'Arona panel', exact: true })
	const history = dock.getByRole('button', { name: 'Conversation history' })
	const reset = dock.getByRole('button', { name: 'Minimize', exact: true })
	const input = dock.locator('.ar-composer textarea')
	const entry = (id) => dock.locator(`.ar-entry a[href*="${id}"]`)
	const find = async (id) => {
		await history.click()
		await entry(id).click()
	}
	await launch.click()
	await find(chat.id)
	await input.fill(`Update fixture note ${note.id} from revision ${note.revision}.`)
	await dock.getByRole('button', { name: 'Send', exact: true }).click()
	await dock.getByRole('button', { name: 'Review changes', exact: true }).click()
	const review = page.getByRole('dialog', { name: 'Review changes', exact: true })
	await expect(review).toContainText('update_note')
	assert.deepEqual(JSON.parse(await review.getByRole('textbox', { name: 'Arguments' }).inputValue()), update)
	const waiting = await turn()
	assert.equal(waiting.status, 'awaiting_approval')
	assert.deepEqual(JSON.parse(waiting.result.pending.arguments), update)
	const unapproved = await call(resource)
	assert.equal(unapproved.revision, note.revision)
	assert.equal(unapproved.content, original)
	await page.screenshot({ path: join(evidence, 'note-review.png') })
	await review.getByRole('button', { name: 'Approve', exact: true }).click()
	await expect(review).toHaveCount(0)
	await find(other.id)
	await input.fill(otherDraft)
	await reset.click()
	await expect(dock).toHaveCount(0)
	await expect.poll(async () => (await call(resource)).content).toBe(revised)
	assert.equal((await call(resource)).revision, note.revision + 1)
	await expect(page.getByText('The server has a new version. Autosave paused. Draft retained.')).toBeVisible()
	await expect(editor).toHaveValue(editorDraft)
	await page.getByRole('button', { name: 'Compare', exact: true }).click()
	await expect(page.getByRole('textbox', { name: 'Server article' })).toHaveValue(revised)
	await expect(page.getByRole('textbox', { name: 'Draft article' })).toHaveValue(editorDraft)
	await page.screenshot({ path: join(evidence, 'note-compare.png') })
	await page.getByRole('button', { name: 'Keep draft', exact: true }).click()
	await launch.click()
	await expect(input).toHaveValue(otherDraft)
	await history.click()
	await expect(entry(chat.id)).toContainText('Working')
	await entry(chat.id).click()
	await expect.poll(async () => (await turn()).status).toBe('running')
	await expect(dock.getByRole('button', { name: 'Stop', exact: true })).toBeVisible()
	await find(other.id)
	await expect(input).toHaveValue(otherDraft)
	await reset.click()
	await writeFile(mode, 'release')
	await expect.poll(async () => (await turn()).status).toBe('completed')
	const unread = await call(detail)
	assert.equal(unread.unread, true)
	assert.equal(unread.turns.at(-1).result.reply, finished)
	assert.equal(readReceipts, 0)
	const proof = unread.turns.at(-1).result.operations.find((row) => row.id === waiting.result.pending.id)
	assert.equal(proof.status, 'succeeded')
	assert.equal(proof.verified, true)
	await launch.click()
	await history.click()
	await expect(entry(chat.id)).toContainText('Unread')
	await page.screenshot({ path: join(evidence, 'note-unread.png') })
	await entry(chat.id).click()
	await expect(dock.getByText(finished, { exact: true })).toBeVisible()
	const receipt = dock.locator('[data-receipt="note"]')
	await expect(receipt).toHaveCount(1)
	await expect(receipt.getByRole('link')).toHaveAttribute('href', notes)
	await expect.poll(async () => (await call(detail)).unread).toBe(false)
	assert.equal((await call(resource)).content, revised)
	assert.equal((await call(resource)).revision, note.revision + 1)
	assert.equal(navigations, 0)
	assert.equal(accepts, 1)
	assert.ok(streams.some(([status, type]) => status === 200 && type?.startsWith('text/event-stream')))
	assert.deepEqual(issues, [])
	console.log(
		'PASS real Rust tool approval, live note refresh, work on return, and background unread receipt',
		390,
	)
} catch (error) {
	await page.screenshot({ path: join(evidence, 'tools-failure.png') })
	throw error
} finally {
	await writeFile(mode, 'release')
	await context.close()
	await outsider.close()
	await browser.close()
}
