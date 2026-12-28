import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { expect } from '@playwright/test'
import {
	api,
	base,
	browser,
	chats,
	engine,
	english,
	evidence,
	login,
	sameOrigin,
	users,
} from './arona-flow-lab.mjs'

const context = await browser.newContext({
	baseURL: base,
	locale: 'en',
	viewport: { width: 390, height: 900 },
	isMobile: engine === 'webkit',
	hasTouch: engine === 'webkit',
	serviceWorkers: 'block',
})
const outsider = await browser.newContext({
	baseURL: base,
	locale: 'en',
	viewport: { width: 390, height: 900 },
	serviceWorkers: 'block',
})
const page = await context.newPage()
const issues = []
const notes = `${api}/notes`
const original = 'Original private field log.'
const draft = 'A separate unsaved survey draft.'
const privateBody = 'Unshared note marker.'
const article = page.getByRole('textbox', { name: 'Article', exact: true })
const unavailable = 'This note does not exist or is unavailable.'
const preserved = 'Note deleted. Your draft is still in this tab.'
const recovery = page.getByRole('textbox', { name: 'Draft article', exact: true })
const pendingWrite = Promise.withResolvers()
const sendWrite = Promise.withResolvers()
const postedReview = Promise.withResolvers()
const showReview = Promise.withResolvers()
page.setDefaultTimeout(14_000)
page.on('pageerror', (error) => issues.push(error.name))

