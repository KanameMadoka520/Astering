import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { chromium, webkit, expect as baseExpect } from '@playwright/test'

const {
	LAB_ORIGIN: base,
	LAB_DATABASE: database,
	APP_EVIDENCE: folder,
	APP_VERSION: version,
	UPLOAD_OBSERVE: observe,
	UPLOAD_PHONE_RETRY: phoneRetry,
	UPLOAD_DIRECT_RETRY: directRetry,
	UPLOAD_PDF_PREVIEW: pdfPreview,
	UPLOAD_BOARD_RATE: boardRate,
	UPLOAD_DETACH: detach,
	UPLOAD_PASTE_IMAGE: pasteImage,
	SYNTHETIC_LAB_LOGIN: password,
	BROWSER_PATH: executablePath,
	BROWSER_ENGINE: engine,
} = process.env
assert.match(base, /^http:\/\/127\.0\.0\.1:[1-9]\d+$/)
assert.match(database, /^rehearsal_[0-9a-f]{12}_b$/)
assert(password && !process.env.DATABASE_URL)
const api = base + '/api/v2'
const legacy = version === 'legacy'
const expect = baseExpect.configure({ timeout: 10000 })
const browser = await (engine === 'webkit' ? webkit : chromium).launch({
	executablePath,
	channel: pdfPreview === '1' ? 'chromium' : undefined,
})
const remote = []
const picture = {
	name: 'uncertain-task-image.png',
	mimeType: 'image/png',
	buffer: await readFile(new URL('../../frontend/tests/fixtures/image-blue.png', import.meta.url)),
}
const note = {
	name: 'another-task-file.txt',
	mimeType: 'text/plain',
	buffer: Buffer.from('Independent file'),
}
const button = (where, name) => where.getByRole('button', { name, exact: true })

async function actor(width, username = 'reader', height = 900) {
	const phone = width <= 390
	const context = await browser.newContext({
		locale: 'en-US',
		viewport: { width, height },
		hasTouch: phone,
		isMobile: phone,
		serviceWorkers: 'block',
	})
	await context.route('**/*', (route) => {
		const url = new URL(route.request().url())
		if (url.origin === base) return route.continue()
		if (
			pdfPreview === '1' &&
			((url.protocol === 'chrome-extension:' && url.hostname === 'mhjfbmdgcfjbbpaeojofohoefgiehjai') ||
				(url.protocol === 'chrome:' && url.hostname === 'resources'))
		)
			return route.continue()
		remote.push(url.protocol + ' ' + url.hostname)
		return route.abort()
	})
	await context.routeWebSocket('**/*', (socket) => socket.close())
	async function login(account) {
		const result = await context.request.post(api + '/login', { data: { username: account, password } })
		assert.equal(result.status(), 200)
		const { token } = await result.json()
		return token
	}
	const token = await login(username)
	async function send(path, method = 'GET', data, status = 200) {
		const response = await context.request.fetch(api + path, {
			method,
			data,
			headers: { Authorization: 'Bearer ' + token },
		})
		assert.equal(response.status(), status, method + ' ' + path)
		return status === 204 ? undefined : response.json()
	}
	const { id } = await send('/user')
	const page = await context.newPage()
	page.setDefaultTimeout(10000)
	await page.addInitScript(
		({ base, token, id }) => {
			localStorage.setItem('API_URL', base)
			localStorage.setItem('token', token)
			for (const suffix of ['auto', 'zh-CN', 'en'])
				localStorage.setItem('astering.ui.person.' + id + '.lang.' + suffix, 'en')
		},
		{ base, token: legacy ? token : '', id },
	)
	const press = (node) => (phone ? node.tap() : node.click())
	const shot = (name) => page.screenshot({ path: join(folder, name + '-' + width + '.png') })
	const file = (path) => context.request.get(api + path, { headers: { Authorization: 'Bearer ' + token } })
	const upload = (path, file) =>
		context.request.post(api + path, {
			headers: { Authorization: 'Bearer ' + token },
			multipart: { files: file },
		})
	return { context, page, send, press, shot, file, upload }
}

async function readyToOpen(page, press, target) {
	const reload = page.getByRole('button', { name: /^Reload (?:this )?page$/ }).filter({ visible: true }).first()
	await expect(target.or(reload).first()).toBeVisible()
	if (await reload.isVisible()) {
		console.log(version, 'used the startup reload control once')
		await press(reload)
	}
	await expect(target).toBeVisible()
}

async function choose(user, surface, files, reopenEditor = true) {
	const { page, press } = user
	if (surface === 'description' && reopenEditor) await press(button(page, 'Edit description'))
	const choose = page.waitForEvent('filechooser')
	await press(
		button(
			page,
			legacy ? 'Add Attachments' : surface === 'description' ? 'Upload and insert image' : 'Upload',
		),
	)
	await (await choose).setFiles(files)
	if (legacy) return
	const modal = page.getByRole('dialog', { name: 'Upload task attachments' })
	await press(button(modal, 'Start upload'))
	return modal
}

