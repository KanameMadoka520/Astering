/** Run through browser_cutover_mobile.py against its disposable loopback edge. */
import assert from 'node:assert/strict'
import { createInterface } from 'node:readline'
import { join } from 'node:path'
import { chromium, webkit, expect as playwrightExpect, request } from '@playwright/test'

const { LAB_ORIGIN: home, LAB_LOGIN, ENGINE, BROWSER_PATH, CUTOVER_EVIDENCE, CUTOVER_SCENARIO } = process.env
assert.ok(home === 'http://127.0.0.1:13456' && LAB_LOGIN && CUTOVER_EVIDENCE && !process.env.DATABASE_URL)
const browser = await { chromium, webkit }[ENGINE].launch({ executablePath: BROWSER_PATH })
const context = await browser.newContext({
	locale: 'en-US',
	timezoneId: 'Asia/Shanghai',
	viewport: { width: 390, height: 844 },
	hasTouch: true,
	isMobile: true,
	serviceWorkers: 'block',
})
const api = await request.newContext({ baseURL: home + '/api/v2/' })
const expect = playwrightExpect.configure({ timeout: 12_000 })
const lines = createInterface({ input: process.stdin, terminal: false })
const original = 'Original text visible on both versions'
const oldDraft = 'Description typed in the old mobile tab'
const newer = 'Concurrent description from a second login'
const finalDraft = 'New unsaved description before rollback'
const title = 'Mobile cutover draft fixture'
const incompleteUpload = CUTOVER_SCENARIO === 'upload-incomplete'
const uploading = CUTOVER_SCENARIO === 'upload' || incompleteUpload
const file = {
	name: 'confirmed-before-mobile-rollback.txt',
	mimeType: 'text/plain',
	buffer: Buffer.from('Synthetic attachment whose successful response is lost during rollback.'),
}
const pendingFile = {
	name: 'interrupted-before-service-switch.txt',
	mimeType: 'text/plain',
	buffer: Buffer.alloc(384 * 1024, 'U'),
}
const releaseResponse = Promise.withResolvers()
const writes = []
const failures = []
let phase = ''
let task = 0
let actorToken = ''
let oldPage, candidate
let attachmentID, uploadModal
const multipartPosts = []
let pendingUploadResponse

function edits(request) {
	return new URL(request.url()).pathname === '/api/v2/tasks/' + task && /^(PATCH|PUT)$/.test(request.method())
}
context.on('response', (response) => {
	if (edits(response.request())) writes.push([phase, response.request().method(), response.status()])
})
function multipart(request) {
	return (
		request.method() === 'POST' &&
		new URL(request.url()).pathname === '/api/v2/tasks/' + task + '/attachments'
	)
}
context.on('request', (request) => {
	if (multipart(request)) multipartPosts.push(phase)
})
context.on('weberror', (error) => failures.push(error.error().name))
await context.route('**/*', (route) => {
	const url = new URL(route.request().url())
	if (url.origin === home) return route.continue()
	if (!['blob:', 'data:'].includes(url.protocol)) failures.push('external request')
	return route.abort()
})
await context.routeWebSocket('**/*', (socket) => {
	if (new URL(socket.url()).host === new URL(home).host) socket.connectToServer()
	else {
		failures.push('external WebSocket')
		socket.close()
	}
})

const actor = async (target, method = 'GET', data, status = 200, contentType) => {
	const response = await api.fetch(target, {
		method,
		data,
		maxRedirects: 0,
		headers: {
			...(actorToken ? { Authorization: 'Bearer ' + actorToken } : {}),
			...(contentType ? { 'Content-Type': contentType } : {}),
		},
	})
	assert.equal(response.status(), status, method + ' synthetic API')
	return response.json()
}
const button = (where, name) => where.getByRole('button', { name, exact: true })
const shot = (page, name) =>
	page.screenshot({ path: join(CUTOVER_EVIDENCE, name + '.png'), animations: 'disabled' })
