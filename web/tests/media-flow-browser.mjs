import { chromium, firefox, webkit, expect as baseExpect } from '@playwright/test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const { base, password, folder, case: selected } = JSON.parse(readFileSync(0, 'utf8'))
assert.match(base, /^https:\/\/127\.0\.0\.1:[1-9]\d+$/)
const engine = process.env.ENGINE ?? 'chromium'
const browser = await { chromium, firefox, webkit }[engine].launch({
	executablePath: process.env.BROWSER_PATH,
})
const expect = baseExpect.configure({ timeout: 12500 })
const api = base + '/api/v2'
const button = (root, name) => root.getByRole('button', { name, exact: true })
const attachmentDialog = (p) => p.getByRole('dialog', { name: 'Upload task attachments' })
const forbidden = []

async function actor(width, user = 'mapper') {
	const touch = width < 500
	const ctx = await browser.newContext({
		ignoreHTTPSErrors: true,
		viewport: { width, height: 900 },
		hasTouch: touch,
		isMobile: touch && engine !== 'firefox',
		locale: 'en-US',
		serviceWorkers: 'block',
	})
	await ctx.route('**/*', (route) => {
		if (new URL(route.request().url()).origin === base) return route.continue()
		forbidden.push('external request')
		return route.abort()
	})
	await ctx.routeWebSocket(
		(url) => url.host !== new URL(base).host,
		(ws) => ws.close(),
	)
	const p = await ctx.newPage()
	p.setDefaultTimeout(12500)
	p.on('pageerror', (error) => forbidden.push(error.name))
	const login = await ctx.request.post(api + '/login', { data: { username: user, password } })
	assert.equal(login.status(), 200)
	const headers = { Authorization: 'Bearer ' + (await login.json()).token }
	async function request(path, { method = 'GET', data, multipart, status = 200 } = {}) {
		const response = await ctx.request.fetch(api + path, { method, headers, data, multipart })
		assert.equal(response.status(), status, method + ' ' + path)
		return response
	}
	const { id } = await (await request('/user')).json()
	await p.addInitScript((id) => {
		for (const suffix of ['auto', 'zh-CN', 'en']) {
			localStorage.setItem('astering.ui.person.' + id + '.lang.' + suffix, 'en')
			localStorage.setItem('astering.ui.person.' + id + '.theme.' + suffix, 'stars')
		}
	}, id)
	return { ctx, p, request }
}

async function project(actor, name) {
	const row = await (
		await actor.request('/projects', { method: 'POST', data: { title: name }, status: 201 })
	).json()
	const path = '/projects/' + row.id
	const detail = await (await actor.request(path)).json()
	const board = detail.views.find((view) => view.view_kind === 'kanban')
	return { path, board, url: base + path + '/' + board.id, settings: base + path + '/settings/background' }
}

async function image(p, type, color = '#185dc3') {
	const raw = await p.evaluate(
		({ type, color }) => {
			const canvas = document.createElement('canvas')
			canvas.width = 64
			canvas.height = 32
			const context = canvas.getContext('2d')
			context.fillStyle = color
			context.fillRect(0, 0, canvas.width, canvas.height)
			context.fillStyle = '#ffee21'
			context.fillRect(12, 6, 32, 18)
			return canvas.toDataURL(type).split(',')[1]
		},
		{ type, color },
	)
	return { name: 'test.' + type.split('/')[1], mimeType: type, buffer: Buffer.from(raw, 'base64') }
}

async function sendAttachment(p, convert) {
	const modal = attachmentDialog(p)
	if (convert) await modal.getByRole('radio', { name: 'Convert to WebP' }).check()
	await button(modal, 'Start upload').click()
	await expect(modal.getByRole('status')).toContainText('Uploaded 1 / 1')
	await button(modal, 'Done').click()
	await expect(modal).toHaveCount(0)
}