async function flow(width) {
	const a = await actor(width)
	const { page, press, send, shot } = a
	try {
		const project = await send('/projects', 'POST', { title: 'Task uploads ' + width }, 201)
		const task = await send(
			'/projects/' + project.id + '/tasks',
			'POST',
			{ title: 'Upload to this task' },
			201,
		)
		const endpoint = '/tasks/' + task.id
		const attachments = async () => (await send(endpoint)).attachments ?? []
		const upload = (url) => new URL(url).pathname === '/api/v2' + endpoint + '/attachments'
		const successful = () =>
			page.waitForResponse(
				(response) => upload(response.url()) && response.request().method() === 'POST' && response.ok(),
			)
		await page.goto(base + endpoint)
		if (legacy) {
			const reload = button(page, 'Reload page')
			await expect(button(page, 'Add Attachments').or(reload).first()).toBeVisible()
			if (await reload.isVisible()) await press(reload)
			const committed = successful()
			await choose(a, 'files', note)
			assert((await committed).ok())
			await expect.poll(async () => (await attachments()).length).toBe(1)
			assert.equal((await attachments())[0].file.size, note.buffer.length)
			await shot('original-upload')
			console.log(version, width, 'real task file persisted once')
			return
		}
		let posts = 0
		await page.route(upload, async (route) => {
			if (route.request().method() !== 'POST' || ++posts !== 1) return route.continue()
			const result = await route.fetch()
			assert.equal(result.status(), 201)
			await route.abort('failed')
		})
		const first = width === 390 ? 'description' : 'files'
		const second = width === 390 ? 'files' : 'description'
		const staged = await choose(a, first, picture)
		await expect(staged.getByText('No reliable receipt.', { exact: false })).toBeVisible()
		await expect(button(staged, 'Retry files not uploaded')).toHaveCount(0)
		await press(button(staged, 'Done'))
		await expect(staged).toHaveCount(0)
		if (first === 'description') await press(button(page, 'Done'))
		assert.deepEqual(
			(await attachments()).map((row) => row.file.name),
			[picture.name],
		)
		if (observe === '1') {
			const duplicate = successful()
			const next = await choose(a, second, picture)
			assert((await duplicate).ok())
			await expect(next.getByRole('status')).toContainText('Uploaded 1 / 1')
			const rows = await attachments()
			assert.equal(rows.length, 2)
			assert.notEqual(rows[0].id, rows[1].id)
			assert(rows.every((row) => row.file.name === picture.name && row.file.size === picture.buffer.length))
			assert.equal(posts, 2)
			await shot('lost-receipt-repeated')
			console.log(version, width, first, 'then', second, 'real second attachment created after missing 201')
			return
		}
		const next = await choose(a, second, second === 'files' ? [picture, note] : picture)
		const before = second === 'files' ? 2 : 1
		await expect(next.getByRole('status')).toContainText(
			second === 'files' ? 'Confirmed uploads 1 / 2' : 'Confirmed uploads 0 / 1',
		)
		await expect(
			next.getByText('An earlier upload of this file needs checking.', { exact: false }),
		).toBeVisible()
		assert.equal(posts, before)
		const repeat = button(next, 'Upload this file again anyway')
		await expect(repeat).toHaveCount(0)
		await shot('lost-receipt-blocked')
		const check = button(next, 'Check task attachments')
		let reads = 0
		await page.route(
			(url) => new URL(url).pathname === '/api/v2' + endpoint,
			(route) => {
				if (route.request().method() === 'GET' && ++reads === 1)
					return route.fulfill({ status: 503, json: { message: 'Temporary read failure' } })
				return route.continue()
			},
		)
		await press(check)
		await expect(next.getByRole('alert')).toContainText('Server busy.')
		assert.equal(reads, 1)
		await expect(repeat).toHaveCount(0)
		await press(check)
		const [original] = await attachments()
		await expect(next.getByText('Attachments with this name and size #' + original.id)).toBeVisible()
		await expect(repeat).toBeVisible()
		assert.equal(posts, before)
		await shot('attachment-matches')
		const repeated = successful()
		await press(repeat)
		assert((await repeated).ok())
		await expect(next.getByRole('status')).toContainText(
			second === 'files' ? 'Uploaded 2 / 2' : 'Uploaded 1 / 1',
		)
		assert.equal(posts, before + 1)
		const rows = await attachments()
		const copies = rows.filter((item) => item.file.name === picture.name)
		assert.equal(copies.length, 2)
		assert.notEqual(copies[0].id, copies[1].id)
		assert.equal(rows.filter((item) => item.file.name === note.name).length, second === 'files' ? 1 : 0)
		for (const item of copies) {
			const read = await a.file(endpoint + '/attachments/' + item.id)
			assert.equal(read.status(), 200)
			assert.deepEqual(await read.body(), picture.buffer)
		}
		console.log(
			version,
			width,
			'explicit read, unrelated selection preserved, deliberate repeat accepted once',
		)
	} finally {
		await a.context.close()
	}
}

