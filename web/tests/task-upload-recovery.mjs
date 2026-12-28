import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { chromium, expect as baseExpect } from '@playwright/test'

const {
	LAB_ORIGIN: base,
	LAB_DATABASE: database,
	APP_EVIDENCE: folder,
	APP_VERSION: version,
	UPLOAD_OBSERVE: observe,
	SYNTHETIC_LAB_LOGIN: password,
	BROWSER_PATH: executablePath,
} = process.env
assert.match(base, /^http:\/\/127\.0\.0\.1:[1-9]\d+$/)
assert.match(database, /^rehearsal_[0-9a-f]{12}_b$/)
assert(password && !process.env.DATABASE_URL)
const api = base + '/api/v2'
const legacy = version === 'legacy'
const expect = baseExpect.configure({ timeout: 10000 })
const browser = await chromium.launch({ executablePath })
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

async function actor(width, username = 'reader') {
	const phone = width === 390
	const context = await browser.newContext({
		locale: 'en-US',
		viewport: { width, height: 900 },
		hasTouch: phone,
		isMobile: phone,
		serviceWorkers: 'block',
	})
	await context.route('**/*', (route) => {
		if (new URL(route.request().url()).origin === base) return route.continue()
		remote.push('outbound browser request')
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
	return { context, page, send, press, shot, file }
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

async function measured(width) {
	const actorAtWidth = await actor(width)
	const { page, context, send, shot } = actorAtWidth
	try {
		const project = await send('/projects', 'POST', { title: 'Measured task transfer' }, 201)
		const task = await send(
			'/projects/' + project.id + '/tasks',
			'POST',
			{ title: 'Measure exact bytes' },
			201,
		)
		const endpoint = '/tasks/' + task.id
		await page.goto(base + endpoint)
		const entry = button(page, legacy ? 'Add Attachments' : 'Upload')
		if (legacy) {
			const reload = button(page, 'Reload page')
			await expect(entry.or(reload).first()).toBeVisible()
			if (await reload.isVisible()) await actorAtWidth.press(reload)
		}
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
		await cdp.detach()
		console.log(version, width, 'live rate unoccluded, completed 100% average and real file bytes verified')
	} finally {
		await context.close()
	}
}

try {
	for (const width of [1440, 390]) await flow(width)
	if (!legacy && observe !== '1') await accountIsolation()
	if (observe !== '1') for (const width of [1440, 390]) await measured(width)
	assert.deepEqual(remote, [])
} finally {
	await browser.close()
}