const oldEditor = (page) => page.locator('.tiptap__task-description')
const oldField = (page) => oldEditor(page).locator('[contenteditable=true]')
const oldAction = (page) =>
	oldEditor(page).locator('.tiptap__editor-actions .done-edit').filter({ visible: true })
const newDescription = (page) => page.locator('dialog.detail .description')
const newField = (page) =>
	newDescription(page).getByRole('textbox', { name: /^(Task description|任务描述)$/ })
const protectedDraft = (page) =>
	newDescription(page).getByRole('textbox', { name: /^(Unsent draft|未提交的草稿)$/ })
const sameDocument = async (page, tag) => assert.equal(await page.evaluate(() => window.cutoverProof), tag)
const mark = (page, tag) => page.evaluate((id) => (window.cutoverProof = id), tag)
const hasDraft = (page, text) =>
	page.evaluate(
		({ task, text }) =>
			Object.keys(localStorage).some(
				(key) =>
					key.startsWith('editorDraft-v2:') &&
					key.endsWith(':task-description-' + task) &&
					localStorage.getItem(key).includes(text),
			),
		{ task, text },
	)
const status = (page, code) =>
	page.waitForResponse((response) => edits(response.request()) && response.status() === code)
async function startup(page, ready) {
	const retry = page
		.getByRole('button', { name: /^(Reload (?:this )?page|重新加载(?:页面)?)$/ })
		.filter({ visible: true })
	await expect(ready.or(retry).first()).toBeVisible()
	if (await retry.isVisible()) {
		console.error('Using one startup reload on the read-only navigation', phase)
		await retry.tap()
	}
	await expect(ready).toBeVisible()
}
async function unavailable(response) {
	assert.equal(response.headers()['cache-control'], 'no-store')
	assert.equal(response.headers()['retry-after'], '10')
	assert.equal(
		(await response.json()).message,
		'Service temporarily unavailable. Check changes before trying again.',
	)
}

async function chooseFile(page, entry, payload) {
	const [chooser] = await Promise.all([page.waitForEvent('filechooser'), entry.tap()])
	await chooser.setFiles(payload)
}

async function carryOutLegacyUpload() {
	const cdp = await context.newCDPSession(oldPage)
	await cdp.send('Network.enable')
	await cdp.send('Network.emulateNetworkConditions', {
		offline: false,
		latency: 20,
		downloadThroughput: 10 * 1024 * 1024,
		uploadThroughput: 24 * 1024,
	})
	pendingUploadResponse = oldPage.waitForResponse((response) => multipart(response.request()), {
		timeout: 28_000,
	})
	pendingUploadResponse.catch(() => {})
	const entry = button(oldPage.locator('.attachments'), /^(Add Attachments|上传附件|添加附件)$/)
	await chooseFile(oldPage, entry, pendingFile)
	const progress = oldPage.locator(
		'.attachment-upload-status .upload-row[data-stage=uploading] .upload-percent',
	)
	await expect(progress).toHaveText(/^(?:[1-9]|[1-9][0-9])%$/)
	const percentage = await progress.innerText()
	console.error('Legacy attachment still uploading before stop', percentage)
	await progress.scrollIntoViewIfNeeded()
	await shot(oldPage, 'legacy-upload-incomplete-before-stop')
	await expect(progress).toHaveText(/^(?:[1-9]|[1-9][0-9])%$/)
}

async function readLegacyAttachment(payload) {
	const reopened = await context.newPage()
	await reopened.goto(home + '/tasks/' + task)
	await startup(reopened, oldEditor(reopened))
	await expect(
		reopened.locator('.attachments .files .attachment .filename').filter({ hasText: payload.name }),
	).toBeVisible()
	const { attachments } = await actor('tasks/' + task)
	assert.equal(attachments.length, 1)
	assert.equal(attachments[0].id, attachmentID)
	assert.equal(attachments[0].file.size, payload.buffer.length)
	const download = await api.get(`tasks/${task}/attachments/${attachmentID}`, {
		headers: { Authorization: 'Bearer ' + actorToken },
		maxRedirects: 0,
	})
	assert.equal(download.status(), 200)
	assert.deepEqual(await download.body(), payload.buffer)
	return reopened
}