async function accountIsolation() {
	const owner = await actor(1440)
	const editor = await actor(1440, 'mapper')
	const { page, send, press } = owner
	try {
		const project = await send('/projects', 'POST', { title: 'Shared upload isolation' }, 201)
		const path = '/projects/' + project.id
		await send(path + '/users', 'POST', { username: 'mapper', permission: 1 }, 201)
		const title = 'Shared upload isolation task'
		const task = await send(path + '/tasks', 'POST', { title }, 201)
		const endpoint = '/tasks/' + task.id
		const other = await editor.send('/user')
		await page.goto(base + endpoint)
		await page.evaluate((id) => {
			window.taskUploadDocument = true
			for (const suffix of ['auto', 'zh-CN', 'en'])
				localStorage.setItem('astering.ui.person.' + id + '.lang.' + suffix, 'en')
		}, other.id)
		let writes = 0
		const isUpload = (url) => new URL(url).pathname === '/api/v2' + endpoint + '/attachments'
		await page.route(isUpload, async (route) => {
			if (route.request().method() !== 'POST' || ++writes !== 1) return route.continue()
			assert.equal((await route.fetch()).status(), 201)
			await route.abort('failed')
		})
		const pending = await choose(owner, 'files', picture)
		await expect(pending.getByText('No reliable receipt.', { exact: false })).toBeVisible()
		await press(button(pending, 'Done'))
		await expect(pending).toHaveCount(0)
		assert.equal((await send(endpoint)).attachments.length, 1)

		await page.keyboard.press('Escape')
		await expect(page.locator('dialog.detail')).toHaveCount(0)
		await press(button(page, 'Account and display'))
		await press(button(page, 'Remember and switch'))
		await page.locator('input[autocomplete=username]').fill('mapper')
		await page.locator('#password').fill(password)
		const signIn = page.waitForResponse(
			(response) =>
				new URL(response.url()).pathname === '/api/v2/login' && response.request().method() === 'POST',
		)
		await press(page.locator('button[type=submit]'))
		assert.equal((await signIn).status(), 200)
		await expect(button(page, 'Account and display')).toBeVisible()
		assert.equal(await page.evaluate(() => window.taskUploadDocument), true)
		await page.keyboard.press('Control+k')
		const search = page.getByRole('dialog', { name: 'Search and actions', exact: true })
		await search.locator('input').first().fill(title)
		await press(search.getByRole('option', { name: new RegExp(title) }).first())
		await expect(page.getByRole('heading', { name: title, exact: true })).toBeVisible()
		const upload = await choose(owner, 'files', picture)
		await expect(upload.getByRole('status')).toContainText('Uploaded 1 / 1')
		await expect(button(upload, 'Check task attachments')).toHaveCount(0)
		assert.equal(writes, 2)
		assert.equal((await editor.send(endpoint)).attachments.length, 2)
		assert.equal(await page.evaluate(() => window.taskUploadDocument), true)
		await owner.shot('same-document-next-account')
		console.log(
			version,
			'same-document account change and real shared task, earlier upload check stayed with its session',
		)
	} finally {
		await owner.context.close()
		await editor.context.close()
	}
}

async function measured(width, fromBoard = false) {
	const actorAtWidth = await actor(width)
	const { page, context, send, shot, press } = actorAtWidth
	try {
		const project = await send('/projects', 'POST', { title: 'Measured task transfer' }, 201)
		const projectPath = '/projects/' + project.id
		const { views } = await send(projectPath)
		const board = views.find(({ view_kind }) => view_kind === 'kanban')
		const task = await send(
			projectPath + '/tasks',
			'POST',
			{ title: 'Measure exact bytes', bucket_id: board.default_bucket_id },
			201,
		)
		const endpoint = '/tasks/' + task.id
		const detail = fromBoard ? taskDrawer(page) : page
		const entry = button(detail, legacy ? 'Add Attachments' : 'Upload')
		const card = boardCard(page, task)
		await page.goto(base + (fromBoard ? projectPath + '/' + board.id : endpoint))
		await readyToOpen(page, press, fromBoard ? card : entry)
		if (fromBoard) await press(card)
		await expect(entry).toBeVisible()
		const cdp = await context.newCDPSession(page)
		await cdp.send('Network.enable')
		await cdp.send('Network.emulateNetworkConditions', {
			offline: false,
			latency: 20,
			downloadThroughput: 10 * 1024 * 1024,
			uploadThroughput: 32 * 1024,
		})
		const file = {
			name: 'measured-task-transfer.txt',
			mimeType: 'text/plain',
			buffer: Buffer.alloc(256 * 1024, 'A'),
		}
		const modal = await choose(actorAtWidth, 'files', file)
		const row = legacy
			? page.locator('.attachment-upload-status .upload-row').first()
			: modal.locator('.progress')
		const rate = legacy ? row.locator('.upload-speed') : row.locator('p').last()
		await expect
			.poll(async () => {
				const value = legacy ? await row.locator('.upload-percent').innerText() : await rate.innerText()
				return Number(value.match(/^(\d+)%/)?.[1] ?? 0)
			})
			.toBeGreaterThan(0)
		await expect(rate).toContainText(/\d.*\/s/)
		if (legacy) expect(parseInt(await row.locator('.upload-percent').innerText())).toBeLessThan(100)
		else expect(parseInt(await rate.innerText())).toBeLessThan(100)
		await rate.scrollIntoViewIfNeeded()
		assert.ok(
			await rate.evaluate((element) => {
				const rect = element.getBoundingClientRect()
				return element.contains(document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2))
			}),
		)
		await shot('task-upload-live-rate')
		const average = legacy ? rate : modal.locator('.average')
		await expect(average).toContainText(/Average \d.*\/s/)
		if (legacy) await expect(row.locator('.upload-percent')).toHaveText('100%')
		else await expect(average).toContainText('100%')
		await shot('task-upload-average-rate')
		const [saved] = (await send(endpoint)).attachments
		assert.equal(saved.file.size, file.buffer.length)
		const downloaded = await actorAtWidth.file(endpoint + '/attachments/' + saved.id)
		assert.deepEqual(await downloaded.body(), file.buffer)
		await cdp.send('Network.emulateNetworkConditions', {
			offline: false,
			latency: 0,
			downloadThroughput: -1,
			uploadThroughput: -1,
		})
		await cdp.detach()
		if (fromBoard) {
			if (!legacy) await press(button(modal, 'Done'))
			const attachment = attachmentName(detail, file.name)
			await expect(attachment).toBeVisible()
			const detailUrl = page.url()
			const reloadProblems = new Set()
			const logFailure = (request) => {
				const url = new URL(request.url())
				if (url.origin !== base) return
				const source = url.pathname.includes('/assets/') ? 'asset' : url.pathname.replace(/\d+/g, ':id')
				reloadProblems.add(source + ' ' + request.failure()?.errorText)
			}
			page.on('requestfailed', logFailure)
			await page.reload()
			const retry = page.getByRole('main').getByRole('button', { name: 'Retry', exact: true }).filter({ visible: true }).first()
			try {
				await expect(attachment.or(retry).first()).toBeVisible()
				if (await retry.isVisible()) {
					console.log(version, width, 'used the task reload retry control once')
					await press(retry)
				}
				await expect(attachment).toBeVisible()
			} finally {
				page.off('requestfailed', logFailure)
				if (reloadProblems.size) console.log(version, width, 'task reload failures', [...reloadProblems])
			}
			await expect(page).toHaveURL(detailUrl)
			assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
			await shot('task-upload-rate-after-reload')
		}
		console.log(version, width, 'live rate unoccluded, completed 100% average and real file bytes verified',
			fromBoard ? 'from the actual board dialog with reload PASS' : 'from the direct task page')
	} finally {
		await context.close()
	}
}