try {
	await sameOrigin(context, issues)
	await sameOrigin(outsider, issues)
	await english(page, users[0].uid)
	const headers = await login(context, users[0])
	const otherHeaders = await login(outsider, users[1])
	async function call(path, body, owner = headers) {
		const response = await context.request.fetch(path, {
			method: body ? 'POST' : 'GET',
			headers: owner,
			data: body,
		})
		assert.ok([200, 201].includes(response.status()), `${path} HTTP ${response.status()}`)
		return response.json()
	}
	const target = (title, content = original, owner) => call(notes, { title, content, pinned: false }, owner)
	const clean = await target('Clean open note')
	const adjacent = await target('Another note')
	const dirty = await target('Open note with draft')
	const unverified = await target('Note deleted independently')
	const privateNote = await target('Private note', privateBody, otherHeaders)
	const requestPath = (id) => `${notes}/${id}`
	const notePage = (id) => `${base}/notes/${id}`
	const chat = await call(chats, { title: 'Reviewed note deletion' })
	const chatPath = `${chats}/${chat.id}`
	const preferences = `${api}/ai/preferences`
	await call(preferences, {
		revision: (await call(preferences)).revision,
		default_profile: 'custom-notes-off',
		profiles: ['off', 'write'].map((level) => ({
			id: `custom-notes-${level}`,
			name: `Notes ${level}`,
			options: {
				mode: 'write',
				approval: 'review',
				allow_delete: true,
				connection_id: 'arona-fixture',
				max_rounds: 10,
				max_operations: 10,
				timeout_seconds: 45,
				tool_modules: { notes: level, compass: 'off', project_tasks: 'off' },
			},
		})),
	})
	const read = (id, owner = headers) => context.request.get(requestPath(id), { headers: owner })
	assert.ok([403, 404].includes((await read(privateNote.id)).status()))
	assert.ok([403, 404].includes((await read(clean.id, otherHeaders)).status()))
	const streams = []
	const unrelatedReads = []
	let writes = 0
	page.on('response', (response) => {
		if (new URL(response.url()).pathname === chatPath + '/events')
			streams.push(response.headers()['content-type'])
	})
	page.on('request', (request) => {
		const path = new URL(request.url()).pathname
		if (path === requestPath(dirty.id) && request.method() === 'PUT') writes++
		if (request.method() === 'GET' && /\/api\/v2\/(tasks(?:\/|$)|projects\/\d+\/views\/)/.test(path))
			unrelatedReads.push(path)
	})
	await page.goto(notePage(clean.id))
	const form = page.locator('input[autocomplete=username]')
	await form.or(article).first().waitFor()
	if (await form.isVisible()) {
		await form.fill(users[0].username)
		await page.locator('#password').fill(users[0].password)
		await page.locator('button[type=submit]').click()
	}
	await expect(article).toHaveValue(original)
	const launcher = page.getByRole('button', { name: 'Open Arona panel' })
	const dock = page.getByRole('dialog', { name: 'Arona panel', exact: true })
	const profile = page.getByRole('dialog', { name: 'Profile and model', exact: true })
	const review = page.getByRole('dialog', { name: 'Review changes', exact: true })
	const minimize = dock.getByRole('button', { name: 'Minimize', exact: true })
	const turn = async () => (await call(chatPath)).turns?.at(-1)
	async function openChat() {
		await launcher.click()
		await dock.getByRole('button', { name: 'Conversation history', exact: true }).click()
		await dock.locator(`.ar-entry a[href*="${chat.id}"]`).click()
	}
	async function choose(level) {
		await dock.getByRole('button', { name: 'Choose profile and model', exact: true }).click()
		await profile
			.getByRole('combobox', { name: 'Profile', exact: true })
			.selectOption(`custom-notes-${level}`)
		await profile.getByRole('button', { name: 'Close', exact: true }).click()
	}
	async function send(scenario, note) {
		await dock
			.locator('.ar-composer textarea')
			.fill(`Note deletion ${scenario} ${note.id} revision ${note.revision} outside ${privateNote.id}.`)
		await dock.getByRole('button', { name: 'Send', exact: true }).click()
	}
	async function finish(scenario) {
		await expect(dock.getByText(`The ${scenario} deletion check finished.`, { exact: true })).toBeVisible()
		await minimize.click()
	}
	async function approve(scenario, note, beforeReceipt) {
		await send(scenario, note)
		await dock.getByRole('button', { name: 'Review changes', exact: true }).click()
		await expect(review).toContainText('delete_note')
		const pending = (await turn()).result.pending
		assert.equal(pending.tool, 'delete_note')
		assert.deepEqual(JSON.parse(pending.arguments), { id: note.id, expected_revision: note.revision })
		assert.equal((await read(note.id)).status(), 200)
		await review.getByRole('button', { name: 'Approve', exact: true }).click()
		if (beforeReceipt) await beforeReceipt()
		await finish(scenario)
		assert.equal((await read(note.id)).status(), 404)
		const verified = (await turn()).result.operations.filter((op) => op.tool === 'delete_note' && op.verified)
		assert.deepEqual(
			verified.map((op) => op.id),
			[pending.id],
		)
	}

	await openChat()
	await choose('off')
	await send('off', clean)
	await expect(dock.getByText('The off deletion check finished.', { exact: true })).toBeVisible()
	assert.equal((await turn()).result.configuration.tool_modules.notes, 'off')
	assert.equal((await read(clean.id)).status(), 200)
	await expect(dock.getByRole('button', { name: 'Review changes', exact: true })).toHaveCount(0)
	await choose('write')
	await approve('clean', clean)
	await expect(article).toHaveCount(0)
	await expect(recovery).toHaveCount(0)

	await page.goto(notePage(dirty.id))
	await expect(article).toHaveValue(original)
	let saveAttempts = 0
	await page.route(base + requestPath(dirty.id), async (route) => {
		if (route.request().method() !== 'PUT') return route.fallback()
		if (++saveAttempts === 1) return route.abort('failed')
		pendingWrite.resolve()
		await sendWrite.promise
		return route.continue()
	})
	await article.fill(draft)
	await page.getByRole('button', { name: 'Save', exact: true }).click()
	await expect(page.getByText('Save unconfirmed. Your draft is retained. Retry to check.')).toBeVisible()
	const reads = []
	page.on('request', (request) => {
		const path = new URL(request.url()).pathname
		if (request.method() === 'GET' && path === requestPath(dirty.id)) reads.push(path)
	})
	await openChat()
	await choose('write')
	await approve('neighbor', adjacent)
	await expect(article).toHaveValue(draft)
	const unaffectedReads = reads.length
	await page.getByRole('button', { name: 'Save', exact: true }).click()
	await pendingWrite.promise
	await page.route(base + chatPath + '/review', async (route) => {
		const actual = await route.fetch()
		postedReview.resolve(actual.status())
		await showReview.promise
		await route.fulfill({ response: actual })
	})
	await openChat()
	console.log('Adjacent deletion caused unrelated current-note reads:', unaffectedReads)
	await approve('draft', dirty, async () => {
		assert.equal(await postedReview.promise, 201)
		await expect.poll(async () => (await read(dirty.id)).status()).toBe(404)
		const failedWrite = page.waitForResponse(
			(response) => response.url() === base + requestPath(dirty.id) && response.request().method() === 'PUT',
		)
		sendWrite.resolve()
		assert.equal((await failedWrite).status(), 404)
		await expect(page.getByText(unavailable, { exact: true })).toBeVisible()
		await expect(article).toHaveCount(0)
		await expect(recovery).toHaveCount(0)
		showReview.resolve()
	})
	await expect(page.getByText(preserved, { exact: true })).toBeVisible()
	assert.equal(unaffectedReads, 0)
	await expect(article).toHaveCount(0)
	await expect(recovery).toHaveValue(draft)
	await expect(recovery).toHaveAttribute('readonly', '')
	await expect(page.getByRole('button', { name: 'Save', exact: true })).toHaveCount(0)
	await expect(page.getByRole('button', { name: 'Transcript', exact: true })).toHaveCount(0)
	assert.equal(writes, 2)
	const download = page.waitForEvent('download')
	await page.getByRole('button', { name: 'Export Markdown', exact: true }).click()
	const markdown = await download
	assert.match(markdown.suggestedFilename(), /\.md$/)
	assert.equal(await readFile(await markdown.path(), 'utf8'), draft)
	assert.equal((await (await read(privateNote.id, otherHeaders)).json()).content, privateBody)
	assert.deepEqual(unrelatedReads, [])
	await page.screenshot({ path: join(evidence, 'verified-deletion-draft.png') })
	assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
	page.once('dialog', (confirmation) => confirmation.accept())
	await page.getByRole('button', { name: 'Back to notes', exact: true }).click()
	await expect(page).toHaveURL(base + '/notes')
	await page.goto(notePage(unverified.id))
	await expect(article).toHaveValue(original)
	const removed = await context.request.delete(requestPath(unverified.id), {
		headers,
		params: { expected_revision: unverified.revision },
	})
	assert.equal(removed.status(), 204)
	await article.fill('Do not reveal this on a bare 404.')
	await page.getByRole('button', { name: 'Save', exact: true }).click()
	await expect(page.getByText(unavailable, { exact: true })).toBeVisible()
	await expect(recovery).toHaveCount(0)
	await expect(article).toHaveCount(0)

	await page.getByRole('button', { name: 'Account and display', exact: true }).click()
	await page.getByRole('dialog').getByRole('button', { name: 'Sign out', exact: true }).click()
	await expect(form).toBeVisible()
	await form.fill(users[1].username)
	await page.locator('#password').fill(users[1].password)
	await page.locator('button[type=submit]').click()
	await expect(page.getByRole('button', { name: 'Account and display', exact: true })).toBeVisible()
	await page.goto(notePage(dirty.id))
	await expect(page.getByText(unavailable, { exact: true })).toBeVisible()
	await expect(page.getByText(preserved, { exact: true })).toHaveCount(0)
	await expect(recovery).toHaveCount(0)
	assert.deepEqual(issues, [])
	assert.ok(streams.some((content) => content?.startsWith('text/event-stream')))
	console.log(
		'PASS real disabled tool, approved deletion, scoped invalidation, draft export, unrelated 404 and account switch',
		engine,
	)
} catch (error) {
	await page.screenshot({ path: join(evidence, 'note-deletion-failure.png') }).catch(() => {})
	throw error
} finally {
	sendWrite.resolve()
	showReview.resolve()
	await outsider.close()
	await browser.close()
}
