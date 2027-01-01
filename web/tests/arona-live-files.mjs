import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { expect } from '@playwright/test'
import { uploadJourney } from '../src/conversations/transfer-journey.mjs'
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

const drive = api + '/drive/files'
const prompt = 'Review the attached fixture package.'
const reply = 'The fixture package reached the model intact.'
const chinese = '附件已核对。'
const fullExport = process.env.ARONA_PACKAGE_WIDTH !== undefined
const width = Number(process.env.ARONA_PACKAGE_WIDTH ?? 320)
const mobile = width < 600
const searchMode = width === 1440 ? 'required' : 'off'
const image = Buffer.from(
	'iVBORw0KGgoAAAANSUhEUgAAACAAAAAgCAIAAAD8GO2jAAAAKklEQVR4nGOQqV5GU8QwasGoBaMWjFowasGoBaMWjFowasGoBaMWDBULAOZ69D1JDQfDAAAAAElFTkSuQmCC',
	'base64',
)
const survey = { name: 'survey.png', mimeType: 'image/png', buffer: image }
const pngSignature = image.subarray(0, 8)
const signature = (bytes) => createHash('sha256').update(bytes).digest('hex')
const context = await browser.newContext({
	baseURL: base,
	viewport: { width, height: fullExport ? 900 : 844 },
	isMobile: mobile,
	hasTouch: mobile,
	serviceWorkers: 'block',
})
const other = await browser.newContext({ baseURL: base })
const page = await context.newPage()
page.setDefaultTimeout(11000)
const shots = (page, name) => page.screenshot({ path: join(evidence, `${name}.png`) })
const issues = []
const openMenu = () => page.getByRole('button', { name: 'Manage conversation' }).click()
const menu = page.locator('.ar-modal[open]')
const draft = page.locator('.ar-draft .ar-file')
const composer = page.locator('.ar-composer textarea')
const search = page.getByRole('combobox', { name: 'Web search this turn', exact: true })
const configuration = page.getByRole('dialog', { name: 'Profile and model', exact: true })
const openConfiguration = () =>
	page.getByRole('button', { name: 'Choose profile and model', exact: true }).click()
const closeConfiguration = () => configuration.getByRole('button', { name: 'Done', exact: true }).click()

async function json(response, status = 200) {
	assert.equal(response.status(), status, new URL(response.url()).pathname)
	return response.json()
}