function boardCard(page, task) {
	return legacy
		? page.locator('.kanban .bucket .tasks').getByRole('link', { name: task.title, exact: true })
		: page.locator(`[data-open="${task.id}"]`)
}

function taskDrawer(page) {
	return page.locator(legacy ? 'dialog.task-detail-view-modal[open]' : 'dialog.detail[open]')
}

function attachmentName(root, name) {
	return root.locator(legacy ? '.attachments .files .attachment .filename' : '.files .file .name')
		.filter({ hasText: name })
}

async function clearLegacyTransfer(page, press) {
	const close = page.locator('.global-notification .notification-close:visible')
	for (let remaining = 2; remaining > 0 && await close.count(); remaining--) {
		const control = close.first()
		try {
			if (await page.evaluate(() => navigator.maxTouchPoints > 0)) await control.tap({ timeout: 2400 })
			else await control.click({ timeout: 2400 })
		} catch (error) {
			// The legacy notification can expire while its animated close button is settling.
			if (await close.count()) throw error
		}
	}
	const center = page.locator('.upload-center')
	const collapsed = center.locator('.upload-center-heading[aria-expanded="false"]')
	if (await collapsed.isVisible()) await press(collapsed)
	await press(button(center, 'Clear finished uploads'))
	await expect(center).toHaveCount(0)
}

