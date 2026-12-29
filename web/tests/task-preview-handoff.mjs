import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { chromium, firefox, webkit, expect as baseExpect } from '@playwright/test'

const { base, password, checkUnrelated, checkPreviewRecovery } = JSON.parse(readFileSync(0, 'utf8'))
assert.match(base, /^http:\/\/127\.0\.0\.1:[1-9]\d+$/)
assert.match(process.env.BOARD_ISOLATED_CLONE, /^rehearsal_[a-f0-9]{12}_a$/)
const engine = process.env.ENGINE ?? 'chromium'
const expect = baseExpect.configure({ timeout: 12500 })
const browser = await { chromium, firefox, webkit }[engine].launch({
	executablePath: process.env.BROWSER_PATH,
})
const invalid = []

async function actor(username) {
	const context = await browser.newContext({
		locale: 'en-US',
		hasTouch: true,
		isMobile: engine !== 'firefox',
		serviceWorkers: 'block',
		viewport: { width: 390, height: 844 },
	})
	await context.route('**/*', (route) => {
		const url = new URL(route.request().url())
		if (url.origin === base || ['data:', 'blob:'].includes(url.protocol)) return route.continue()
		invalid.push('outbound request')
		return route.abort()
	})
	await context.routeWebSocket(
		(url) => url.host !== new URL(base).host,
		(ws) => {
			invalid.push('outbound websocket')
			ws.close()
		},
	)
	const login = await context.request.post(base + '/api/v2/login', {
		data: { username, password },
		maxRedirects: 0,
	})
	assert.equal(login.status(), 200)
	const headers = { Authorization: 'Bearer ' + (await login.json()).token }
	const request = (path, method = 'GET', { headers: extraHeaders, ...options } = {}) =>
		context.request.fetch(base + '/api/v2' + path, {
			method,
			headers: { ...headers, ...extraHeaders },
			maxRedirects: 0,
			...options,
		})
	const { id } = await (await request('/user')).json()
	await context.addInitScript((id) => {
		for (const suffix of ['auto', 'zh-CN', 'en'])
			localStorage.setItem(`astering.ui.person.${id}.lang.${suffix}`, 'en')
	}, id)
	const page = await context.newPage()
	page.setDefaultTimeout(12500)
	page.on('pageerror', (error) => invalid.push(error.name))
	return { context, page, request }
}

const taskPath = (row) => '/tasks/' + row.id
const previewPath = (row) => '/api/v2' + taskPath(row) + '/attachments/' + row.attachment + '/preview'
const detailPath = (row) => '/api/v2' + taskPath(row)
const isGet = (response, path) =>
	response.request().method() === 'GET' && new URL(response.url()).pathname === path
const taskDialog = (page) => page.locator('dialog.detail[open]')
const button = (root, name) => root.getByRole('button', { name, exact: true })
const bodyImage = (dialog) => dialog.locator('.description .task-image img')
async function reveal(dialog) {
	await dialog.locator('.description .task-image').scrollIntoViewIfNeeded()
	const image = bodyImage(dialog)
	await expect.poll(async () => image.evaluate((img) => img.naturalWidth)).toBeGreaterThan(0)
	return image.elementHandle()
}
const blobGone = (page, url) =>
	page.evaluate(async (url) => {
		try {
			return !(await fetch(url)).ok
		} catch {
			return true
		}
	}, url)

