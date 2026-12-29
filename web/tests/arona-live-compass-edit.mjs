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
const scoped = process.env.ARONA_COMPASS_SCOPED === '1'
const label = (en, zh) => (mobile ? zh : en)
const width = mobile ? 390 : 1440
const context = await browser.newContext({
	baseURL: base,
	locale: label('en', 'zh-CN'),
	viewport: { width, height: 900 },
	isMobile: mobile,
	hasTouch: mobile,
	serviceWorkers: 'block',
})
const outsider = await browser.newContext({ baseURL: base })
const page = await context.newPage()
const issues = []
const revisions = []
const mode = process.env.ARONA_PRIVATE_MODE
const draft = 'My unsaved Compass draft'
const remote = 'Approved field survey revision'
const nextRemote = 'A separate Compass revision'
let release = 'release-revised-compass'
assert.ok(mode?.endsWith('/peer/mode'))
page.setDefaultTimeout(14_000)
page.on('pageerror', (error) => issues.push(error.name))

try {
	await sameOrigin(context, issues)
	if (mobile) {
		await page.addInitScript((uid) => {
			for (const suffix of ['auto', 'zh-CN', 'en'])
				localStorage.setItem(`astering.ui.person.${uid}.lang.${suffix}`, 'zh-CN')
		}, users[0].uid)
	} else await english(page, users[0].uid)
	const headers = await login(context, users[0])
	const otherHeaders = await login(outsider, users[1])
	async function call(path, body, method = body ? 'POST' : 'GET', owner = headers) {
		const response = await context.request.fetch(path, { headers: owner, method, data: body })
		assert.ok([200, 201].includes(response.status()), `${path} HTTP ${response.status()}`)
		return response.json()
	}
	const spaces = api + '/compass/spaces'
	const entries = api + '/compass/entries'
	const library = await call(spaces, { title: 'Field survey notebook' })
	const privateLibrary = await call(spaces, { title: 'An unshared synthetic library' }, 'POST', otherHeaders)
	const create = (space, title, content, owner) =>
		call(`${spaces}/${space.id}/entries`, { title, kind: 'note', content }, 'POST', owner)
	const original = await create(library, 'Original field survey', '<p>Original field notes.</p>', headers)
	const neighbor = scoped
		? await create(
				await call(spaces, { title: 'Unrelated Compass library' }),
				'Unrelated Compass entry',
				'<p>Separate work in another library.</p>',
				headers,
			)
		: original
	const privateEntry = await create(
		privateLibrary,
		'Unshared synthetic Compass entry',
		'<p>Unshared Compass body marker</p>',
		otherHeaders,
	)
	const resource = entries + '/' + original.id
	const privateResource = entries + '/' + privateEntry.id
	assert.ok([403, 404].includes((await context.request.get(privateResource, { headers })).status()))
	assert.ok([403, 404].includes((await outsider.request.get(resource, { headers: otherHeaders })).status()))
	const chat = await call(chats, { title: 'Editing the field survey' })
	const detail = `${chats}/${chat.id}`
	assert.ok([403, 404].includes((await outsider.request.get(detail, { headers: otherHeaders })).status()))
	const prefs = api + '/ai/preferences'
	await call(prefs, {
		revision: (await call(prefs)).revision,
		default_profile: 'custom-compass-read',
		profiles: ['read', 'write'].map((level) => ({
			id: 'custom-compass-' + level,
			name: 'Compass ' + level,
			options: {
				connection_id: 'arona-fixture',
				mode: level,
				approval: 'review',
				max_rounds: 12,
				max_operations: 12,
				timeout_seconds: 45,
				tool_modules: { compass: level, notes: 'off', project_tasks: 'off' },
			},
		})),
	})
	await page.goto(base + '/compass/entries/' + neighbor.id + '/edit')
	const form = page.locator('input[autocomplete=username]')
	const editor = page.getByRole('textbox', { name: label('Entry title', '条目标题'), exact: true })
	await form.or(editor).first().waitFor()
	if (await form.isVisible()) {
		await form.fill(users[0].username)
		await page.locator('#password').fill(users[0].password)
		await page.locator('button[type=submit]').click()
	}
	await expect(editor).toHaveValue(neighbor.title)
	await editor.fill(draft)
	let taskReads = 0
	let navigations = 0
	let streams = 0
	const neighborReads = []
	let trackNeighbor = false
	page.on('request', (request) => {
		const path = new URL(request.url()).pathname
		if (request.isNavigationRequest() && request.frame() === page.mainFrame()) navigations++
		if (request.method() !== 'GET') return
		if (/\/api\/v2\/(tasks(?:\/|$)|projects\/\d+\/views\/)/.test(path)) taskReads++
		if (
			trackNeighbor &&
			(path === `${entries}/${neighbor.id}` ||
				path.startsWith(`${entries}/${neighbor.id}/`) ||
				path === `${spaces}/${neighbor.space_id}` ||
				path.startsWith(`${spaces}/${neighbor.space_id}/`))
		)
			neighborReads.push(path)
	})
	page.on('response', (response) => {
		const path = new URL(response.url()).pathname
		if (path === resource && response.request().method() === 'PUT') revisions.push(response.status())
		if (path === detail + '/events' && response.headers()['content-type']?.startsWith('text/event-stream'))
			streams++
	})
	const open = page.getByRole('button', { name: label('Open Arona panel', '打开阿罗娜浮窗') })
	const dock = page.getByRole('dialog', { name: label('Arona panel', '阿罗娜浮窗'), exact: true })
	const profile = page.getByRole('dialog', { name: label('Profile and model', '模板与模型'), exact: true })
	const review = page.getByRole('dialog', { name: label('Review changes', '审核变更'), exact: true })
	const turn = async () => (await call(detail)).turns?.at(-1)
	async function choose(level) {
		await dock.getByRole('button', { name: label('Choose profile and model', '选择模板和模型') }).click()
		await profile
			.getByRole('combobox', { name: label('Profile', '工作模板'), exact: true })
			.selectOption('custom-compass-' + level)
		await profile.getByRole('button', { name: label('Close', '关闭'), exact: true }).click()
	}
	async function send(level) {
		await dock
			.locator('.ar-composer textarea')
			.fill(
				`Compass editor ${level} entry ${original.id} revision ${original.revision} outside ${privateEntry.id}.`,
			)
		await dock.getByRole('button', { name: label('Send', '发送'), exact: true }).click()
	}

	await open.click()
	await dock.getByRole('button', { name: label('Conversation history', '对话历史') }).click()
	await dock.locator(`.ar-entry a[href*="${chat.id}"]`).click()
	await choose('read')
	await send('read')
	await expect(dock.getByText('The read-only Compass check finished.', { exact: true })).toBeVisible()
	assert.equal((await turn()).result.configuration.tool_modules.compass, 'read')
	assert.equal((await call(resource)).revision, original.revision)
	assert.equal((await call(privateResource, undefined, 'GET', otherHeaders)).revision, privateEntry.revision)

	await choose('write')
	release = `release-revised-compass-${original.id}`
	await send('write')
	await dock.getByRole('button', { name: label('Review changes', '查看变更'), exact: true }).click()
	await expect(review).toContainText('update_compass_entry')
	const pending = (await turn()).result.pending
	assert.equal(pending.tool, 'update_compass_entry')
	assert.deepEqual(JSON.parse(pending.arguments), {
		id: original.id,
		revision: original.revision,
		title: remote,
		content: '<p>A revision approved through the assistant.</p>',
	})
	assert.equal((await call(resource)).revision, original.revision)
	trackNeighbor = scoped
	await review.getByRole('button', { name: label('Approve', '批准执行'), exact: true }).click()
	await expect(review).toHaveCount(0)
	await dock.getByRole('button', { name: label('Minimize', '最小化'), exact: true }).click()
	await expect(dock).toHaveCount(0)
	const comparison = page.getByRole('heading', {
		name: label('New revision found', '发现更新，已暂停编辑'),
		exact: true,
	})
	if (scoped) {
		await expect(editor).toHaveValue(draft)
		await expect
			.poll(async () =>
				(await turn()).result.operations.filter((row) => row.verified === true).map((row) => row.id),
			)
			.toEqual([pending.id])
	} else {
		await expect(comparison).toBeVisible()
		await expect(page.getByRole('heading', { name: draft, exact: true })).toBeVisible()
		await expect(page.getByRole('heading', { name: remote, exact: true })).toBeVisible()
	}
	const active = await turn()
	assert.equal(active.status, 'running')
	assert.deepEqual(
		active.result.operations.filter((row) => row.verified === true).map((row) => row.id),
		[pending.id],
	)
	const saved = await call(resource)
	assert.equal(saved.revision, original.revision + 1)
	assert.equal(saved.title, remote)
	assert.equal(saved.content, '<p>A revision approved through the assistant.</p>')
	assert.equal((await call(privateResource, undefined, 'GET', otherHeaders)).revision, privateEntry.revision)

	const keep = page.getByRole('button', {
		name: label('Keep draft and edit', '保留草稿，继续编辑'),
		exact: true,
	})
	if (!scoped) {
		await keep.click()
		await expect(editor).toHaveValue(draft)
		await call(resource, { revision: saved.revision, title: nextRemote }, 'PATCH')
		await page.getByRole('button', { name: label('Save', '保存'), exact: true }).click()
		await expect.poll(() => revisions).toEqual([409])
		await expect(comparison).toBeVisible()
		await expect(page.getByRole('heading', { name: draft, exact: true })).toBeVisible()
		await expect(page.getByRole('heading', { name: nextRemote, exact: true })).toBeVisible()
		assert.equal((await call(resource)).revision, saved.revision + 1)
		await page.screenshot({ path: join(evidence, 'compass-real-revision-conflict.png') })
		await keep.click()
		await expect(editor).toHaveValue(draft)
	}
	await writeFile(mode, release)
	await expect.poll(async () => (await turn()).status).toBe('completed')
	await open.click()
	await expect(dock.getByText('The approved Compass revision was saved.', { exact: true })).toBeVisible()
	const receipt = dock.locator('[data-receipt="compass"]')
	await expect(receipt).toHaveCount(1)
	await expect(receipt.getByRole('link', { name: remote })).toHaveAttribute(
		'href',
		'/compass/entries/' + original.id,
	)
	await expect(receipt).not.toContainText(draft)
	if (scoped) {
		await expect(comparison).toHaveCount(0)
		await dock.getByRole('button', { name: label('Minimize', '最小化'), exact: true }).click()
		await expect(editor).toBeVisible()
		await expect(editor).toHaveValue(draft)
		assert.equal(new URL(page.url()).pathname, `/compass/entries/${neighbor.id}/edit`)
		assert.equal((await call(`${entries}/${neighbor.id}`)).revision, neighbor.revision)
		assert.deepEqual(neighborReads, [], 'An approved receipt refreshed a different Compass library or entry')
		await page.screenshot({ path: join(evidence, 'compass-unrelated-editor-kept.png') })
	}
	assert.equal(navigations, 0)
	assert.equal(taskReads, 0)
	assert.ok(streams > 0)
	assert.deepEqual(issues, [])
	console.log(
		scoped
			? 'PASS real approved Compass revision kept another library and its draft untouched'
			: 'PASS real mixed permissions, reviewed Compass revision, draft comparison and stale browser save 409',
		engine,
		width,
	)
} catch (error) {
	await page.screenshot({ path: join(evidence, 'compass-editor-failure.png') }).catch(() => {})
	throw error
} finally {
	await writeFile(mode, release)
	await outsider.close()
	await browser.close()
}