async function retryUpload(width, fromBoard = true) {
	const height = width === 320 ? 740 : 844
	const owner = await actor(width, 'reader', height)
	const { page, send, press, shot } = owner
	const title = 'Attachment retry from ' + (fromBoard ? 'a board' : 'a direct task')
	const original = {
		name: 'phone-retry.bin',
		mimeType: 'application/octet-stream',
		buffer: Buffer.from([0, 1, 200, 125, 255, 91]),
	}
	try {
		const project = await send('/projects', 'POST', { title: 'Board upload retry ' + width }, 201)
		const projectPath = '/projects/' + project.id
		const { views } = await send(projectPath)
		const board = views.find(({ view_kind }) => view_kind === 'kanban')
		const task = await send(
			projectPath + '/tasks',
			'POST',
			{
				title,
				bucket_id: board.default_bucket_id,
			},
			201,
		)
		const endpoint = '/tasks/' + task.id
		const path = endpoint + '/attachments'
		const boardPath = projectPath + '/' + board.id
		const boardUrl = base + boardPath
		const exact = (relative) => (url) => new URL(url).pathname === '/api/v2' + relative
		const requests = []
		await page.route(exact(path), async (route) => {
			const request = route.request()
			if (request.method() !== 'POST') return route.continue()
			const result = requests.length ? await route.fetch() : undefined
			requests.push(result?.status() ?? 500)
			if (result) return route.fulfill({ response: result })
			// This deliberately stops before the real server. The UI only sees HTTP 500.
			return route.fulfill({ status: 500, json: { message: 'Temporary upload failure' } })
		})
		const card = boardCard(page, task)
		const detail = fromBoard ? taskDrawer(page) : page
		const entry = button(detail, legacy ? 'Add Attachments' : 'Upload')
		const storedFile = (root) => attachmentName(root, original.name)
		await page.goto(fromBoard ? boardUrl : base + endpoint)
		await readyToOpen(page, press, fromBoard ? card : entry)
		if (fromBoard) {
			await press(card)
			await expect(detail).toBeVisible()
		}
		await expect(entry).toBeVisible()
		await page.evaluate(() => (window.uploadBoardDocument = true))
		const overlay = await choose(owner, 'files', original)
		if (legacy) {
			const failure = detail.locator('.attachment-upload-status .upload-row').first()
			await expect(failure).toHaveAttribute('data-stage', 'error')
			await expect(failure).toContainText('HTTP 500')
			await shot('phone-upload-rejected')
			assert.deepEqual(requests, [500])
			assert.equal((await send(endpoint)).attachments?.length ?? 0, 0)
			await choose(owner, 'files', original)
			await expect(failure).toHaveAttribute('data-stage', 'done')
		} else {
			await expect(overlay.getByText('No reliable receipt.', { exact: false })).toBeVisible()
			await expect(button(overlay, 'Retry files not uploaded')).toHaveCount(0)
			await shot('phone-upload-rejected')
			assert.deepEqual(requests, [500])
			assert.equal((await send(endpoint)).attachments?.length ?? 0, 0)
			await press(button(overlay, 'Check task attachments'))
			await expect(
				overlay.getByRole('status').filter({ hasText: 'No task attachments match this name and size.' }),
			).toBeVisible()
			assert.deepEqual(requests, [500])
			const repeat = button(overlay, 'Upload this file again anyway')
			await shot('phone-upload-checked')
			await press(repeat)
			await expect(overlay.getByRole('status')).toContainText('Uploaded 1 / 1')
			await press(button(overlay, 'Done'))
			await expect(overlay).toHaveCount(0)
			await expect(entry).toBeFocused()
		}
		assert.deepEqual(requests, [500, 201])
		await expect(storedFile(detail)).toBeVisible()
		const records = (await send(endpoint)).attachments
		assert.equal(records.length, 1)
		assert.deepEqual(await (await owner.file(path + '/' + records[0].id)).body(), original.buffer)
		await shot('phone-upload-persisted')
		if (fromBoard) {
			if (legacy) {
				await clearLegacyTransfer(page, press)
				await press(detail.locator('.task-view .task-properties .close'))
			} else await press(button(detail, 'Close'))
			await expect(page).toHaveURL(boardUrl)
			await expect(detail).toHaveCount(0)
			if (!legacy) await expect(card).toBeFocused()
			await press(card)
			await expect(storedFile(detail)).toBeVisible()
			assert.equal(await page.evaluate(() => window.uploadBoardDocument), true)
			assert.deepEqual(requests, [500, 201])
			assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
			await shot('phone-upload-reopened')
		}
		const detailUrl = page.url()
		await page.reload()
		await expect(storedFile(detail)).toBeVisible()
		await expect(page).toHaveURL(detailUrl)
		assert.deepEqual(requests, [500, 201])
		if (width === 320) {
			await send(projectPath + '/users', 'POST', { username: 'visitor', permission: 0 }, 201)
			const reader = await actor(width, 'visitor', height)
			try {
				await reader.page.goto(base + endpoint)
				await expect(storedFile(reader.page)).toBeVisible()
				await expect(button(reader.page, legacy ? 'Add Attachments' : 'Upload')).toHaveCount(0)
				assert.equal((await reader.upload(path, original)).status(), 403)
				assert.equal((await send(endpoint)).attachments.length, 1)
			} finally {
				await reader.context.close()
			}
		}
		console.log(
			version,
			width,
			fromBoard
				? 'phone board upload 500, explicit retry, byte readback and same-document reopen PASS'
				: 'direct task upload 500, explicit retry, exact bytes and reload PASS',
		)
	} finally {
		await owner.context.close()
	}
}

