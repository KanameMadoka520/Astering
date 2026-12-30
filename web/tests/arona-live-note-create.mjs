import assert from 'node:assert/strict'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { expect } from '@playwright/test'
import {
	api,
	base,
	browser,
	chats,
	chooseProfile,
	engine,
	english,
	evidence,
	login,
	sameOrigin,
	users,
} from './arona-flow-lab.mjs'

const mobile = engine === 'webkit'
const width = mobile ? 390 : 1440
const context = await browser.newContext({
	baseURL: base,
	locale: 'en',
	viewport: { width, height: 900 },
	isMobile: mobile,
	hasTouch: mobile,
	serviceWorkers: 'block',
})
const outsider = await browser.newContext({ baseURL: base })
const page = await context.newPage()
const issues = []
const notes = `${api}/notes`
const mode = process.env.ARONA_PRIVATE_MODE
const title = 'First field log'
const content = '# Field log\n\nThe red trail is open.\n'
const empty = page.getByText('Create your first note.', { exact: true })
const label = (name) => page.getByRole('heading', { name: new RegExp(`^Notes\\s*${name}$`) })
const card = page.locator('.directory [data-note]')
assert.ok(mode?.endsWith('/peer/mode'))
page.setDefaultTimeout(13_000)
page.on('pageerror', (error) => issues.push(error.name))