async function assertWebP(response) {
	const blob = await response.body()
	assert.equal(response.headers()['content-type'], 'image/webp')
	assert.equal(blob.subarray(0, 4).toString(), 'RIFF')
	assert.equal(blob.subarray(8, 12).toString(), 'WEBP')
	return blob
}

async function local(width) {
	const owner = await actor(width)
	const { p, ctx, request } = owner
	const { path, url, settings, board } = await project(owner, 'Empty survey ' + width)
	const firstColumn = p.locator('[data-lane="' + board.default_bucket_id + '"]')
	await p.goto(url)
	assert.equal(await p.evaluate(() => isSecureContext), true)
	await expect(firstColumn.getByText('No tasks yet', { exact: true })).toBeVisible()
	await button(firstColumn, 'New task').click()
	const title = firstColumn.getByRole('textbox', { name: 'Task title' })
	await expect(title).toBeFocused()
	await expect(firstColumn.getByText('Paste several lines to add one task per line.')).toBeVisible()
	await title.fill('First survey ' + width)
	await title.press('Enter')
	const card = button(firstColumn, 'First survey ' + width)
	await expect(card).toBeVisible()
	await p.reload()
	await expect(card).toBeVisible()
	await p.screenshot({ path: join(folder, width + '-first-task.png') })
	const id = Number(await card.getAttribute('data-open'))

	await p.goto(base + path + '/settings/edit')
	const palette = p.getByRole('group', { name: 'Project color' })
	await expect(palette).toBeVisible()
	const color = button(palette, '#0577c6')
	await color.click()
	await expect(color).toHaveAttribute('aria-pressed', 'true')
	assert(
		await palette.evaluate((node) => {
			const bounds = node.getBoundingClientRect()
			return [...node.querySelectorAll('button')].every((item) => {
				const swatch = item.getBoundingClientRect()
				return swatch.left >= bounds.left && swatch.right <= Math.min(bounds.right, innerWidth)
			})
		}),
	)
	await p.screenshot({ path: join(folder, width + '-color-palette.png') })
	await p.goto(settings)
	const png = await image(p, 'image/png')
	for (const convert of [true, false]) {
		await p.getByLabel('Image file').setInputFiles(png)
		await expect(p.getByRole('img', { name: 'Selected image' })).toBeVisible()
		if (convert) await p.getByRole('checkbox', { name: 'Compress as WebP' }).check()
		await button(p, 'Apply background').click()
		await expect(p.getByRole('status').filter({ hasText: 'Background updated.' })).toBeVisible()
		const response = await request(path + '/background')
		if (convert) await assertWebP(response)
		else assert.deepEqual(await response.body(), png.buffer)
	}
	await p.goto(base + '/tasks/' + id)
	const detail = p.getByRole('dialog', { name: 'Task details' })
	for (const convert of [true, false]) {
		const file = convert
			? { ...png, name: 'converted.png' }
			: { ...(await image(p, 'image/webp', '#123249')), name: 'original.webp' }
		const pick = p.waitForEvent('filechooser')
		await button(detail, 'Upload').click()
		await (await pick).setFiles(file)
		await sendAttachment(p, convert)
		const name = file.name.replace(/\.png$/, '.webp')
		await button(detail, 'Set cover ' + name).click()
		await expect(button(detail, 'Clear cover ' + name)).toBeVisible()
		const stored = await (await request('/tasks/' + id)).json()
		assert.ok(stored.cover_image_attachment_id)
		const raw = await assertWebP(
			await request('/tasks/' + id + '/attachments/' + stored.cover_image_attachment_id),
		)
		if (!convert) assert.deepEqual(raw, file.buffer)
		await p.reload()
		await expect(button(detail, 'Clear cover ' + name)).toBeVisible()
		await button(detail, name).click()
		const preview = p.getByRole('dialog', { name }).locator('img')
		await expect.poll(() => preview.evaluate((img) => img.naturalWidth)).toBeGreaterThan(0)
		await p.keyboard.press('Escape')
	}
	assert(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
	await p.screenshot({ path: join(folder, width + '-persisted-webp.png') })
	await p.goto(url)
	const onBoard = firstColumn.locator('[data-card="' + id + '"] .cover img')
	await expect(onBoard).toBeVisible()
	await expect.poll(() => onBoard.evaluate((img) => img.naturalWidth)).toBeGreaterThan(0)
	await p.screenshot({ path: join(folder, width + '-board-cover.png') })
	await ctx.close()
	console.log(
		'PASS',
		width,
		'empty task creation and reload, background original/WebP, original/converted task cover bytes and preview',
	)
}

async function editor(width) {
	const owner = await actor(width)
	const { p, ctx, request } = owner
	const { path, url } = await project(owner, 'Description survey ' + width)
	const created = await request(path + '/tasks', {
		method: 'POST',
		status: 201,
		data: {
			title: 'Image notes',
			description: '<p>link me</p>',
		},
	})
	const { id } = await created.json()
	const task = '/tasks/' + id
	await p.goto(url)
	await p.locator('[data-open="' + id + '"]').click()
	const detail = p.getByRole('dialog', { name: 'Task details' })
	await expect(detail).toBeVisible()
	assert.equal(await detail.evaluate((node) => node.matches(':modal')), true)
	await button(detail, 'Edit description').click()
	const edit = detail.getByRole('textbox', { name: 'Task description' })
	const tools = detail.getByRole('toolbar', { name: 'Formatting' })
	const visibleStop = () =>
		tools.evaluate(
			(node) =>
				Array.from(node.querySelectorAll('button:enabled')).filter(
					(item) => item.tabIndex === 0 && item.getClientRects().length,
				).length,
		)
	const bold = button(tools, 'Bold')
	await bold.focus()
	await p.keyboard.press('ArrowLeft')
	if (width < 500) {
		const more = button(tools, 'More formatting tools')
		await expect(more).toBeFocused()
		await p.keyboard.press('Enter')
		await expect(button(tools, 'Italic')).toBeFocused()
		for (const control of await tools.getByRole('button').all()) {
			await control.scrollIntoViewIfNeeded()
			await expect(control).toBeInViewport()
		}
		await p.keyboard.press('Escape')
		await expect(more).toBeFocused()
		await p.setViewportSize({ width: 900, height: 900 })
		await expect(bold).toBeFocused()
		await p.setViewportSize({ width, height: 900 })
		await expect(bold).toBeFocused()
	}
	await p.keyboard.press('Home')
	await expect(bold).toBeFocused()
	await p.keyboard.press('End')
	assert.equal(await visibleStop(), 1)
	await p.keyboard.press('Tab')
	assert.equal(await tools.evaluate((node) => node.contains(document.activeElement)), false)
	await edit.press('Control+Home')
	for (let i = 0; i < 'link me'.length; i++) await p.keyboard.press('Shift+ArrowRight')
	assert.equal(await p.evaluate(() => getSelection().toString()), 'link me')
	const link = button(tools, 'Link')
	const input = detail.getByRole('textbox', { name: 'Link URL' })
	await link.click()
	await expect(input).toBeFocused()
	await input.fill('https://')
	await input.press('Enter')
	await expect(detail.getByRole('alert')).toBeVisible()
	await input.press('Escape')
	await expect(detail).toBeVisible()
	await expect(edit).toBeFocused()
	await link.click()
	await link.click()
	await expect(input).toHaveCount(0)
	await expect(edit).toBeFocused()
	await link.click()
	await input.fill('https://example.invalid/survey')
	await input.press('Enter')
	await expect(edit.getByRole('link', { name: 'link me' })).toHaveAttribute(
		'href',
		'https://example.invalid/survey',
	)
	await edit.press('Control+End')
	const imageInput = detail.getByLabel('Description image file')
	for (const [i, useAlt] of [true, false].entries()) {
		const file = await image(p, 'image/png', useAlt ? '#134173' : '#336400')
		await imageInput.setInputFiles({ ...file, name: 'editor-' + i + '.png' })
		await sendAttachment(p, i === 0)
		const alt = detail.getByRole('textbox', { name: 'Image alt text' })
		await expect(alt).toBeFocused()
		await alt.fill(useAlt ? 'North ridge 北坡' : 'Discarded alt')
		await alt.press(useAlt ? 'Enter' : 'Escape')
		await expect(edit.locator('.task-image img').nth(i)).toHaveAttribute(
			'alt',
			useAlt ? 'North ridge 北坡' : '',
		)
		await edit.press('Control+End')
	}
	await button(detail, 'Save description').click()
	await button(detail, 'Done').click()
	await expect(edit).toHaveCount(0)
	const stored = await (await request(task)).json()
	assert.equal(stored.attachments.length, 2)
	assert.match(stored.description, /North ridge 北坡/)
	await assertWebP(
		await request(
			task + '/attachments/' + stored.attachments.find((item) => item.file.name.endsWith('.webp')).id,
		),
	)
	await p.reload()
	await expect(detail.getByRole('link', { name: 'link me' })).toHaveAttribute(
		'href',
		'https://example.invalid/survey',
	)
	await expect(detail.getByRole('img', { name: 'North ridge 北坡' })).toBeVisible()
	await p.screenshot({ path: join(folder, width + '-editor-saved.png') })
	await button(detail, 'Edit description').click()
	const attachmentRequest = api + task + '/attachments'
	let uploads = 0
	p.on('request', (entry) => {
		if (entry.url() === attachmentRequest && entry.method() === 'POST') uploads++
	})
	await p.evaluate((endpoint) => {
		const send = XMLHttpRequest.prototype.send
		XMLHttpRequest.prototype.send = function (body) {
			const receive = this.onload
			this.onload = (event) => {
				if (this.responseURL !== endpoint || this.status < 200 || this.status >= 300) {
					receive?.call(this, event)
					return
				}
				// Deliver an error to the application after the actual upload response.
				XMLHttpRequest.prototype.send = send
				this.onerror?.call(this, new ProgressEvent('error'))
			}
			send.call(this, body)
		}
	}, attachmentRequest)
	await imageInput.setInputFiles({ ...(await image(p, 'image/png')), name: 'lost-receipt.png' })
	const upload = attachmentDialog(p)
	const accepted = p.waitForResponse(
		(response) => response.url() === attachmentRequest && response.request().method() === 'POST',
	)
	await button(upload, 'Start upload').click()
	assert.ok((await accepted).ok())
	await expect(upload.getByRole('status')).toContainText('Confirmed uploads 0 / 1')
	await expect(upload.getByText('No reliable receipt. Refresh and check before retrying.')).toBeVisible()
	await expect(button(upload, 'Retry files not uploaded')).toHaveCount(0)
	await button(upload, 'Done').click()
	await expect(upload).toHaveCount(0)
	await expect(edit.locator('.task-image img')).toHaveCount(2)
	await expect(detail.getByRole('textbox', { name: 'Image alt text' })).toHaveCount(0)
	const after = await (await request(task)).json()
	assert.equal(uploads, 1)
	assert.equal(after.description, stored.description)
	assert.equal(after.attachments.filter((item) => item.file.name === 'lost-receipt.png').length, 1)
	await button(detail, 'Done').click()

	const marker = 'Synthetic long legacy description'
	const legacyBody =
		`<p>${marker} <img src="https://example.invalid/original.png" alt="Legacy diagram"></p>` +
		'<p>Calibration log for the northern survey station and the next observation window.</p>'.repeat(192)
	await p.addInitScript((marker) => {
		const prototype = HTMLTemplateElement.prototype
		const { get, set } =
			Object.getOwnPropertyDescriptor(prototype, 'innerHTML') ??
			Object.getOwnPropertyDescriptor(Element.prototype, 'innerHTML')
		window.longBodyPreparations = 0
		Object.defineProperty(prototype, 'innerHTML', {
			configurable: true,
			get,
			set(value) {
				if (typeof value === 'string' && value.includes(marker) && value.includes('<img'))
					window.longBodyPreparations++
				set.call(this, value)
			},
		})
	}, marker)
	const legacyTask = await (
		await request(path + '/tasks', {
			method: 'POST',
			status: 201,
			data: {
				title: 'Legacy image notes',
				description: legacyBody,
			},
		})
	).json()
	await p.goto(url + '?task=' + legacyTask.id)
	async function checkLegacy(expectedPreparations) {
		await expect(
			detail.getByText('Missing or external image · Legacy diagram', { exact: true }),
		).toBeVisible()
		await expect(
			detail.getByText('This description is read-only to preserve embedded media and special formatting.'),
		).toBeVisible()
		await expect(button(detail, 'Edit description')).toHaveCount(0)
		assert.equal(await p.evaluate(() => window.longBodyPreparations), expectedPreparations)
	}
	await checkLegacy(1)
	await button(detail, 'Close').click()
	await expect(detail).toHaveCount(0)
	await p.locator('[data-open="' + legacyTask.id + '"]').click()
	await checkLegacy(2)
	assert.equal((await (await request('/tasks/' + legacyTask.id)).json()).description, legacyBody)

	await request(path + '/users', {
		method: 'POST',
		status: 201,
		data: { username: 'visitor', permission: 0 },
	})
	const reader = await actor(width, 'visitor')
	await reader.p.goto(base + task)
	await expect(reader.p.getByRole('img', { name: 'North ridge 北坡' })).toBeVisible()
	await expect(button(reader.p, 'Upload and insert image')).toHaveCount(0)
	await request(path + '/users/visitor', { method: 'DELETE', status: 204 })
	const [denied] = await Promise.all([
		reader.p.waitForResponse((response) => {
			const { origin, pathname } = new URL(response.url())
			return origin === base && pathname === '/api/v2' + task && response.request().method() === 'GET'
		}),
		reader.p.goto(base + task),
	])
	assert.ok([403, 404].includes(denied.status()))
	await expect(reader.p.locator('.task-body')).toHaveCount(0)
	await reader.ctx.close()
	await ctx.close()
	console.log(
		'PASS',
		width,
		'actual Kanban dialog keyboard toolbar and link, image upload with confirm/cancel alt text, stored bytes, lost receipt, legacy source, reader',
	)
}

async function pause() {
	const owner = await actor(1440)
	const { p, ctx, request } = owner
	const { path, url, board } = await project(owner, 'Description recovery survey')
	const previous = '<p>Saved description</p>'
	const { id } = await (
		await request(path + '/tasks', {
			method: 'POST',
			status: 201,
			data: {
				title: 'Review network status',
				description: previous,
			},
		})
	).json()
	const task = '/tasks/' + id
	const taskURL = api + task
	const data = new RegExp(path + '/views/' + board.id + '/buckets/tasks(?:\\?|$)')
	const read = async () => (await (await request(task)).json()).description
	const writes = []
	let unavailable = true
	let failedReads = 0
	p.on('request', (entry) => {
		if (entry.url() === taskURL && entry.method() === 'PATCH') writes.push(entry.method())
	})
	await p.goto(url)
	await p.locator('[data-open="' + id + '"]').click()
	const detail = p.getByRole('dialog', { name: 'Task details' })
	const edit = detail.getByRole('textbox', { name: 'Task description' })
	const recovery = p.getByRole('dialog', { name: 'Board recovery' })
	await button(detail, 'Edit description').click()
	await edit.fill('Draft while permissions are unknown')
	await p.route(data, (route) => {
		if (!unavailable) return route.continue()
		failedReads++
		return route.fulfill({ status: 503, json: {} })
	})
	await ctx.setOffline(true)
	await expect(p.locator('.mast .offline')).toBeVisible()
	await expect(recovery).toHaveCount(0)
	await expect(edit).toBeFocused()
	await expect(edit).toHaveAttribute('contenteditable', 'true')
	await expect(detail.locator('.tools').first()).toHaveJSProperty('inert', true)
	await expect(detail.locator('.task-reading > .links')).toHaveJSProperty('inert', true)
	await edit.press('End')
	await p.keyboard.insertText(' and offline')
	const draft = 'Draft while permissions are unknown and offline'
	await expect(edit).toHaveText(draft)
	await expect(button(detail, 'Save description')).toBeDisabled()
	await p.waitForTimeout(5200)
	console.log('Offline description write attempts', writes.length)
	assert.equal(writes.length, 0)
	await ctx.setOffline(false)
	await expect.poll(() => failedReads).toBeGreaterThan(0)
	await expect(recovery).toBeVisible()
	await expect(p.locator('[aria-label="Task description"]')).toHaveAttribute('contenteditable', 'false')
	assert.equal(await read(), previous)
	assert.equal(writes.length, 0)
	unavailable = false
	await button(recovery, 'Refresh').click()
	await expect(recovery).toHaveCount(0)
	await expect(edit).toHaveText(draft)
	await expect(detail.locator('.description')).toContainText('Back online. Save or continue editing.')
	await expect(detail.locator('.tools').first()).toHaveJSProperty('inert', false)
	await expect(detail.locator('.task-reading > .links')).toHaveJSProperty('inert', false)
	await p.waitForTimeout(5200)
	assert.equal(writes.length, 0)
	await p.screenshot({ path: join(folder, 'draft-awaiting-review.png') })
	await button(detail, 'Save description').click()
	await expect.poll(read).toBe('<p>' + draft + '</p>')
	assert.equal(writes.length, 1)
	await expect(button(detail, 'Save description')).toHaveCount(0)

	let lost = 0
	await p.route(taskURL, async (route) => {
		if (route.request().method() !== 'PATCH') return route.continue()
		assert.ok((await route.fetch()).ok())
		lost++
		await route.abort('failed')
	})
	await edit.fill('Committed without a browser receipt')
	await button(detail, 'Save description').click()
	await expect.poll(() => lost).toBe(1)
	await expect(detail.getByRole('alert')).toHaveText(/Save unconfirmed|The description changed/)
	assert.equal(await read(), '<p>Committed without a browser receipt</p>')
	await ctx.setOffline(true)
	await expect(p.locator('.mast .offline')).toBeVisible()
	await ctx.setOffline(false)
	await expect(recovery).toHaveCount(0)
	await p.waitForTimeout(5200)
	assert.equal(writes.length, 2)
	assert.equal(lost, 1)

	await request(path + '/users', {
		method: 'POST',
		status: 201,
		data: { username: 'visitor', permission: 1 },
	})
	const collaborator = await actor(390, 'visitor')
	const collaboratorDetail = collaborator.p.getByRole('dialog', { name: 'Task details' })
	const collaboratorEdit = collaboratorDetail.getByRole('textbox', { name: 'Task description' })
	const collaboratorRecovery = collaborator.p.getByRole('dialog', { name: 'Board recovery' })
	let collaboratorWrites = 0
	collaborator.p.on('request', (entry) => {
		if (entry.url() === taskURL && entry.method() === 'PATCH') collaboratorWrites++
	})
	await collaborator.p.goto(url)
	await collaborator.p.locator('[data-open="' + id + '"]').click()
	await button(collaboratorDetail, 'Edit description').click()
	await collaboratorEdit.fill('Draft before access changed')
	await collaborator.ctx.setOffline(true)
	await expect(collaborator.p.locator('.mast .offline')).toBeVisible()
	await expect(collaboratorRecovery).toHaveCount(0)
	await expect(collaboratorEdit).toBeFocused()
	await request(path + '/users/visitor', { method: 'PUT', data: { username: 'visitor', permission: 0 } })
	await collaborator.ctx.setOffline(false)
	await expect(collaboratorRecovery).toHaveCount(0)
	await expect(collaboratorDetail.getByRole('textbox', { name: 'Unsent draft' })).toHaveValue(
		'Draft before access changed',
	)
	await expect(collaboratorEdit).toHaveCount(0)
	await expect(button(collaboratorDetail, 'Save description')).toHaveCount(0)
	await collaborator.p.waitForTimeout(5200)
	assert.equal(collaboratorWrites, 0)
	assert.equal(await read(), '<p>Committed without a browser receipt</p>')
	await collaborator.p.screenshot({ path: join(folder, 'draft-read-only-390.png') })
	await collaborator.ctx.close()
	await ctx.close()
	console.log(
		'PASS desktop actual board offline then 503 blocks autosave, verified access preserves draft, explicit save, response loss without replay after reconnect',
	)
	console.log('PASS mobile verified read-only downgrade preserves a copyable local draft with no writes')
}

async function catalogue(width) {
	const owner = await actor(width)
	const { ctx, p, request } = owner
	const { settings, path } = await project(owner, 'Catalogue survey ' + width)
	const requests = []
	p.on('request', (entry) => {
		const path = new URL(entry.url()).pathname
		if (path.includes('/unsplash')) requests.push([entry.method(), path])
	})
	await p.goto(settings)
	const gallery = p.locator('.photos')
	const input = gallery.getByRole('searchbox', { name: 'Search Unsplash' })
	await expect(input).toBeVisible()
	await input.fill('North ridge 北坡')
	assert.deepEqual(requests, [])
	await input.press('Enter')
	const photo = button(gallery, 'Preview 天文台')
	await photo.scrollIntoViewIfNeeded()
	await expect.poll(() => photo.locator('img').evaluate((node) => node.naturalWidth)).toBeGreaterThan(0)
	await button(gallery, 'Next').click()
	await expect(button(gallery, 'Next')).toBeDisabled()
	await button(gallery, 'Previous').click()
	await expect(button(gallery, 'Next')).toBeEnabled()
	const author = gallery.getByRole('link', { name: '天文台' })
	await expect(author).toHaveAttribute('href', /^https:\/\/unsplash\.com\/@astro\?/)
	await photo.click()
	const apply = button(p, 'Apply background')
	await expect(apply).toBeEnabled()
	await expect(p.getByRole('img', { name: 'Selected image' })).toBeVisible()
	assert.equal(requests.filter(([method]) => method === 'PUT').length, 0)
	await p.screenshot({ path: join(folder, 'catalogue-preview.png') })
	await apply.click()
	await expect(p.getByRole('status').filter({ hasText: 'Background updated.' })).toBeVisible()
	assert.equal(requests.filter(([method]) => method === 'PUT').length, 1)
	const saved = await (await request(path)).json()
	assert.equal(saved.background_information.unsplash_id, 'PX_1')
	assert.equal(saved.background_information.author, 'astro')
	await expect(p.getByRole('img', { name: 'Project background' })).toBeVisible()
	const reader = await actor(width, 'visitor')
	await request(path + '/users', {
		method: 'POST',
		status: 201,
		data: { username: 'visitor', permission: 0 },
	})
	await reader.p.goto(settings)
	await expect(reader.p.getByText('This project is read-only.')).toBeVisible()
	await expect(reader.p.getByRole('searchbox', { name: 'Search Unsplash' })).toHaveCount(0)
	const denial = await reader.request(path + '/backgrounds/unsplash', {
		method: 'PUT',
		status: 403,
		data: { id: 'PX_1' },
	})
	assert.equal(denial.headers()['x-astering-background-etag'], undefined)
	await reader.ctx.close()
	await ctx.close()
	console.log(
		'PASS',
		width,
		'HTTPS catalogue search confirmation, paging, thumbnail, preview, scoped application, attribution and read-only rejection',
	)
}

try {
	if (selected === 'catalogue') await catalogue(390)
	else if (selected === 'pause') await pause()
	else for (const width of [1440, 390]) await { local, editor }[selected](width)
	assert.deepEqual(forbidden, [])
} finally {
	await browser.close()
}