async function attachmentPdf(width) {
	const owner = await actor(width, 'reader', width === 390 ? 844 : 900)
	const { page, send, press, shot } = owner
	const original = {
		name: 'task-document.pdf',
		mimeType: 'application/pdf',
		buffer: await readFile(new URL('../../frontend/tests/fixtures/test.pdf', import.meta.url)),
	}
	try {
		const project = await send('/projects', 'POST', { title: 'Task PDF preview project' }, 201)
		const task = await send(
			'/projects/' + project.id + '/tasks',
			'POST',
			{ title: 'Read an attached PDF' },
			201,
		)
		const endpoint = '/tasks/' + task.id
		await page.goto(base + endpoint)
		const upload = button(page, legacy ? 'Add Attachments' : 'Upload')
		await readyToOpen(page, press, upload)
		const transfer = await choose(owner, 'files', original)
		if (legacy)
			await expect(page.locator('.attachment-upload-status .upload-row').first()).toHaveAttribute(
				'data-stage',
				'done',
			)
		else {
			await expect(transfer.getByRole('status')).toContainText('Uploaded 1 / 1')
			await press(button(transfer, 'Done'))
		}
		const buttonToPreview = button(page, original.name)
		await shot('task-pdf-stored')
		const [attachment] = (await send(endpoint)).attachments
		const attachmentPath = endpoint + '/attachments/' + attachment.id
		assert.equal(attachment.file.size, original.buffer.length)
		await expect(buttonToPreview).toBeVisible()
		if (legacy) await clearLegacyTransfer(page, press)

		let downloads = 0
		page.on('download', () => downloads++)
		const bad = !legacy && width === 1440
		if (bad) {
			let once = true
			await page.route(
				(url) => new URL(url).pathname === '/api/v2' + attachmentPath,
				(route) => {
					if (!once || route.request().method() !== 'GET') return route.continue()
					once = false
					return route.fulfill({ contentType: 'text/html', body: '<p>Unexpected HTML response</p>' })
				},
			)
		}
		await press(buttonToPreview)
		const preview = legacy
			? page.getByRole('dialog', { name: 'PDF preview', exact: false })
			: page.getByRole('dialog', { name: original.name, exact: true })
		const frame = legacy ? page.locator('iframe.pdf-preview-iframe') : preview.locator('iframe')
		const close = legacy ? preview.locator('.modal-container > .close') : button(preview, 'Close')
		const expectFallback = async () => {
			await expect(preview.getByRole('status')).toContainText('This browser cannot display PDFs here.')
			await expect(frame).toHaveCount(0)
			const download = page.waitForEvent('download')
			await press(button(preview, 'Download original'))
			assert.deepEqual(await readFile(await (await download).path()), original.buffer)
			await shot('task-pdf-download-fallback')
			await press(close)
			await expect(buttonToPreview).toBeFocused()
		}
		const supportsInline = await page.evaluate(() => navigator.pdfViewerEnabled)
		if (!supportsInline && !legacy) {
			assert.equal(downloads, 0)
			await expectFallback()
			console.log(
				version,
				width,
				'browser without an inline PDF viewer downloads the exact original on request PASS',
			)
			return
		}
		if (bad) {
			await expect(preview.getByRole('alert')).toBeVisible()
			await expect(frame).toHaveCount(0)
			await expect(page.getByText('Unexpected HTML response', { exact: true })).toHaveCount(0)
			await shot('task-pdf-invalid-response')
			await press(button(preview, 'Retry'))
		}
		await expect(frame).toBeVisible()
		const source = await frame.getAttribute('src')
		assert.match(source, /^blob:/)
		const media = await page.evaluate(async (source) => {
			const data = await (await fetch(source)).blob()
			return { type: data.type, bytes: [...new Uint8Array(await data.arrayBuffer())] }
		}, source)
		assert.equal(media.type, 'application/pdf')
		assert.deepEqual(Buffer.from(media.bytes), original.buffer)
		if (supportsInline) {
			await expect.poll(async () => (await frame.boundingBox())?.height).toBeGreaterThan(400)
			await expect.poll(async () => {
				const screenshot = await frame.screenshot({ animations: 'disabled' })
				return page.evaluate(async (data) => {
					const bitmap = await createImageBitmap(new Blob([Uint8Array.from(atob(data), (v) => v.charCodeAt(0))], { type: 'image/png' }))
					const canvas = new OffscreenCanvas(bitmap.width, bitmap.height)
					const ctx = canvas.getContext('2d')
					ctx.drawImage(bitmap, 0, 0)
					bitmap.close()
					const { data: pixels } = ctx.getImageData(0, 0, canvas.width, canvas.height)
					let white = 0
					for (let y = Math.floor(canvas.height * 0.2); y < canvas.height * 0.9; y += 3) {
						for (let x = Math.floor(canvas.width * 0.1); x < canvas.width * 0.9; x += 3) {
							const pixel = (y * canvas.width + x) * 4
							if (pixels[pixel] > 245 && pixels[pixel + 1] > 245 && pixels[pixel + 2] > 245) white++
						}
					}
					return white
				}, screenshot.toString('base64'))
			}, { timeout: 8000, message: 'white native PDF page painted inside the otherwise dark viewer' }).toBeGreaterThan(150)
		}
		if (supportsInline) assert.equal(downloads, 0)
		await page.screenshot({
			path: join(folder, 'task-pdf-preview-' + width + '.png'),
			animations: 'disabled',
		})
		if (legacy && width === 390) {
			const backdrop = await preview.locator('.modal-container').evaluate((node) => {
				for (const y of [2, innerHeight / 2, innerHeight - 2]) {
					for (const x of [2, innerWidth / 2, innerWidth - 2]) {
						if (document.elementFromPoint(x, y) === node) return { x, y }
					}
				}
				return null
			})
			if (backdrop) await page.touchscreen.tap(backdrop.x, backdrop.y)
			else await preview.dispatchEvent('cancel', { cancelable: true })
			console.log(
				version,
				width,
				'old PDF dismiss uses',
				backdrop ? 'a touch on the backdrop' : 'the native dialog cancel event',
			)
		} else await press(close)
		await expect(frame).toHaveCount(0)
		assert.equal(
			await page.evaluate(
				async (source) =>
					fetch(source).then(
						() => true,
						() => false,
					),
				source,
			),
			false,
		)
		if (!legacy) await expect(buttonToPreview).toBeFocused()
		if (supportsInline) assert.equal(downloads, 0)
		console.log(
			version,
			width,
			'authorized PDF preview typed blob matches original bytes and is released on close PASS',
		)
		if (!legacy && width === 390) {
			await page.evaluate(() => Object.defineProperty(navigator, 'pdfViewerEnabled', { value: false }))
			await press(buttonToPreview)
			await expectFallback()
			assert.equal(downloads, 1)
			console.log(
				version,
				width,
				'simulated missing native PDF viewer yields one explicit exact download PASS',
			)
		}
	} finally {
		await owner.context.close()
	}
}