async function seed(request) {
	async function json(path, method, status, options) {
		const response = await request(path, method, options)
		assert.ok([status].flat().includes(response.status()), `${method} fixture status ${response.status()}`)
		return response.json()
	}
	const project = await json('/projects', 'POST', 201, { data: { title: 'Preview handoff' } })
	const projectPath = '/projects/' + project.id
	const views = (await json(projectPath, 'GET', 200)).views
	const view = views.find((item) => item.view_kind === 'kanban')
	assert.ok(view)
	const image = readFileSync(new URL('../../frontend/tests/fixtures/image-blue.png', import.meta.url))
	const cards = []
	for (const title of ['Survey start', 'Survey adjacent']) {
		const task = await json(projectPath + '/tasks', 'POST', 201, { data: { title } })
		const attachment = await json(taskPath(task) + '/attachments', 'POST', [200, 201], {
			multipart: { files: { name: 'synthetic-ridge.png', mimeType: 'image/png', buffer: image } },
		})
		const id = attachment.success[0].id
		await json(taskPath(task), 'PATCH', 200, {
			headers: { 'Content-Type': 'application/json-patch+json' },
			data: [
				{
					op: 'replace',
					path: '/description',
					value: `<p>${title}</p><p><img data-src="/api/v1${taskPath(task)}/attachments/${id}" src="#" alt="Ridge survey"></p>`,
				},
			],
		})
		cards.push({ id: task.id, title, attachment: id })
	}
	return { projectPath, boardPath: projectPath + '/' + view.id, cards }
}

async function openBoard(page, fixture) {
	const dialog = taskDialog(page)
	const card = (row) => page.locator(`[data-board] [data-open="${row.id}"]`)
	await page.goto(base + fixture.boardPath)
	const visibleCards = page.locator('[data-board] [data-open]')
	await expect(visibleCards).toHaveCount(2)
	const firstId = Number(await visibleCards.first().getAttribute('data-open'))
	const start = fixture.cards.find((record) => record.id === firstId)
	const target = fixture.cards.find((record) => record.id !== firstId)
	assert.ok(start && target)
	return { card, dialog, start, target }
}

async function previewRecovery(page, fixture) {
	for (const status of [403, 404, 503]) {
		// Start each status with a fresh in-page query cache and the same login.
		const { card, dialog, start, target } = await openBoard(page, fixture)
		const detail = (url) => url.origin === base && url.pathname === detailPath(target)
		const preview = (url) => url.origin === base && url.pathname === previewPath(target)
		// Hold the authoritative task while the provisional board card mounts its preview.
		const release = Promise.withResolvers()
		const holdDetail = async (route) => {
			if (route.request().method() !== 'GET') return route.fallback()
			await release.promise
			return route.continue()
		}
		let attempts = 0
		const failOnce = (route) => {
			if (route.request().method() !== 'GET') return route.fallback()
			if (++attempts === 1) return route.fulfill({ status, json: { message: 'Synthetic preview response' } })
			return route.continue()
		}
		await page.route(detail, holdDetail)
		await page.route(preview, failOnce)
		try {
			await card(start).tap()
			await expect(dialog.locator('h3')).toHaveText(start.title)
			await reveal(dialog)
			const failure = page
				.waitForResponse((response) => isGet(response, previewPath(target)))
				.then(
					(response) => ({ response }),
					(error) => ({ error }),
				)
			await dialog.locator('.navigation > button[aria-disabled]').last().tap()
			await expect(dialog.locator('h3')).toHaveText(target.title)
			const placeholder = dialog.locator('.description .task-image')
			await placeholder.scrollIntoViewIfNeeded()
			const outcome = await failure
			if (outcome.error) {
				const text = await placeholder.textContent()
				throw new Error(`Missing synthetic preview ${status} (${attempts} GET): ${text}`, {
					cause: outcome.error,
				})
			}
			assert.equal(outcome.response.status(), status)
			const provisional = await placeholder.elementHandle()
			const admitted = page.waitForResponse((response) => isGet(response, detailPath(target)))
			release.resolve()
			assert.equal((await admitted).status(), 200)
			await expect(dialog.locator('[data-edit-description]')).toBeVisible()
			if (status === 503) {
				try {
					await reveal(dialog)
				} catch (error) {
					const text = await placeholder.textContent()
					throw new Error(`Preview ${status} did not recover after task 200 (${attempts} GET): ${text}`, {
						cause: error,
					})
				}
				assert.equal(attempts, 2, 'The transient preview error gets exactly one retry')
			} else {
				await expect(placeholder).toHaveText('Preview unavailable · Ridge survey')
				const retry = page.waitForRequest(
					(request) => request.method() === 'GET' && preview(new URL(request.url())),
					{ timeout: 1750 },
				)
				await assert.rejects(retry, { name: 'TimeoutError' })
				assert.equal(attempts, 1, `No retry after preview ${status}`)
				await expect(bodyImage(dialog)).toHaveCount(0)
			}
			const samePreview = await placeholder.evaluate((node, old) => node === old, provisional)
			assert.equal(samePreview, true, 'Keep the preview mounted through verification and recovery')
			console.log(JSON.stringify({ transition: 'preview response', status, attempts, samePreview }))
			await dialog.locator('[data-detail-close]').tap()
			await expect(dialog).toHaveCount(0)
		} finally {
			release.resolve()
			await page.unroute(detail, holdDetail)
			await page.unroute(preview, failOnce)
		}
	}
}