try {
	await english(page, users[0].uid)
	await sameOrigin(context, issues)
	await sameOrigin(other, issues)
	page.on('pageerror', (error) => issues.push(error.name))
	await page.addInitScript(() => {
		const append = HTMLBodyElement.prototype.append
		HTMLBodyElement.prototype.append = function (...nodes) {
			append.apply(this, nodes)
			for (const node of nodes) {
				if (node instanceof HTMLIFrameElement && node.title === 'Print conversation')
					node.contentWindow.print = () => {
						window.fixturePrintReady = true
					}
			}
		}
	})
	const headers = await login(context, users[0])
	const others = await login(other, users[1])
	const get = (path) => context.request.get(path, { headers })
	const remote = await json(await context.request.post(drive, { headers, multipart: { file: survey } }))
	await page.goto(`${base}/ai`)
	const auth = page.locator('input[autocomplete=username]')
	await auth.or(composer).first().waitFor()
	if (await auth.isVisible()) {
		await auth.fill(users[0].username)
		await page.locator('#password').fill(users[0].password)
		await page.locator('button[type=submit]').click()
		await expect(composer).toBeVisible()
	}
	await uploadJourney(page, base + '/', shots, 'package')
	const changedExtension = await page.evaluate(() =>
		document.createElement('canvas').toDataURL('image/webp').startsWith('data:image/webp') ? 'webp' : 'png',
	)
	let sends = 0
	let streams = 0
	let sentSearch
	let sentTextAttachments
	page.on('request', (request) => {
		if (request.method() === 'POST' && new URL(request.url()).pathname.endsWith('/messages')) {
			sends++
			sentSearch = request.postDataJSON().search_mode
			sentTextAttachments = request.postDataJSON().read_text_attachment_ids
		}
	})
	page.on('response', (response) => {
		if (response.headers()['content-type']?.startsWith('text/event-stream')) streams++
	})
	const id = new URL(page.url()).searchParams.get('chat')
	assert.match(id, /^[a-f0-9-]+$/)
	const conversation = `${chats}/${id}`
	const attach = page.getByRole('button', { name: 'Attach', exact: true })
	await attach.focus()
	await page.keyboard.press('Enter')
	await page.keyboard.press('ArrowDown')
	await expect(page.getByRole('menuitem', { name: 'Choose from Drive' })).toBeFocused()
	await page.keyboard.press('Enter')
	const picker = page.getByRole('dialog', { name: 'Choose from Drive' })
	await picker.getByRole('button', { name: survey.name, exact: true }).click()
	await picker.getByRole('button', { name: 'Use selection', exact: true }).click()
	await expect(picker).toBeHidden()
	await expect(draft).toHaveCount(4)
	await expect(composer).toHaveValue('draft remains')
	const saved = await json(await get(conversation))
	assert.equal(saved.turns.length, 0)
	const packageFiles = saved.draft_attachments
	assert.deepEqual(packageFiles.map(({ name }) => name).sort(), [
		'proof-0.txt',
		`proof-0.${changedExtension}`,
		`proof-1.${changedExtension}`,
		survey.name,
	])
	assert.equal(packageFiles.find((item) => item.name === survey.name).drive_file_id, remote.file_id)
	assert.equal(new Set(packageFiles.map((item) => item.id)).size, 4)
	const hashes = {}
	for (const file of packageFiles) {
		const path = `${conversation}/attachments/${file.id}`
		const stored = await get(path)
		assert.equal(stored.status(), 200)
		const bytes = await stored.body()
		if (file.name === survey.name) assert.ok(bytes.equals(image))
		else if (file.mime === 'image/webp') assert.equal(bytes.subarray(8, 12).toString('ascii'), 'WEBP')
		else if (file.mime === 'image/png') assert.ok(bytes.subarray(0, 8).equals(pngSignature))
		else assert.equal(bytes.toString('utf8'), 'proof 0')
		hashes[file.name] = signature(bytes)
		assert.ok([403, 404].includes((await other.request.get(path, { headers: others })).status()))
	}
	assert.equal(sends, 0)
	await writeFile(
		process.env.ARONA_PRIVATE_MODE,
		JSON.stringify({
			images: packageFiles.filter((file) => file.mime.startsWith('image/')).map((file) => hashes[file.name]),
			search_mode: fullExport ? searchMode : undefined,
		}),
	)
	page.once('dialog', (confirmation) => confirmation.accept())
	await page.reload()
	await expect(draft).toHaveCount(4)
	await expect(composer).toHaveValue('')
	let originalSearch
	if (fullExport) {
		const thumbnail = draft
			.filter({ hasText: survey.name })
			.getByRole('button', { name: 'Preview image', exact: true })
		await thumbnail.click()
		const preview = page.getByRole('dialog', { name: survey.name, exact: true })
		await expect
			.poll(() => preview.locator('img').evaluate((node) => [node.naturalWidth, node.naturalHeight]))
			.toEqual([32, 32])
		await page.keyboard.press('Escape')
		await expect(preview).toBeHidden()
		await openConfiguration()
		originalSearch = await search.inputValue()
		await search.selectOption(searchMode)
		await closeConfiguration()
	}
	const previewText = page.getByRole('checkbox', { name: 'proof-0.txt', exact: true })
	await expect(previewText).not.toBeChecked()
	await previewText.check()
	await composer.fill(prompt)
	await page.getByRole('button', { name: 'Send', exact: true }).click()
	await expect(page.getByText(reply, { exact: true })).toBeVisible({ timeout: 30000 })
	await expect(draft).toHaveCount(0)
	const snapshot = async () => json(await get(conversation))
	await expect.poll(async () => (await snapshot()).turns.at(-1)?.status).toBe('completed')
	const sent = await snapshot()
	assert.equal(sent.draft_attachments?.length ?? 0, 0)
	assert.equal(sent.turns.length, 1)
	assert.equal(sent.turns[0].status, 'completed')
	assert.equal(sent.turns[0].prompt, prompt)
	assert.deepEqual(
		sent.turns[0].attachments.map((file) => file.id).sort(),
		packageFiles.map((file) => file.id).sort(),
	)
	assert.deepEqual(issues, [])
	assert.equal(sends, 1)
	assert.deepEqual(sentTextAttachments, [packageFiles.find((file) => file.name === 'proof-0.txt').id])
	assert.ok(streams > 0)
	if (fullExport) {
		assert.equal(sentSearch, searchMode)
		assert.equal(sent.turns[0].result.configuration.search_mode, searchMode)
		const searches = sent.turns[0].result.actions.filter(({ tool }) => tool === 'web_search')
		assert.deepEqual(
			searches.map(({ search }) => [search.verified, search.sources.length]),
			searchMode === 'required' ? [[true, 1]] : [],
		)
		assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
		await openConfiguration()
		await expect(search).toHaveValue(originalSearch)
		await closeConfiguration()
	}
	assert.ok(
		[403, 404].includes(
			(await other.request.get(`${conversation}/export?format=zip`, { headers: others })).status(),
		),
	)
	const library = await context.newPage()
	await library.goto(`${base}/drive`, { waitUntil: 'domcontentloaded' })
	const card = library.locator(`button[data-file="${remote.file_id}"]`)
	await card.click()
	const inspector = library.getByRole('dialog', { name: 'Details and references', exact: true })
	await expect(inspector.locator(`a[href*="/ai?chat=${id}"]`)).toBeVisible()
	await expect(inspector.getByRole('button', { name: 'Move to trash', exact: true })).toBeDisabled()
	await expect(inspector.getByText('In use · original protected')).toBeVisible()
	await shots(library, 'package-drive-protected-reference')
	const linked = packageFiles.find((item) => item.drive_file_id === remote.file_id)
	assert.ok(linked?.id)
	const stillReadable = await get(`${conversation}/attachments/${linked.id}`)
	assert.equal(stillReadable.status(), 200)
	assert.ok((await stillReadable.body()).equals(image))
	const fresh = await json(
		await context.request.post(chats, { headers, data: { title: 'Separate draft that cannot use Trash' } }),
		201,
	)
	const foreign = await json(
		await other.request.post(chats, { headers: others, data: { title: 'Another reader’s own draft' } }),
		201,
	)
	const reuse = (context, target, headers) =>
		context.request.post(`${chats}/${target.id}/attachments/from-drive`, {
			headers,
			data: { file_id: remote.file_id },
		})
	assert.ok([403, 404].includes((await reuse(other, foreign, others)).status()))
	assert.equal((await json(await get(`${chats}/${fresh.id}`))).draft_attachments?.length ?? 0, 0)
	await openMenu()
	await menu.getByRole('button', { name: 'Export', exact: true }).click()
	const zip = page.waitForEvent('download')
	await menu.getByRole('button', { name: 'ZIP · Markdown + JSON + attachments' }).click()
	await (await zip).saveAs(join(evidence, 'package.zip'))
	await writeFile(join(evidence, 'package-signatures.json'), JSON.stringify(hashes))
	await expect(menu).toBeHidden()
	if (fullExport) {
		await expect(page.getByText(chinese, { exact: true })).toBeVisible()
		await openMenu()
		await menu.getByRole('button', { name: 'Export', exact: true }).click()
		const download = page.waitForEvent('download', { timeout: 45_000 })
		await menu.getByRole('button', { name: 'Download PDF', exact: true }).click()
		const file = await download
		assert.equal(file.suggestedFilename(), `conversation-${id}.pdf`)
		const path = join(evidence, 'package-direct.pdf')
		await file.saveAs(path)
		const bytes = await readFile(path)
		assert.ok(bytes.subarray(0, 5).equals(Buffer.from('%PDF-')) && bytes.length > 1000)
		await expect(menu).toBeHidden()
	}
	await openMenu()
	await menu.getByRole('button', { name: 'Export', exact: true }).click()
	await menu.getByRole('button', { name: 'Print or save as PDF' }).click()
	await page.waitForFunction(() => window.fixturePrintReady)
	const frame = page.frameLocator('iframe[title="Print conversation"]')
	await expect(frame.locator('body')).toContainText(reply)
	await expect(frame.locator('img')).toHaveCount(3)
	await expect
		.poll(() => frame.locator('img').evaluateAll((nodes) => nodes.every((node) => node.naturalWidth > 0)))
		.toBe(true)
	if (engine === 'chromium') {
		const printHtml = await frame.locator('html').evaluate((node) => node.outerHTML)
		const print = await context.newPage()
		await print.setContent(printHtml)
		const pdfPath = join(evidence, 'package.pdf')
		await print.pdf({ path: pdfPath, preferCSSPageSize: true })
		assert.ok((await readFile(pdfPath)).subarray(0, 5).equals(Buffer.from('%PDF-')))
		await print.close()
	}
	await expect(menu).toBeHidden()
	await openMenu()
	await menu.getByRole('button', { name: 'Delete', exact: true }).click()
	await menu.getByRole('button', { name: 'Delete permanently' }).click()
	await expect(menu).toBeHidden()
	await expect.poll(async () => (await get(conversation)).status()).toBe(404)
	assert.equal((await get(`${conversation}/attachments/${packageFiles[0].id}`)).status(), 404)
	await library.reload({ waitUntil: 'domcontentloaded' })
	await card.click()
	await expect(inspector.locator(`a[href*="/ai?chat=${id}"]`)).toHaveCount(0)
	await inspector.getByRole('button', { name: 'Move to trash', exact: true }).click()
	await inspector.getByRole('button', { name: 'Confirm move to trash', exact: true }).click()
	await expect(inspector).toBeHidden()
	await library.getByRole('button', { name: 'Trash', exact: true }).click()
	await card.click()
	assert.equal((await reuse(context, fresh, headers)).status(), 409)
	assert.equal((await json(await get(`${chats}/${fresh.id}`))).draft_attachments?.length ?? 0, 0)
	await expect(inspector.getByRole('button', { name: 'Delete permanently', exact: true })).toBeEnabled()
	await expect(inspector.locator(`a[href*="/ai?chat=${id}"]`)).toHaveCount(0)
	await inspector.getByRole('button', { name: 'Restore', exact: true }).click()
	await expect(inspector).toBeHidden()
	const original = await get(`${drive}/${remote.file_id}/download`)
	assert.equal(original.status(), 200)
	assert.ok((await original.body()).equals(image))
	await library.close()
	console.log(
		'PASS one retried multimodal package, protected live reference, denied reuse, restoration, original-byte export and print document',
		engine,
		width,
		fullExport ? `${searchMode} search and direct PDF` : '',
	)
} catch (error) {
	await shots(page, 'package-failure')
	throw error
} finally {
	await context.close()
	await other.close()
	await browser.close()
}
