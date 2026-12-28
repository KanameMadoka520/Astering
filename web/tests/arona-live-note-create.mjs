import assert from 'node:assert/strict'
import { writeFile } from 'node:fs/promises'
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
	await page.goto(base + '/notes')
	const form = page.locator('input[autocomplete=username]')
	await form.or(label(0)).first().waitFor()
	if (await form.isVisible()) {
		await form.fill(users[0].username)
		await page.locator('#password').fill(users[0].password)
		await page.locator('button[type=submit]').click()
	}
	await expect(label(0)).toBeVisible()
	await expect(empty).toBeVisible()
	await expect(card).toHaveCount(0)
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
	const open = page.getByRole('button', { name: 'Open Arona panel' })
	const dock = page.getByRole('dialog', { name: 'Arona panel', exact: true })
	const review = page.getByRole('dialog', { name: 'Review changes', exact: true })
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
	const approval = await propose('accepted', title)
	await review.getByRole('button', { name: 'Approve', exact: true }).click()
	await expect(review).toHaveCount(0)
	await dock.getByRole('button', { name: 'Minimize', exact: true }).click()
	await expect(dock).toHaveCount(0)
	await expect(label(1)).toBeVisible()
	await expect(card).toHaveCount(1)
	await expect(card.getByText(title, { exact: true })).toBeVisible()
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
	await writeFile(mode, 'release-note-create')
	await open.click()
	await expect(dock.getByText('The accepted note check finished.', { exact: true })).toBeVisible()
	const receipt = dock.locator('[data-receipt="note"]')
	await expect(receipt).toHaveCount(1)
	await expect(receipt.getByRole('link', { name: title })).toHaveAttribute('href', '/notes/' + saved.id)
	assert.equal(libraryReads, 1)
	assert.ok(streams.some((type) => type?.startsWith('text/event-stream')))
	await dock.getByRole('button', { name: 'Minimize', exact: true }).click()
	await page.reload()
	await expect(label(1)).toBeVisible()
	await expect(card.getByText(title, { exact: true })).toBeVisible()
	assert.deepEqual(issues, [])
	console.log(
		'PASS real rejection then first private note before final reply; one library read and no unrelated task reads',
		engine,
		width,
	)
} catch (error) {
	await page.screenshot({ path: join(evidence, 'new-note-failure.png') }).catch(() => {})
	throw error
} finally {
	await writeFile(mode, 'release-note-create')
	await outsider.close()
	await browser.close()
}
