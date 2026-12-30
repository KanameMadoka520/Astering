import assert from 'node:assert/strict'
import { access, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { chromium, expect as playwrightExpect } from '@playwright/test'

const { base, users, evidence, spki, peer, prompt, model } = JSON.parse(await readFile('/dev/stdin', 'utf8'))
assert.equal(base, 'https://127.0.0.1:14443')
assert.match(spki, /^[A-Za-z0-9+/]{43}=$/)
const api = '/api/v2'
const projectTitle = 'HTTPS installation project'
const taskTitle = 'Verify the proxied task'
const timerTitle = 'A timer started in the other tab'
const expect = playwrightExpect.configure({ timeout: 14_000 })
const browser = await chromium.launch({ args: ['--ignore-certificate-errors-spki-list=' + spki] })
const problems = []
const button = (container, name) => container.getByRole('button', { name, exact: true })

function posted(page, path) {
	return page.waitForResponse(
		(response) => response.request().method() === 'POST' && response.url() === base + api + path,
	)
}

async function actor(user, path) {
	const context = await browser.newContext({
		baseURL: base,
		locale: 'en-US',
		timezoneId: 'UTC',
		viewport: { width: 1366, height: 900 },
		serviceWorkers: 'block',
		reducedMotion: 'reduce',
	})
	await context.route('**/*', (route) => {
		const url = new URL(route.request().url())
		if (url.origin === base || ['data:', 'blob:'].includes(url.protocol)) return route.fallback()
		problems.push('external request')
		return route.abort()
	})
	const page = await context.newPage()
	page.on('pageerror', (error) => problems.push(error.name))
	const socket = { status: 0, authenticated: false, events: [], topics: new Set() }
	const cdp = await context.newCDPSession(page)
	await cdp.send('Network.enable')
	const sockets = new Set()
	const eventStreams = new Map()
	const expectedWS = 'wss://127.0.0.1:14443' + api + '/ws'
	cdp.on('Network.webSocketCreated', ({ requestId, url }) => {
		if (url === expectedWS) sockets.add(requestId)
		else problems.push('unexpected socket')
	})
	cdp.on('Network.webSocketHandshakeResponseReceived', ({ requestId, response }) => {
		if (sockets.has(requestId)) socket.status = response.status
	})
	cdp.on('Network.responseReceived', ({ requestId, response }) => {
		if (new URL(response.url).origin === base && response.mimeType === 'text/event-stream')
			eventStreams.set(requestId, {
				path: new URL(response.url).pathname,
				status: response.status,
				received: 0,
			})
	})
	cdp.on('Network.dataReceived', ({ requestId, dataLength }) => {
		const stream = eventStreams.get(requestId)
		if (stream) stream.received += dataLength
	})
	page.on('websocket', (wire) => {
		if (wire.url() !== expectedWS) return
		wire.on('framesent', ({ payload }) => {
			const event = JSON.parse(payload.toString())
			if (event.action === 'subscribe' && event.event === 'timer.created') socket.topics.add(event.event)
		})
		wire.on('framereceived', ({ payload }) => {
			const event = JSON.parse(payload.toString())
			if (event.action === 'auth.success') {
				socket.authenticated = true
				for (const name of event.subscribed ?? []) socket.topics.add(name)
			}
			if (event.event === 'timer.created') socket.events.push(event.data?.id)
		})
	})
	const doc = await page.goto(base + path)
	assert.equal(doc.status(), 200)
	assert.ok(await page.evaluate(() => window.isSecureContext && location.protocol === 'https:'))
	const username = page.locator('input[autocomplete=username]')
	await username.fill(user.username)
	await page.locator('#password').fill(user.password)
	const pending = posted(page, '/login')
	await button(page, 'Sign in').click()
	const accepted = await pending
	assert.equal(accepted.status(), 200)
	const { token } = await accepted.json()
	assert.ok(token)
	await expect(username).toBeHidden()
	const request = (path, data, method = data === undefined ? 'GET' : 'POST', extra = {}) =>
		context.request.fetch(api + path, {
			method,
			data,
			headers: { Authorization: 'Bearer ' + token, ...extra },
			maxRedirects: 0,
		})
	const json = async (path, code, data) => {
		const reply = await request(path, data)
		assert.equal(reply.status(), code)
		return reply.json()
	}
	assert.equal((await json('/user', 200)).id, user.uid)
	return { context, page, socket, eventStreams, request, json }
}

// No request interception here. Interception turns off the HTTP cache and
// would conceal a stale module on a second visit to the installed application.
async function mobileReader(user) {
	const context = await browser.newContext({
		baseURL: base, locale: 'en-US', isMobile: true, hasTouch: true,
		viewport: { width: 320, height: 844 }, serviceWorkers: 'allow',
	})
	const page = await context.newPage()
	const modulePath = /^\/assets\/Conversations-[\w-]+\.(?:js|css)$/
	const failures = []
	const modules = []
	context.on('request', (request) => {
		const url = new URL(request.url())
		if (!['data:', 'blob:'].includes(url.protocol) && url.origin !== base) failures.push('external')
	})
	page.on('pageerror', (error) => failures.push(error.name))
	page.on('response', (response) => {
		const path = new URL(response.url()).pathname
		if (modulePath.test(path)) modules.push({ path, code: response.status(), worker: response.fromServiceWorker() })
	})
	const field = page.locator('#main-content .ar-composer textarea')
	try {
		const response = await page.goto('/ai')
		assert.equal(response.status(), 200)
		await page.locator('input[autocomplete=username]').fill(user.username)
		await page.locator('#password').fill(user.password)
		const accepted = posted(page, '/login')
		await page.locator('button[type=submit]').click()
		assert.equal((await accepted).status(), 200)
		await expect(field).toBeVisible()
		await page.waitForFunction(() => !!navigator.serviceWorker.controller, null, { timeout: 14_000 })
		const cold = [...new Set(modules.map(({ path }) => path))].sort()
		assert.ok(cold.some((path) => path.endsWith('.js')) && cold.some((path) => path.endsWith('.css')))
		assert.ok(modules.every(({ code }) => code === 200))
		// If registration completed after the first page loaded, prime with
		// one real navigation before measuring the next document.
		for (const width of [390, 320]) {
			modules.length = 0
			await page.setViewportSize({ width, height: 844 })
			const fresh = await page.goto('/ai')
			assert.ok(fresh.status() === 200 && !fresh.fromServiceWorker())
			await expect(field).toBeVisible()
			await expect(page.locator('[data-module-issue]')).toHaveCount(0)
			assert.deepEqual([...new Set(modules.map(({ path }) => path))].sort(), cold)
			assert.ok(modules.every(({ code, worker }) => code === 200 && worker))
			await page.waitForFunction(async (paths) => {
				const hits = await Promise.all(paths.map((path) => caches.match(path)))
				return hits.every((hit) => hit?.ok)
			}, cold, { timeout: 10_000 })
		}
		const cached = await page.evaluate(async () => {
			const stores = await Promise.all((await caches.keys()).map((key) => caches.open(key)))
			return (await Promise.all(stores.map((store) => store.keys()))).flat()
				.map(({ url }) => new URL(url).pathname)
		})
		assert.ok(cached.length > 0 && cached.every((path) => path.startsWith('/assets/')))
		assert.deepEqual(failures, [])
		await page.screenshot({ path: join(evidence, 'mobile-reader-warm.png') })
		await writeFile(join(evidence, 'mobile-reader.json'), JSON.stringify({
			widths: [320, 390, 320], protectedCacheEntries: 0, cachedAssets: cached.length, modules: cold,
		}, null, 2) + '\n')
		console.log('PASS mobile /ai cold and warm visits, real worker and static-only caches')
	} finally {
		await context.close()
	}
}

try {
	const owner = await actor(users[0], '/projects')
	const info = await owner.json('/info', 200)
	const protectedCreation = info.creation_receipt_paths === true && info.task_creation_receipts === true
	const { page } = owner
	await button(page, 'New project').click()
	const projectDialog = page.getByRole('dialog', { name: 'Create project', exact: true })
	await projectDialog.getByRole('textbox', { name: 'Name', exact: true }).fill(projectTitle)
	const projectReceipt = posted(page, '/projects')
	await button(projectDialog, 'Create and open').click()
	const createdProject = await projectReceipt
	assert.equal(createdProject.status(), 201)
	const projectId = (await createdProject.json()).id
	const project = await owner.json('/projects/' + projectId, 200)
	const board = project.views.find(({ view_kind }) => view_kind === 'kanban')
	const boardLink = `/projects/${projectId}/${board.id}`
	await expect(page).toHaveURL(new RegExp(`/projects/${projectId}/\\d+$`))
	if (new URL(page.url()).pathname !== boardLink)
		await page.locator(`a[href="${boardLink}"]:visible`).first().click()
	const lane = page.locator(`[data-lane="${board.default_bucket_id}"]`)
	await button(lane, 'New task').click()
	const title = lane.getByRole('textbox', { name: 'Task title' })
	await title.fill(taskTitle)
	const taskReceipt = posted(page, `/projects/${projectId}/tasks${protectedCreation ? '/with-receipt' : ''}`)
	await title.press('Enter')
	const createdTask = await taskReceipt
	assert.equal(createdTask.status(), 201)
	assert.equal(Boolean(createdTask.request().headers()['idempotency-key']), protectedCreation)
	const taskId = (await createdTask.json()).id
	await expect(lane.getByText(taskTitle, { exact: true })).toBeVisible()
	const taskPath = '/tasks/' + taskId
	assert.equal((await owner.json(taskPath, 200)).title, taskTitle)

	const cold = await page.goto(base + taskPath)
	assert.equal(cold.status(), 200)
	assert.match(cold.headers()['content-type'], /^text\/html/)
	await expect(page.getByText(taskTitle, { exact: true }).first()).toBeVisible()
	await page.screenshot({ path: join(evidence, 'authorized-deep-link.png') })
	const outsider = await actor(users[1], '/projects')
	const denied = await outsider.request(taskPath)
	assert.ok([403, 404].includes(denied.status()))
	assert.ok(!(await denied.text()).includes(taskTitle))
	assert.ok(!/\bpublic\b/.test(denied.headers()['cache-control'] ?? ''))
	const anonymous = await outsider.context.request.get(api + taskPath, { maxRedirects: 0 })
	assert.equal(anonymous.status(), 401)
	assert.ok(!(await anonymous.text()).includes(taskTitle))
	// An incoming client cannot inject its own address into the session through Nginx.
	const forged = await outsider.context.request.post(api + '/login', {
		data: { username: users[1].username, password: users[1].password },
		headers: { 'X-Forwarded-For': '192.0.2.19', Forwarded: 'for=192.0.2.19' },
	})
	assert.equal(forged.status(), 200)
	await outsider.context.close()
	console.log('Real TLS login, protected reads, project and task writes, and cold history link passed')

	const watching = await actor(users[0], '/time-tracking')
	await expect(button(watching.page, 'Log time')).toBeVisible()
	await expect.poll(() => watching.socket.status === 101 && watching.socket.authenticated).toBe(true)
	await expect.poll(() => watching.socket.topics.has('timer.created')).toBe(true)
	const watchedDocument = await watching.page.evaluate(() => performance.timeOrigin)
	await expect(watching.page.locator('.summary .live')).toHaveCount(0)
	await page.goto(base + '/time-tracking')
	await button(page, 'Log time').click()
	const entry = page.getByRole('dialog', { name: 'Log time', exact: true })
	await entry.getByLabel('Book to project').selectOption(String(projectId))
	await entry.getByLabel('Run timer and stop it later').check()
	await entry.getByRole('textbox', { name: 'Comment', exact: true }).fill(timerTitle)
	const running = posted(page, '/time-entries')
	await button(entry, 'Start timer').click()
	const timer = await running
	assert.equal(timer.status(), 201)
	const timerId = (await timer.json()).id
	await expect.poll(() => watching.socket.events.includes(timerId)).toBe(true)
	await expect(watching.page.getByText(timerTitle, { exact: true }).first()).toBeVisible()
	await expect(watching.page.locator('.summary .live')).toBeVisible()
	assert.equal(await watching.page.evaluate(() => performance.timeOrigin), watchedDocument)
	await watching.page.screenshot({ path: join(evidence, 'wss-receiver.png') })
	await watching.context.close()
	console.log('Real 101 WSS upgrade and a UI-created timer reached the second browser without reloading')

	await owner.json('/ai/settings', 200, { assistant: model.id, connections: [model] })
	const chats = '/ai/conversations'
	const chat = await owner.json(chats, 201, { title: 'Proxied streaming exercise' })
	const chatPath = `${chats}/${chat.id}`
	await page.goto(base + '/ai?chat=' + chat.id)
	const input = page.locator('.ar-composer textarea')
	await input.fill(prompt)
	await button(page, 'Send').click()
	await expect(page.getByText('First packet is visible', { exact: true })).toBeVisible()
	await expect(page.getByText('before the second packet.', { exact: false })).toHaveCount(0)
	await access(join(peer, 'first_packet'))
	await assert.rejects(access(join(peer, 'finished')), { code: 'ENOENT' })
	const initial = [...owner.eventStreams.values()].find((item) => item.path === api + chatPath + '/events')
	assert.equal(initial?.status, 200)
	assert.ok(initial.received > 0)
	const receivedBeforeRelease = initial.received
	assert.equal((await owner.json(chatPath, 200)).turns[0].status, 'running')
	await page.screenshot({ path: join(evidence, 'stream-before-release.png') })
	await writeFile(join(peer, 'release_packet'), '')
	await expect(
		page.getByText('First packet is visible before the second packet.', { exact: true }),
	).toBeVisible()
	await expect.poll(async () => (await owner.json(chatPath, 200)).turns[0].status).toBe('completed')
	await page.screenshot({ path: join(evidence, 'stream-complete.png') })
	await mobileReader(users[1])
	assert.deepEqual(problems, [])
	await writeFile(
		join(evidence, 'browser.json'),
		JSON.stringify(
			{
				login: 200,
				writes: [201, 201, 201],
				taskId,
				anonymous: anonymous.status(),
				restricted: denied.status(),
				wssUpgrade: watching.socket.status,
				wssEvent: 'timer.created',
				wssPreservedDocument: true,
				streamStatus: initial.status,
				streamBytesBeforeRelease: receivedBeforeRelease,
				firstFragmentVisibleBeforeCompletion: true,
				streamFinalStatus: 'completed',
			},
			null,
			2,
		) + '\n',
	)
	console.log(
		'Arona received the first Rust SSE fragment before the model released the second; final result persisted',
	)
} finally {
	await browser.close()
}