try {
	await sameOrigin(context, issues)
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
	const outside = await call(
		notes,
		{ title: 'Other account anchor', content: 'Synthetic private anchor.' },
		otherHeaders,
	)
	assert.equal((await call(notes)).total, 0)
	await page.goto(base + '/notes')
	const form = page.locator('input[autocomplete=username]')
	await form.or(label(0)).first().waitFor()
	if (await form.isVisible()) {
		await form.fill(users[0].username)
		await page.locator('#password').fill(users[0].password)
		await page.locator('button[type=submit]').click()
	}
	await expect(empty).toBeVisible()
	const open = page.getByRole('button', { name: 'Open Arona panel' })
	const dock = page.getByRole('dialog', { name: 'Arona panel', exact: true })
	const review = page.getByRole('dialog', { name: 'Review changes', exact: true })
	const diagnostic = (module) =>
		call(`${api}/ai/prompt?mode=write&notes=${module}&project_tasks=off&compass=off&allow_delete=true`)
	const noteTools = ['list_notes', 'get_note', 'list_note_segments', 'create_note', 'update_note', 'delete_note']
	const allowed = await diagnostic('write')
	const omitted = await diagnostic('off')
	const definitions = new Set(JSON.parse(allowed.tool_schema).map(({ function: tool }) => tool.name))
	for (const tool of noteTools) {
		assert.ok(definitions.has(tool), `positive catalogue check ${tool}`)
		assert.ok(!`${omitted.system_prompt}\n${omitted.tool_schema}`.includes(tool), `disabled catalogue check ${tool}`)
	}
	await open.click()
	await chooseProfile(page, 'ask', dock)
	await dock.locator('.ar-composer textarea').fill('Create the disabled fixture note.')
	const create = page.waitForResponse((response) => new URL(response.url()).pathname === chats
		&& response.request().method() === 'POST')
	const sent = page.waitForResponse((response) => new URL(response.url()).pathname.startsWith(chats + '/')
		&& new URL(response.url()).pathname.endsWith('/messages') && response.request().method() === 'POST')
	await dock.getByRole('button', { name: 'Send', exact: true }).click()
	const created = await create
	assert.equal(created.status(), 201)
	const disabled = await created.json()
	const response = await sent
	assert.equal(response.url(), base + `${chats}/${disabled.id}/messages`)
	assert.equal(response.status(), 201)
	const payload = response.request().postDataJSON()
	assert.equal(payload.message, 'Create the disabled fixture note.')
	assert.equal(payload.mode, 'read')
	assert.ok(payload.tool_modules?.notes === undefined || payload.tool_modules.notes === 'off')
	await expect(dock.getByText('The disabled note check finished.', { exact: true })).toBeVisible()
	await expect.poll(async () => (await call(`${chats}/${disabled.id}`)).turns[0]?.status).toBe('completed')
	const disabledTurn = (await call(`${chats}/${disabled.id}`)).turns[0]
	assert.equal(disabledTurn.status, 'completed')
	assert.equal(disabledTurn.result.configuration.tool_modules.notes, 'off')
	assert.equal(disabledTurn.result.pending, undefined)
	assert.ok(!(disabledTurn.result.operations ?? []).some((operation) => operation.verified))
	await expect(review).toHaveCount(0)
	await dock.getByRole('button', { name: 'Minimize', exact: true }).click()
	await expect(empty).toBeVisible()
	assert.equal((await call(notes)).total, 0)
	await page.screenshot({ path: join(evidence, 'first-note-module-off.png') })
	console.log('PASS explicit Ask profile keeps Notes off in the browser, prompt catalogue, and direct Rust tool checks', engine, width)

	const chat = await call(chats, { title: 'First note approval' })
	const detail = `${chats}/${chat.id}`
	const prefs = `${api}/ai/preferences`
	await call(prefs, {
		revision: (await call(prefs)).revision,
		default_profile: 'custom-first-note',
		profiles: [
			{
				id: 'custom-first-note',
				name: 'Approve note creation',
				options: {
					mode: 'write',
					approval: 'review',
					allow_delete: false,
					connection_id: 'arona-fixture',
					max_rounds: 9,
					max_operations: 8,
					timeout_seconds: 45,
					tool_modules: { notes: 'write', compass: 'off', project_tasks: 'off' },
				},
			},
		],
	})
	await page.reload({ waitUntil: 'domcontentloaded' })
	await expect(label(0)).toBeVisible()
	await expect(empty).toBeVisible()
	await expect(card).toHaveCount(0)
	const observer = await context.newPage()
	await observer.goto(base + '/notes')
	await expect(observer.getByText('Create your first note.', { exact: true })).toBeVisible()
	await page.bringToFront()
	let observerReads = 0
	observer.on('request', (request) => {
		if (request.method() === 'GET' && new URL(request.url()).pathname === notes) observerReads++
	})
	const directory = await page.locator('.directory').elementHandle()
	let navigations = 0
	let libraryReads = 0
	const taskReads = []
	const streams = []
	page.on('request', (request) => {
		const path = new URL(request.url()).pathname
		if (request.isNavigationRequest() && request.frame() === page.mainFrame()) navigations++
		if (request.method() !== 'GET') return
		if (path === notes) libraryReads++
		if (/\/api\/v2\/(tasks(?:\/|$)|projects\/\d+\/views\/)/.test(path)) taskReads.push(path)
	})
	page.on('response', (response) => {
		if (new URL(response.url()).pathname === detail + '/events')
			streams.push(response.headers()['content-type'])
	})
	const turn = async () => (await call(detail)).turns?.at(-1)
	async function propose(scenario, proposedTitle) {
		await dock.locator('.ar-composer textarea').fill(`Create the ${scenario} fixture note.`)
		await dock.getByRole('button', { name: 'Send', exact: true }).click()
		await dock.getByRole('button', { name: 'Review changes', exact: true }).click()
		await expect(review).toContainText('create_note')
		await expect(review).toContainText(proposedTitle)
		const pending = (await turn()).result.pending
		assert.equal(pending.tool, 'create_note')
		assert.deepEqual(JSON.parse(pending.arguments), { title: proposedTitle, content, pinned: false })
		assert.equal((await call(notes)).total, 0)
		return pending.id
	}
	await writeFile(mode, 'hold-note-create')
	await open.click()
	await dock.getByRole('button', { name: 'Conversation history', exact: true }).click()
	await dock.locator(`.ar-entry a[href*="${chat.id}"]`).click()
	await propose('declined', 'Unapproved field log')
	await review.getByRole('button', { name: 'Reject', exact: true }).click()
	await expect(dock.getByText('The declined note check finished.', { exact: true })).toBeVisible()
	assert.equal((await call(notes)).total, 0)
	assert.ok(!(await turn()).result.operations.some((operation) => operation.verified))
	assert.equal(libraryReads, 0)
	assert.equal(observerReads, 0)
	const approval = await propose('accepted', title)
	await review.getByRole('button', { name: 'Approve', exact: true }).click()
	await expect(review).toHaveCount(0)
	await dock.getByRole('button', { name: 'Minimize', exact: true }).click()
	await expect(dock).toHaveCount(0)
	await expect(label(1)).toBeVisible()
	await expect(card).toHaveCount(1)
	await expect(card.getByText(title, { exact: true })).toBeVisible()
	await expect(observer.locator('.directory [data-note]').getByText(title, { exact: true })).toBeVisible()
	assert.equal(observerReads, 1)
	await expect(empty).toHaveCount(0)
	const current = (await call(notes)).items[0]
	const saved = await call(`${notes}/${current.id}`)
	assert.equal(saved.title, title)
	assert.equal(saved.content, content)
	assert.equal(saved.pinned, false)
	assert.equal((await turn()).status, 'running')
	assert.deepEqual(
		(await turn()).result.operations.filter((op) => op.verified).map((op) => op.id),
		[approval],
	)
	assert.equal(libraryReads, 1)
	assert.ok(await directory.evaluate((node) => node.isConnected))
	const foreign = await outsider.request.get(`${notes}/${saved.id}`, { headers: otherHeaders })
	assert.ok([403, 404].includes(foreign.status()))
	assert.deepEqual(
		(await call(notes, undefined, otherHeaders)).items.map((item) => item.id),
		[outside.id],
	)
	assert.equal(navigations, 0)
	assert.deepEqual(taskReads, [])
	await page.screenshot({ path: join(evidence, 'first-note-before-final.png') })
	await observer.screenshot({ path: join(evidence, 'first-note-in-another-tab-before-final.png') })
	await writeFile(mode, 'release-note-create')
	await open.click()
	await expect(dock.getByText('The accepted note check finished.', { exact: true })).toBeVisible()
	const receipt = dock.locator('[data-receipt="note"]')
	await expect(receipt).toHaveCount(1)
	await expect(receipt.getByRole('link', { name: title })).toHaveAttribute('href', '/notes/' + saved.id)
	assert.equal(libraryReads, 1)
	assert.equal(observerReads, 1)
	assert.ok(streams.some((type) => type?.startsWith('text/event-stream')))
	await observer.close()
	await dock.getByRole('button', { name: 'Minimize', exact: true }).click()
	await page.reload()
	await expect(label(1)).toBeVisible()
	await expect(card.getByText(title, { exact: true })).toBeVisible()
	console.log(
		'PASS real rejection then first private note before final reply; one library read and no unrelated task reads',
		engine,
		width,
	)

	// Following a receipt uses the normal Notes route and keeps the originating
	// conversation and its still-unsent draft in the same login and browser tab.
	navigations = 0
	const item = notes + '/' + saved.id
	const notePage = base + '/notes/' + saved.id
	const originalLink = receipt.getByRole('link', { name: title })
	const composer = dock.locator('.ar-composer textarea')
	const draft = 'Keep this chat draft while checking the note.'
	const article = page.getByRole('textbox', { name: 'Article', exact: true })
	const showChat = async () => {
		if (!(await dock.isVisible())) await open.click()
	}
	const hideChat = async () => {
		if (await dock.isVisible()) await dock.getByRole('button', { name: 'Minimize', exact: true }).click()
	}
	await showChat()
	await dock.getByRole('button', { name: 'Conversation history', exact: true }).click()
	await dock.locator(`.ar-entry a[href*="${chat.id}"]`).click()
	await expect(originalLink).toBeVisible()
	await composer.fill(draft)
	const authorized = page.waitForResponse((response) => response.url() === base + item
		&& response.request().method() === 'GET')
	await originalLink.click()
	await expect(page).toHaveURL(notePage)
	assert.equal((await authorized).status(), 200)
	await hideChat()
	await expect(article).toHaveValue(content)
	await page.screenshot({ path: join(evidence, 'first-note-from-receipt.png') })
	await page.goBack()
	await expect(page).toHaveURL(base + '/notes')
	await showChat()
	await expect(originalLink).toBeVisible()
	await expect(composer).toHaveValue(draft)
	assert.equal(navigations, 0)

	// An independent authenticated request removes the note. With the actual
	// 404 response held, re-entering the same receipt must not show old content.
	const removed = await context.request.delete(item + `?expected_revision=${saved.revision}`, { headers })
	assert.ok([200, 204].includes(removed.status()), `independent deletion HTTP ${removed.status()}`)
	assert.equal((await context.request.get(item, { headers })).status(), 404)
	let missingStatus
	const releaseMissing = Promise.withResolvers()
	await page.route(base + item, async (route) => {
		const response = await route.fetch()
		missingStatus = response.status()
		await releaseMissing.promise
		await route.fulfill({ response })
	})
	try {
		await originalLink.click()
		await expect(page).toHaveURL(notePage)
		await expect.poll(() => missingStatus).toBe(404)
		await hideChat()
		await expect(page.getByText('Loading note…', { exact: true })).toBeVisible()
		await expect(article).toHaveCount(0)
	} finally {
		releaseMissing.resolve()
	}
	await expect(page.getByRole('alert').filter({ hasText: 'This note does not exist or is unavailable.' })).toBeVisible()
	await expect(article).toHaveCount(0)
	await expect(page.getByRole('textbox', { name: 'Draft article' })).toHaveCount(0)
	await page.screenshot({ path: join(evidence, 'first-note-receipt-removed.png') })
	await page.goBack()
	await showChat()
	await expect(originalLink).toBeVisible()
	await expect(composer).toHaveValue(draft)
	assert.equal(navigations, 0)
	assert.deepEqual(issues, [])
	console.log('PASS note receipt opens the saved article; Back keeps the draft; an independent deletion never replays old article content', engine, width)
} catch (error) {
	await page.screenshot({ path: join(evidence, 'new-note-failure.png') }).catch(() => {})
	throw error
} finally {
	await writeFile(mode, 'release-note-create')
	await outsider.close()
	await browser.close()
}