async function detachAttachment(width) {
	const owner = await actor(width, 'reader', width === 320 ? 740 : 900)
	const viewer = await actor(width, 'visitor', width === 320 ? 740 : 900)
	const { page, send, press, shot } = owner
	try {
		const project = await send('/projects', 'POST', { title: 'Attachment removal ' + width }, 201)
		const projectPath = '/projects/' + project.id
		await send(projectPath + '/users', 'POST', { username: 'visitor', permission: 0 }, 201)
		const { views } = await send(projectPath)
		const view = views.find(({ view_kind }) => view_kind === 'kanban')
		const task = await send(projectPath + '/tasks', 'POST', {
			title: 'Move a file off its task',
			bucket_id: view.default_bucket_id,
		}, 201)
		const path = '/tasks/' + task.id
		const files = path + '/attachments'
		const boardUrl = base + projectPath + '/' + view.id
		const detail = taskDrawer(page)
		const card = boardCard(page, task)
		const filename = note.name
		const findAttachment = (scope) => attachmentName(scope, filename)
		const remove = (scope) => legacy
			? scope.locator('.attachment-info-meta-button:has(svg[data-icon="trash-can"])').first()
			: button(scope, 'Detach ' + filename)
		const close = () => {
			if (legacy && width >= 500) return page.goBack()
			return press(legacy ? detail.locator('.task-view .task-properties .close') : button(detail, 'Close'))
		}
		const paperclip = legacy
			? page.locator(`.kanban .task[data-task-id="${task.id}"] .footer svg.fa-paperclip`)
			: page.locator(`[data-card="${task.id}"] [title="Attachments"]`)
		await page.goto(boardUrl)
		await readyToOpen(page, press, card)
		await page.evaluate(() => (window.detachBoardDocument = true))
		await press(card)
		const success = page.waitForResponse((response) => response.request().method() === 'POST' &&
			new URL(response.url()).pathname === '/api/v2' + files && response.status() === 201)
		const upload = await choose(owner, 'files', note)
		await success
		if (!legacy) await press(button(upload, 'Done'))
		await expect(findAttachment(detail)).toBeVisible()
		if (legacy) await clearLegacyTransfer(page, press)
		const [linked] = (await send(path)).attachments
		const file = files + '/' + linked.id
		const original = '/drive/files/' + linked.file.id
		await close()
		await expect(paperclip).toBeVisible()
		assert.equal(await page.evaluate(() => window.detachBoardDocument), true)
		await press(card)
		await expect(findAttachment(detail)).toBeVisible()
		await viewer.page.goto(base + path)
		await expect(findAttachment(viewer.page)).toBeVisible()
		await expect(remove(viewer.page)).toHaveCount(0)
		assert.deepEqual(await (await viewer.file(file)).body(), note.buffer)
		await viewer.send(file, 'DELETE', undefined, 403)
		const deletes = []
		page.on('response', (response) => {
			if (response.request().method() === 'DELETE' && new URL(response.url()).pathname === '/api/v2' + file)
				deletes.push(response.status())
		})
		await press(remove(detail))
		const confirmation = legacy ? page.locator('dialog[open] .modal-content').filter({ has: button(page, 'Do it!') })
			: page.getByRole('dialog', { name: 'Detach from task', exact: true })
		await expect(confirmation).toBeVisible()
		await shot('task-attachment-detach-confirmation')
		await press(button(confirmation, 'Cancel'))
		await expect(confirmation).toBeHidden()
		assert.deepEqual(deletes, [])
		assert.equal((await send(path)).attachments.length, 1)
		await press(remove(detail))
		await press(button(confirmation, legacy ? 'Do it!' : 'Detach'))
		await expect(findAttachment(detail)).toHaveCount(0)
		assert.deepEqual(deletes, [204])
		assert.deepEqual((await send(path)).attachments ?? [], [])
		assert.equal((await owner.file(file)).status(), 404)
		if (!legacy) {
			const preserved = await owner.file(original + '/download')
			assert.equal(preserved.status(), 200)
			assert.deepEqual(await preserved.body(), note.buffer)
		}
		await close()
		if (!legacy) {
			// A missing marker alone cannot prove that history.back() has completed.
			await expect(detail).toBeHidden()
			await expect(page).toHaveURL(boardUrl)
			await expect(card).toBeVisible()
		}
		await expect(paperclip).toHaveCount(0)
		assert.equal(await page.evaluate(() => window.detachBoardDocument), true)
		await page.reload()
		try {
			await expect(card).toBeVisible()
		} catch (error) {
			console.log(version, width, 'detach reload state', await page.evaluate(() => ({
				board: !!document.querySelector('[data-board]'),
				task: new URL(location.href).searchParams.has('task'),
				drawer: !!document.querySelector('dialog.detail[open]'),
				cards: document.querySelectorAll('[data-open]').length,
				login: !!document.querySelector('input[autocomplete=username]'),
			})))
			await shot('task-attachment-reload-failure')
			throw error
		}
		await expect(paperclip).toHaveCount(0)
		await press(card)
		await expect(detail).toBeVisible()
		await expect(findAttachment(detail)).toHaveCount(0)
		await shot('task-attachment-detached')
		console.log(version, width, 'one detach, cancel and reader guard, attachment marker and reload agree PASS')
	} finally {
		await Promise.all([owner.context.close(), viewer.context.close()])
	}
}