async function incompleteUploadStage(step) {
	if (step === 'maintenance-1') {
		const response = await pendingUploadResponse
		assert.equal(response.status(), 503)
		await unavailable(response)
		await sameDocument(oldPage, 'legacy')
		await expect(oldPage.locator('.attachment-upload-status .upload-row[data-stage=error]')).toBeVisible()
		await shot(oldPage, 'legacy-upload-503')
		return
	}
	if (step === 'move-3') {
		assert.deepEqual((await actor('tasks/' + task)).attachments ?? [], [])
		assert.deepEqual(multipartPosts, ['open-81'])
		candidate = await context.newPage()
		await candidate.goto(home + '/tasks/' + task)
		const entry = button(candidate, /^(Upload|上传附件)$/)
		await startup(candidate, entry)
		await chooseFile(candidate, entry, pendingFile)
		const modal = candidate.getByRole('dialog', { name: /^(Upload task attachments|上传任务附件)$/ })
		const [response] = await Promise.all([
			candidate.waitForResponse((response) => multipart(response.request())),
			button(modal, /^(Start upload|开始上传)$/).tap(),
		])
		assert.equal(response.status(), 201)
		await expect(button(modal, /^(Done|完成)$/)).toBeVisible()
		const { attachments } = await actor('tasks/' + task)
		assert.equal(attachments.length, 1)
		assert.equal(attachments[0].file.name, pendingFile.name)
		attachmentID = attachments[0].id
		await shot(candidate, 'candidate-upload-after-explicit-reselection')
		return
	}
	if (step === 'maintenance-2') {
		const response = await api.get('info')
		assert.equal(response.status(), 503)
		await unavailable(response)
		return
	}
	assert.equal(step, 'back-81')
	const reopened = await readLegacyAttachment(pendingFile)
	assert.deepEqual(multipartPosts, ['open-81', 'move-3'])
	await shot(reopened, 'legacy-explicitly-reselected-file-verified')
	console.error(
		'PASS legacy active upload interrupted by 503, zero partial attachments, one explicit upload with exact bytes',
	)
}

async function holdAttachmentReceipt(page, endpoint, committed) {
	if (ENGINE === 'webkit') {
		// WebKit's intercepted blob can be absent from route.fetch(). Keep
		// the original multipart request and withhold only the app callback.
		await page.exposeFunction('holdUploadReceipt', async (status) => {
			committed.resolve(status)
			await releaseResponse.promise
		})
		await page.evaluate((endpoint) => {
			const send = XMLHttpRequest.prototype.send
			XMLHttpRequest.prototype.send = function (body) {
				const receive = this.onload
				this.onload = async (event) => {
					if (this.responseURL !== endpoint) return receive?.call(this, event)
					XMLHttpRequest.prototype.send = send
					await window.holdUploadReceipt(this.status)
					this.onerror.call(this, new ProgressEvent('error'))
				}
				send.call(this, body)
			}
		}, endpoint)
		return
	}
	await page.route(endpoint, async (route) => {
		if (!multipart(route.request())) return route.continue()
		try {
			committed.resolve((await route.fetch({ maxRedirects: 0, maxRetries: 0 })).status())
		} catch (error) {
			committed.reject(error)
		}
		await releaseResponse.promise
		await route.abort('failed')
	})
}