async function handoff({ page, request }, fixture) {
	const { card, dialog, start, target } = await openBoard(page, fixture)
	const release = Promise.withResolvers()
	const gate = (url) => url.origin === base && url.pathname === detailPath(target)
	const delay = async (route) => {
		if (route.request().method() !== 'GET') return route.fallback()
		await release.promise
		return route.continue()
	}
	const previews = []
	page.on('request', (request) => {
		if (request.method() === 'GET' && new URL(request.url()).pathname === previewPath(target))
			previews.push('GET')
	})
	await page.route(gate, delay)
	try {
		await card(start).tap()
		await expect(dialog.locator('h3')).toHaveText(start.title)
		await reveal(dialog)
		const pending = page.waitForRequest(
			(request) => request.method() === 'GET' && gate(new URL(request.url())),
		)
		await dialog.locator('.navigation > button[aria-disabled]').last().tap()
		await pending
		await expect(dialog.locator('h3')).toHaveText(target.title)
		const provisional = await reveal(dialog)
		const oldURL = await provisional.getAttribute('src')
		assert.equal(previews.length, 1, 'Visible board-snapshot preview before detail response')
		const paragraph = dialog.locator('.description .task-body').getByText(target.title, { exact: true })
		const selected = await paragraph.evaluate((paragraph) => {
			const selection = document.getSelection()
			const range = document.createRange()
			range.selectNodeContents(paragraph)
			selection.removeAllRanges()
			selection.addRange(range)
			return selection.toString()
		})
		assert.equal(selected, target.title, 'Select the body text while the task GET is held')
		const admitted = page.waitForResponse((response) => isGet(response, detailPath(target)))
		release.resolve()
		assert.equal((await admitted).status(), 200)
		await expect(dialog.locator('[data-edit-description]')).toBeVisible()
		const settled = await reveal(dialog)
		// Observe repaint opportunities and IntersectionObserver delivery after the handoff.
		await page.evaluate(
			() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
		)
		const sameImage = await settled.evaluate((image, old) => image === old, provisional)
		assert.equal(sameImage, true, 'An identical image remains mounted after the authorized response')
		assert.equal(previews.length, 1, 'One request covers the mounted preview')
		assert.equal(
			await page.evaluate(() => document.getSelection()?.toString()),
			selected,
			'The reading selection survives the authorized response',
		)
		console.log(
			JSON.stringify({
				transition: 'board to accepted detail',
				previews: previews.length,
				sameImage,
				selectionPreserved: true,
			}),
		)

		const settledURL = await settled.getAttribute('src')
		await dialog.locator('[data-detail-close]').tap()
		await expect(dialog).toHaveCount(0)
		await expect.poll(() => blobGone(page, settledURL)).toBe(true)
		await card(target).tap()
		const reopened = await reveal(dialog)
		assert.equal(previews.length, 2, 'Reopening revalidates the image')
		const activeURL = await reopened.getAttribute('src')
		assert.notEqual(activeURL, settledURL)
		console.log(JSON.stringify({ transition: 'reopened image', revalidated: true, oldBlobRevoked: true }))
		if (checkUnrelated) {
			const chooser = page.waitForEvent('filechooser')
			await button(dialog.locator('.files'), 'Upload').tap()
			await (
				await chooser
			).setFiles({
				name: 'survey-note.txt',
				mimeType: 'text/plain',
				buffer: Buffer.from('Synthetic survey note'),
			})
			const upload = page.getByRole('dialog', { name: 'Upload task attachments' })
			await button(upload, 'Start upload').tap()
			await expect(upload.getByRole('status')).toContainText('Uploaded 1 / 1')
			await button(upload, 'Done').tap()
			await expect(dialog.getByText('survey-note.txt', { exact: true })).toBeVisible()
			const retained = await reveal(dialog)
			assert.equal(await retained.evaluate((image, old) => image === old, reopened), true)
			assert.equal(previews.length, 2, 'An unreferenced file does not reload the mounted image')
			console.log(
				JSON.stringify({ transition: 'unrelated attachment', sameImage: true, previews: previews.length }),
			)
		}

		await button(dialog, 'Detach synthetic-ridge.png').tap()
		await button(page.getByRole('dialog', { name: 'Detach from task', exact: true }), 'Detach').tap()
		await expect(bodyImage(dialog)).toHaveCount(0)
		await expect.poll(() => blobGone(page, activeURL)).toBe(true)
		assert.equal(
			(await request(taskPath(target) + '/attachments/' + target.attachment + '/preview?size=xl')).status(),
			404,
		)
		assert.equal(previews.length, 2, 'No inline request for a detached attachment')
		assert.equal(await blobGone(page, oldURL), true)
		console.log(JSON.stringify({ transition: 'detached image', blobRevoked: true, previewStatus: 404 }))
	} finally {
		release.resolve()
		await page.unroute(gate, delay)
	}

	const projectUsers = fixture.projectPath + '/users'
	assert.equal(
		(await request(projectUsers, 'POST', { data: { username: 'visitor', permission: 0 } })).status(),
		201,
	)
	const reader = await actor('visitor')
	try {
		const drawer = taskDialog(reader.page)
		await reader.page.goto(base + fixture.boardPath + '?task=' + start.id)
		const oldImage = await reveal(drawer)
		const oldURL = await oldImage.getAttribute('src')
		await reader.context.setOffline(true)
		await expect(reader.page.locator('.mast .offline')).toBeVisible()
		assert.equal((await request(projectUsers + '/visitor', 'DELETE')).status(), 204)
		const projects = (url) =>
			url.origin === base &&
			(url.pathname === '/api/v2/projects' ||
				url.pathname.startsWith('/api/v2' + fixture.projectPath + '/views/'))
		const allowProjects = Promise.withResolvers()
		const holdProjects = async (route) => {
			if (route.request().method() === 'GET') await allowProjects.promise
			try {
				await route.continue()
			} catch (error) {
				// The denied task can unmount the board and cancel its held reads.
				if (!route.request().failure() && !error.message.includes('Route is already handled')) throw error
			}
		}
		await reader.page.route(projects, holdProjects)
		let readStatus
		try {
			const denied = reader.page.waitForResponse((response) => isGet(response, detailPath(start)))
			await reader.context.setOffline(false)
			readStatus = (await denied).status()
			assert.ok([403, 404].includes(readStatus))
		} finally {
			allowProjects.resolve()
		}
		const previewResponse = await reader.request(
			taskPath(start) + '/attachments/' + start.attachment + '/preview?size=xl',
		)
		assert.ok([403, 404].includes(previewResponse.status()))
		await expect(drawer).toHaveCount(0)
		await expect.poll(() => blobGone(reader.page, oldURL)).toBe(true)
		console.log(
			JSON.stringify({
				transition: 'reader revoked',
				blobRevoked: true,
				readStatus,
				previewStatus: previewResponse.status(),
			}),
		)
	} finally {
		await reader.context.close()
	}
}

try {
	const owner = await actor('mapper')
	try {
		const fixture = await seed(owner.request)
		if (checkPreviewRecovery) await previewRecovery(owner.page, fixture)
		else await handoff(owner, fixture)
		assert.deepEqual(invalid, [])
	} finally {
		await owner.context.close()
	}
} finally {
	await browser.close()
}
