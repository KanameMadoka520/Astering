import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { expect as baseExpect } from '@playwright/test'
import {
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

const expect = baseExpect.configure({ timeout: 10000 })
const context = await browser.newContext({
	baseURL: base,
	locale: 'en',
	viewport: { width: 320, height: 844 },
	isMobile: true,
	hasTouch: true,
	serviceWorkers: 'block',
})
const stranger = await browser.newContext({ baseURL: base })
const page = await context.newPage()
const issues = []
const phases = []
const downloads = []
page.on('download', (file) => downloads.push(file))
page.on('pageerror', (error) => issues.push(error.name))
const fontPattern = /\/assets\/NotoSansSC-[\w-]{8}\.ttf$/
const pdfWorker = /\/assets\/pdf-worker-[\w-]{8}\.js$/
let fontRequests = 0
let workerRequests = 0
let holdFont
let fontOnHold = 0
const menu = page.locator('.ar-modal[open]')
const button = (name) => page.getByRole('button', { name, exact: true })
const loginForm = page.locator('input[autocomplete=username]')
const editor = page.locator('.ar-composer textarea')
const pdf = menu.getByRole('button', { name: 'Download PDF', exact: true })

const resources = () =>
	page.evaluate(() => ({
		started: window.fixturePdf.started,
		terminated: window.fixturePdf.terminated,
		urls: window.fixturePdf.urls.size,
	}))
const form = (tab) => tab.locator('input[autocomplete=username]')
async function signIn(tab, user) {
	await form(tab).fill(user.username)
	await tab.locator('#password').fill(user.password)
	await tab.locator('button[type=submit]').click()
}

async function openExport() {
	await button('Manage conversation').tap()
	await menu.getByRole('button', { name: 'Export', exact: true }).tap()
}

try {
	await english(page, users[0].uid)
	await english(page, users[1].uid)
	await page.addInitScript(() => {
		const NativeWorker = window.Worker
		const create = URL.createObjectURL
		const revoke = URL.revokeObjectURL
		const state = (window.fixturePdf = { started: 0, terminated: 0, urls: new Set() })
		window.Worker = class extends NativeWorker {
			constructor(url, options) {
				super(url, options)
				if (!String(url).includes('/assets/pdf-worker-')) return
				state.started++
				const stop = this.terminate.bind(this)
				this.terminate = () => {
					state.terminated++
					stop()
				}
			}
		}
		URL.createObjectURL = (content) => {
			const url = create(content)
			if (content.type === 'application/pdf') state.urls.add(url)
			return url
		}
		URL.revokeObjectURL = (url) => {
			state.urls.delete(url)
			revoke(url)
		}
	})
	await sameOrigin(context, issues)
	await sameOrigin(stranger, issues)
	await context.route(pdfWorker, async (route) => {
		workerRequests++
		await route.continue()
	})
	await context.route(fontPattern, async (route) => {
		fontRequests++
		const headers = await route.request().allHeaders()
		assert.equal(headers.authorization, undefined)
		assert.equal(headers.cookie, undefined)
		if (fontRequests === 1) return route.fulfill({ status: 503, body: 'Synthetic font outage' })
		if (holdFont) {
			fontOnHold++
			await holdFont.promise
			return route.continue().catch(() => undefined)
		}
		return route.continue()
	})
	const headers = await login(context, users[0])
	const others = await login(stranger, users[1])
	const response = await context.request.post(chats, { headers, data: { title: '星图观测报告' } })
	assert.equal(response.status(), 201)
	const { id } = await response.json()
	const record = chats + '/' + id
	const spare = await context.request.post(chats, {
		headers,
		data: { title: 'Separate ordinary conversation' },
	})
	assert.equal(spare.status(), 201)
	const separate = await spare.json()
	const home = base + '/ai?chat=' + id
	const pngs = [
		[
			'观测图.png',
			'iVBORw0KGgoAAAANSUhEUgAAACAAAAAgCAIAAAD8GO2jAAAAKklEQVR4nGOQqV5GU8QwasGoBaMWjFowasGoBaMWjFowasGoBaMWDBULAOZ69D1JDQfDAAAAAElFTkSuQmCC',
		],
		[
			'缺失图.png',
			'iVBORw0KGgoAAAANSUhEUgAAACAAAAAgCAIAAAD8GO2jAAAAKklEQVR4nGOQ6/lKU8QwasGoBaMWjFowasGoBaMWjFowasGoBaMWDBULAL2yfFv5tHQyAAAAAElFTkSuQmCC',
		],
	]
	const images = []
	for (const [name, data] of pngs) {
		const upload = await context.request.post(record + '/attachments', {
			headers,
			multipart: { file: { name, mimeType: 'image/png', buffer: Buffer.from(data, 'base64') } },
		})
		assert.ok(upload.ok())
		images.push(await upload.json())
	}
	await page.goto(home)
	await loginForm.or(editor).first().waitFor()
	if (await loginForm.isVisible()) await signIn(page, users[0])
	await expect(page.locator('.ar-draft .ar-file')).toHaveCount(2)
	await editor.fill('请保留可检索的中文，把图片写入这份报告。')
	await button('Send').tap()
	await expect(page.getByText('可选文字保留。', { exact: true })).toBeVisible({ timeout: 30000 })
	await expect
		.poll(async () => (await (await context.request.get(record, { headers })).json()).turns[0]?.status)
		.toBe('completed')
	assert.ok(images[0].drive_file_id)
	const reuse = await context.request.post(record + '/attachments/from-drive', {
		headers,
		data: { file_id: images[0].drive_file_id },
	})
	assert.ok(reuse.ok())
	const updated = await (await context.request.get(record, { headers })).json()
	assert.equal(updated.draft_attachments[0].id, images[0].id)
	assert.equal(workerRequests, 0)
	assert.equal(fontRequests, 0)
	assert.ok(
		[403, 404].includes(
			(await stranger.request.get(record + '/export?format=json', { headers: others })).status(),
		),
	)

	phases.push('font outage is reported and the same export can be retried')
	await openExport()
	await expect(menu.getByRole('button', { name: 'Print or save as PDF', exact: true })).toBeVisible()
	assert.equal(workerRequests, 0)
	assert.equal(fontRequests, 0)
	await pdf.tap()
	await expect(menu.getByRole('alert')).toContainText('Request incomplete', { timeout: 25000 })
	assert.equal(fontRequests, 1)
	assert.equal(downloads.length, 0)

	phases.push('retry downloads a private PDF with one missing image')
	let missingReads = 0
	await page.route(
		(url) => url.pathname === record + '/attachments/' + images[1].id,
		(route) => {
			missingReads++
			return route.fulfill({ status: 404, json: { detail: 'Synthetic missing attachment' } })
		},
	)
	const completion = page.waitForEvent('download', { timeout: 30000 })
	await pdf.tap()
	const file = await completion
	assert.equal(file.suggestedFilename(), 'conversation-' + id + '.pdf')
	const filePath = join(evidence, 'conversation.pdf')
	await file.saveAs(filePath)
	const bytes = await readFile(filePath)
	assert.equal(bytes.subarray(0, 5).toString('ascii'), '%PDF-')
	assert.ok(bytes.length > 1000)
	await expect(menu).toBeHidden()
	assert.equal(fontRequests, 2)
	assert.ok(workerRequests >= 1)
	assert.ok(missingReads >= 1)
	assert.equal(downloads.length, 1)
	await expect.poll(resources).toEqual({ started: 2, terminated: 2, urls: 0 })
	await page.screenshot({ path: join(evidence, 'after-pdf.png') })

	phases.push('stop on an oversized transcript before starting the renderer')
	await page.route(
		(url) => url.pathname === record + '/export' && url.searchParams.get('format') === 'json',
		(route) => route.fulfill({ json: { id, title: 'X'.repeat(4 * 1024 * 1024) } }),
		{ times: 1 },
	)
	await openExport()
	await pdf.tap()
	await expect(menu.getByRole('alert')).toContainText('exceeds the PDF download limit')
	assert.equal(fontRequests, 2)
	assert.equal(downloads.length, 1)
	assert.deepEqual(await resources(), { started: 2, terminated: 2, urls: 0 })
	await page.keyboard.press('Escape')

	async function select(title) {
		await button('Conversation history').tap()
		await page.getByRole('dialog', { name: 'History', exact: true }).getByText(title, { exact: true }).tap()
	}
	phases.push('leaving the conversation stops the renderer')
	await select('Separate ordinary conversation')
	await expect(page).toHaveURL(base + '/ai?chat=' + separate.id)
	await select('星图观测报告')
	await expect(page).toHaveURL(home)
	await openExport()
	holdFont = Promise.withResolvers()
	await pdf.tap()
	await expect.poll(() => fontOnHold).toBe(1)
	await page.goBack()
	await expect(page).toHaveURL(base + '/ai?chat=' + separate.id)
	await expect(menu).toBeHidden()
	await expect.poll(resources).toEqual({ started: 3, terminated: 3, urls: 0 })
	holdFont.resolve()
	holdFont = undefined
	assert.equal(downloads.length, 1)

	phases.push('sign-out and a different account stop a pending PDF')
	const accountTab = await context.newPage()
	await accountTab.setViewportSize({ width: 900, height: 844 })
	await english(accountTab, users[0].uid)
	await english(accountTab, users[1].uid)
	await accountTab.goto(base + '/drive')
	const account = accountTab.getByRole('button', { name: 'Account and display', exact: true })
	await expect(account).toBeVisible()
	await select('星图观测报告')
	await expect(page).toHaveURL(home)
	await openExport()
	holdFont = Promise.withResolvers()
	await pdf.tap()
	await expect.poll(() => fontOnHold).toBe(2)
	await account.click()
	await accountTab.getByRole('dialog').getByRole('button', { name: 'Sign out', exact: true }).click()
	await expect(form(accountTab)).toBeVisible()
	await expect(loginForm).toBeVisible()
	await expect(menu).toBeHidden()
	await expect.poll(resources).toEqual({ started: 4, terminated: 4, urls: 0 })
	holdFont.resolve()
	holdFont = undefined
	await signIn(accountTab, users[1])
	await expect(account).toBeVisible()
	const refused = accountTab.waitForResponse(
		(response) => new URL(response.url()).pathname === record && [403, 404].includes(response.status()),
	)
	await accountTab.goto(home)
	await refused
	await expect(accountTab.getByRole('button', { name: 'Manage conversation', exact: true })).toHaveCount(0)
	await expect(accountTab.getByText('可选文字保留。', { exact: true })).toHaveCount(0)
	assert.equal(downloads.length, 1)
	await accountTab.close()
	assert.deepEqual(issues, [])
	console.log(
		'PASS PDF download, outage retry, missing image, size limit, cleanup on switch and foreign denial',
		engine,
	)
} catch (error) {
	console.log('PDF phases:', phases)
	await page.screenshot({ path: join(evidence, 'pdf-failure.png') }).catch(() => {})
	throw error
} finally {
	holdFont?.resolve()
	await context.close()
	await stranger.close()
	await browser.close()
}