async function uploadStage(step) {
	if (step === 'maintenance-1') {
		await sameDocument(oldPage, 'legacy')
		return
	}
	if (step === 'move-3') {
		candidate = await context.newPage()
		await candidate.goto(home + '/tasks/' + task)
		await mark(candidate, 'candidate')
		const committed = Promise.withResolvers()
		await holdAttachmentReceipt(candidate, home + '/api/v2/tasks/' + task + '/attachments', committed)
		const [choose] = await Promise.all([
			candidate.waitForEvent('filechooser', { timeout: 12_000 }),
			button(candidate, /^(Upload|上传附件)$/).tap(),
		])
		await choose.setFiles(file)
		uploadModal = candidate.getByRole('dialog', { name: /^(Upload task attachments|上传任务附件)$/ })
		await button(uploadModal, /^(Start upload|开始上传)$/).tap()
		assert.equal(await committed.promise, 201)
		assert.deepEqual(multipartPosts, ['move-3'])
		const { attachments } = await actor('tasks/' + task)
		assert.equal(attachments.length, 1)
		const [attachment] = attachments
		assert.equal(attachment.file.name, file.name)
		attachmentID = attachment.id
		await expect(button(uploadModal, /^(Stop upload|停止上传)$/)).toBeVisible()
		await shot(candidate, 'upload-committed-response-in-flight')
		return
	}
	if (step === 'maintenance-2') {
		const probe = await api.get('info', { maxRedirects: 0 })
		assert.equal(probe.status(), 503)
		assert.equal(probe.headers()['retry-after'], '10')
		releaseResponse.resolve()
		await expect(uploadModal.getByText(/No reliable receipt|未收到可靠回执/)).toBeVisible()
		await expect(button(uploadModal, /^(Retry files not uploaded|重试未上传的文件)$/)).toHaveCount(0)
		await shot(candidate, 'upload-receipt-lost')
		return
	}
	assert.equal(step, 'back-81')
	await sameDocument(candidate, 'candidate')
	await button(uploadModal, /^(Check task attachments|核对任务附件)$/).tap()
	await expect(uploadModal.getByText(new RegExp('#' + attachmentID))).toBeVisible()
	const reopened = await readLegacyAttachment(file)
	assert.deepEqual(multipartPosts, ['move-3'])
	await shot(reopened, 'legacy-upload-byte-identical')
	console.error('PASS one multipart POST, one attachment, matching bytes after rollback')
}