async function pasteTaskImage(width) {
	const owner = await actor(width, 'reader', width === 320 ? 740 : 900)
	const { context, page, send, press, shot } = owner
	try {
		const project = await send('/projects', 'POST', { title: 'Task paste ' + width }, 201)
		const task = await send('/projects/' + project.id + '/tasks', 'POST', { title: 'Paste into this task' }, 201)
		const path = '/tasks/' + task.id
		const uploadPath = '/api/v2' + path + '/attachments'
		const uploads = []
		page.on('request', (request) => {
			if (request.method() === 'POST' && new URL(request.url()).pathname === uploadPath) uploads.push(request)
		})
		await page.goto(base + path)
		const edit = legacy ? page.locator('.task-view .details.content.description .tiptap.ProseMirror')
			: page.getByRole('textbox', { name: 'Task description' })
		if (legacy) await readyToOpen(page, press, edit)
		else {
			const open = button(page, 'Edit description')
			await readyToOpen(page, press, open)
			await press(open)
		}
		await expect(edit).toBeVisible()
		await edit.focus()
		const rich = { html: '<p>H<sub>2</sub>O and x<sup>2</sup></p>', text: 'H₂O and x²' }
		if (engine === 'webkit') {
			await edit.evaluate((node, { html, text }) => {
				const clipboardData = new DataTransfer()
				clipboardData.setData('text/html', html)
				clipboardData.setData('text/plain', text)
				node.dispatchEvent(new ClipboardEvent('paste', { clipboardData, bubbles: true, cancelable: true }))
			}, rich)
		} else {
			await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: base })
			await page.evaluate(async ({ html, text }) => {
				await navigator.clipboard.write([new ClipboardItem({
					'text/html': new Blob([html], { type: 'text/html' }),
					'text/plain': new Blob([text], { type: 'text/plain' }),
				})])
			}, rich)
			await edit.press('Control+V')
		}
		await expect(edit.locator('sub')).toHaveText('2')
		await expect(edit.locator('sup')).toHaveText('2')
		await expect(edit).toContainText('H2O and x2')
		assert.equal(uploads.length, 0)
		console.log(version, width, 'pasting formatted text retains subscript and superscript PASS')
		const pasted = await readFile(new URL('../../frontend/tests/fixtures/image.jpg', import.meta.url))
		async function pasteFile() {
			await edit.focus()
			await edit.press('Control+End')
			return edit.evaluate((node, data) => {
				const bytes = Uint8Array.from(atob(data), (value) => value.charCodeAt(0))
				const clipboardData = new DataTransfer()
				clipboardData.items.add(new File([bytes], 'image.jpg', { type: 'image/jpeg' }))
				return !node.dispatchEvent(new ClipboardEvent('paste', { clipboardData, bubbles: true, cancelable: true }))
			}, pasted.toString('base64'))
		}
		const modal = page.getByRole('dialog', { name: legacy ? 'Choose how to upload images' : 'Upload task attachments' })
		try {
			await pasteFile()
			await expect(modal).toBeVisible({ timeout: 3500 })
		} catch (error) {
			assert.equal(uploads.length, 0)
			assert.deepEqual((await send(path)).attachments ?? [], [])
			await shot('task-paste-missing-confirmation')
			throw error
		}
		assert.equal(uploads.length, 0)
		await press(button(modal, 'Cancel'))
		await expect(modal).toHaveCount(0)
		await expect(edit).toContainText('H2O and x2')
		assert.deepEqual((await send(path)).attachments ?? [], [])
		await pasteFile()
		await shot('task-paste-confirmation')
		const success = page.waitForResponse((response) => response.request().method() === 'POST' &&
			new URL(response.url()).pathname === uploadPath && response.status() === 201)
		await press(button(modal, legacy ? 'Upload images' : 'Start upload'))
		await success
		if (!legacy) await press(button(modal, 'Done'))
		const alt = legacy ? page.getByPlaceholder('Describe this image') : page.getByRole('textbox', { name: 'Image alt text' })
		await expect(alt).toBeVisible()
		await alt.fill('Pasted screenshot')
		await alt.press('Enter')
		if (!legacy) await edit.locator('.task-image').scrollIntoViewIfNeeded()
		const image = edit.getByRole('img', { name: 'Pasted screenshot' })
		await expect(image).toBeVisible()
		await expect.poll(() => image.evaluate((img) => img.naturalWidth)).toBeGreaterThan(0)
		if (legacy) await edit.press('Control+s')
		else await press(button(page, 'Save description'))
		await expect.poll(async () => (await send(path)).description).toMatch(/alt="Pasted screenshot"/)
		const stored = await send(path)
		assert.match(stored.description, /<sub>2<\/sub>O and x<sup>2<\/sup>/)
		assert.equal(uploads.length, 1)
		assert.equal(stored.attachments.length, 1)
		assert.deepEqual(await (await owner.file(path + '/attachments/' + stored.attachments[0].id)).body(), pasted)
		await page.reload()
		if (!legacy) await page.getByRole('region', { name: 'Description', exact: true })
			.locator('.task-image').scrollIntoViewIfNeeded()
		await expect(page.getByRole('img', { name: 'Pasted screenshot' })).toBeVisible()
		await shot('task-paste-saved')
		console.log(version, width, 'pasted file confirmation, cancel, alt text and exact stored attachment PASS')
	} finally {
		await context.close()
	}
}

try {
	if (phoneRetry === '1') {
		for (const width of [320, 390]) await retryUpload(width)
	} else if (directRetry === '1') {
		await retryUpload(1440, false)
	} else if (pdfPreview === '1') {
		for (const width of [1440, 390]) await attachmentPdf(width)
	} else if (boardRate === '1') {
		for (const width of [1440, 390]) await measured(width, true)
	} else if (detach === '1') {
		for (const width of [1440, 320]) await detachAttachment(width)
	} else if (pasteImage === '1') {
		for (const width of [1440, 320]) await pasteTaskImage(width)
	} else {
		for (const width of [1440, 390]) await flow(width)
		if (!legacy && observe !== '1') await accountIsolation()
		if (observe !== '1') for (const width of [1440, 390]) await measured(width)
	}
	assert.deepEqual(remote, [])
} finally {
	await browser.close()
}