try {
	for await (const step of lines) {
		phase = step
		if (step === 'open-81') {
			actorToken = (await actor('login', 'POST', { username: 'mapper', password: LAB_LOGIN })).token
			const project = await actor('projects', 'POST', { title: 'Mobile cutover fixture' }, 201)
			task = (
				await actor(
					`projects/${project.id}/tasks`,
					'POST',
					{ title, description: '<p>' + original + '</p>' },
					201,
				)
			).id
			oldPage = await context.newPage()
			oldPage.setDefaultTimeout(12_000)
			// Start at the task and let .81 restore this route on login. A
			// second full navigation cancels the legacy dashboard's fetches.
			await oldPage.goto(home + '/tasks/' + task)
			const username = oldPage.locator('#username')
			const password = oldPage.locator('input[type=password]').first()
			await startup(oldPage, username)
			await username.fill('mapper')
			await password.fill(LAB_LOGIN)
			await oldPage.locator('.login-submit').tap()
			await expect(password).toBeHidden()
			await expect(oldEditor(oldPage)).toContainText(original)
			if (!uploading) {
				await oldAction(oldPage).tap()
				await expect(oldField(oldPage)).toBeEditable()
			}
			await mark(oldPage, 'legacy')
			if (incompleteUpload) await carryOutLegacyUpload()
		} else if (incompleteUpload) {
			await incompleteUploadStage(step)
		} else if (uploading) {
			await uploadStage(step)
		} else if (step === 'maintenance-1') {
			const pending = status(oldPage, 503)
			await oldField(oldPage).fill(oldDraft)
			await unavailable(await pending)
			await expect(oldPage.locator('.description-save-error')).toBeVisible()
			assert.ok(await hasDraft(oldPage, oldDraft))
			await shot(oldPage, 'legacy-503')
		} else if (step === 'move-3') {
			await sameDocument(oldPage, 'legacy')
			candidate = await context.newPage()
			candidate.setDefaultTimeout(12_000)
			await candidate.goto(home + '/tasks/' + task)
			const panel = newDescription(candidate)
			await expect(panel).toBeVisible()
			assert.match((await actor('tasks/' + task)).description, new RegExp(original))
			await button(panel, /^(Review draft|查看草稿)$/).tap()
			await expect(newField(candidate)).toHaveText(oldDraft)
			await expect(panel.locator('.compare')).toContainText(original)
			await mark(candidate, 'candidate')
			let raced = false
			await candidate.route('**/api/v2/tasks/' + task, async (route) => {
				if (route.request().method() !== 'PATCH') return route.continue()
				if (raced) return route.continue()
				const body = route.request().postDataJSON()
				if (
					!body.some(
						(item) => item.op === 'test' && item.path === '/description' && item.value.includes(original),
					)
				)
					return route.continue()
				raced = true
				await actor(
					'tasks/' + task,
					'PATCH',
					[{ op: 'replace', path: '/description', value: '<p>' + newer + '</p>' }],
					200,
					'application/json-patch+json',
				)
				return route.fulfill({ response: await route.fetch({ maxRedirects: 0 }) })
			})
			const conflict = status(candidate, 409)
			await button(panel, /^(Save description|保存描述)$/).tap()
			await conflict
			await expect(panel.locator('.compare')).toContainText(newer)
			await expect(newField(candidate)).toHaveText(oldDraft)
			assert.ok(await hasDraft(candidate, oldDraft))
			await shot(candidate, 'candidate-409')
			const saved = status(candidate, 200)
			const confirming = candidate.waitForEvent('dialog').then(async (dialog) => {
				assert.equal(dialog.type(), 'confirm')
				assert.match(
					dialog.message(),
					/Submit your draft against the version shown|按当前服务器版本重新核对并提交你的草稿/,
				)
				await dialog.accept()
			})
			await Promise.all([button(panel, /^(Use reviewed draft|核对后使用草稿)$/).tap(), confirming])
			await saved
			await expect.poll(() => hasDraft(candidate, oldDraft)).toBe(false)
			assert.match((await actor('tasks/' + task)).description, new RegExp(oldDraft))
		} else if (step === 'maintenance-2') {
			const panel = newDescription(candidate)
			await newField(candidate).fill(finalDraft)
			const pending = status(candidate, 503)
			await button(panel, /^(Save description|保存描述)$/).tap()
			await unavailable(await pending)
			await expect(protectedDraft(candidate)).toHaveValue(finalDraft)
			assert.ok(await hasDraft(candidate, finalDraft))
			await shot(candidate, 'candidate-503')
		} else {
			assert.equal(step, 'back-81')
			await sameDocument(candidate, 'candidate')
			await expect(protectedDraft(candidate)).toHaveValue(finalDraft)
			const reopened = await context.newPage()
			await reopened.goto(home + '/tasks/' + task)
			await startup(reopened, oldEditor(reopened))
			await expect(reopened.locator('.description-stored-draft')).toBeVisible()
			await expect(oldEditor(reopened)).toContainText(oldDraft)
			assert.ok(await hasDraft(reopened, finalDraft))
			await shot(reopened, 'legacy-sees-candidate-draft')
			assert.match((await actor('tasks/' + task)).description, new RegExp(oldDraft))
			assert.deepEqual(
				writes.map((row) => [row[0], row[2]]),
				[
					['maintenance-1', 503],
					['move-3', 409],
					['move-3', 200],
					['maintenance-2', 503],
				],
			)
			const restored = status(reopened, 200)
			await button(reopened.locator('.description-stored-draft'), /^(Restore and save|恢复并保存)$/).tap()
			await restored
			await expect(oldEditor(reopened)).toContainText(finalDraft)
			await expect.poll(() => hasDraft(reopened, finalDraft)).toBe(false)
			assert.match((await actor('tasks/' + task)).description, new RegExp(finalDraft))
			assert.deepEqual(
				writes.slice(4).map((row) => [row[0], row[2]]),
				[['back-81', 200]],
			)
			console.error('Observed editor response codes', JSON.stringify(writes))
		}
		assert.deepEqual(failures, [])
		console.log('ok')
		if (step === 'back-81') break
	}
} catch (error) {
	console.error('Failed phase', phase, 'editor response codes', JSON.stringify(writes))
	throw error
} finally {
	releaseResponse.resolve()
	lines.close()
	await api.dispose()
	await browser.close()
}
