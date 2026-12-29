import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { join } from 'node:path'
import { chromium, firefox, webkit, expect as baseExpect, request } from '@playwright/test'
import { install } from './android-website.mjs'

const { LAB_ORIGIN: home, WEBVIEW_EVIDENCE: folder, WEBVIEW_MODE: mode, ENGINE, BROWSER_PATH } = process.env
assert.match(home, /^https:\/\/127\.0\.0\.1:\d+$/)
assert.ok(folder)
const browser = await { chromium, firefox, webkit }[ENGINE].launch({ executablePath: BROWSER_PATH })
const expect = baseExpect.configure({ timeout: 9500 })
const api = '/api/v2'
const button = (parent, name) => parent.getByRole('button', { name, exact: true })
const anchor = (parent, name) => parent.getByRole('link', { name, exact: true })

async function seed(variant, noteOnly = false) {
	const client = await request.newContext({ baseURL: home, ignoreHTTPSErrors: true })
	const username = 'webview-' + randomBytes(5).toString('hex')
	const password = randomBytes(20).toString('hex')
	const credentials = { username, password }
	async function call(path, data, status, token, method = 'POST') {
		const result = await client.fetch(api + path, {
			method,
			data,
			maxRedirects: 0,
			...(token && { headers: { authorization: 'Bearer ' + token } }),
		})
		assert.equal(result.status(), status, method + ' ' + path)
		return result.json()
	}
	try {
		await call('/register', { ...credentials, email: `${username}@example.test` }, 201)
		const { token } = await call('/login', credentials, 200)
		await call('/user/settings/general', { language: 'en' }, 200, token, 'PATCH')
		const note = await call(
			'/notes',
			{ title: `Notebook ${variant}`, content: `Private article ${variant}.` },
			201,
			token,
		)
		if (noteOnly || variant === 'second account') return { credentials, note }
		const project = await call('/projects', { title: 'Compatibility project' }, 201, token)
		const task = await call(`/projects/${project.id}/tasks`, { title: 'Compatibility card' }, 201, token)
		const heldNote = await call(
			'/notes',
			{ title: 'Slow note fixture', content: 'Slow private article.' },
			201,
			token,
		)
		const chat = await call('/ai/conversations', { title: 'Compatibility conversation' }, 201, token)
		const heldChat = await call('/ai/conversations', { title: 'Slow conversation fixture' }, 201, token)
		return { credentials, project, task, note, heldNote, chat, heldChat }
	} finally {
		await client.dispose()
	}
}

function prepare({ missing }) {
	const native = AbortSignal.any
	window.signalCompatibility = { native, missing, requests: [], watched: '' }
	if (missing) Reflect.deleteProperty(AbortSignal, 'any')
	window.signalCompatibility.initial = typeof AbortSignal.any
	const send = window.fetch
	window.fetch = (input, init) => {
		const href = input instanceof Request ? input.url : input
		const url = new URL(href, location.href)
		const signal = init?.signal
		const probe = window.signalCompatibility
		if (url.origin === location.origin && url.pathname === probe.watched && signal) {
			const request = { aborted: false }
			probe.requests.push(request)
			signal.addEventListener(
				'abort',
				() => {
					request.aborted = true
					request.reason = signal.reason?.name
				},
				{ once: true },
			)
		}
		return send(input, init)
	}
}

async function signIn(page, credentials) {
	await page.locator('input[autocomplete=username]').fill(credentials.username)
	await page.locator('#password').fill(credentials.password)
	const login = page.waitForResponse(
		(response) =>
			new URL(response.url()).pathname === api + '/login' && response.request().method() === 'POST',
	)
	await button(page, 'Sign in').click()
	assert.equal((await login).status(), 200)
}

async function navigate(page, label) {
	await button(page, 'Open navigation').tap()
	await anchor(page.locator('#mobile-menu'), label).tap()
}

const noteCard = (page, note) => page.locator('.directory [data-note]').filter({ hasText: note.title })
const article = (page) => page.getByRole('textbox', { name: 'Article', exact: true })
const bridgeCommands = (page, action) =>
	page.evaluate(
		(action) => window.nativeJourney.calls.filter((call) => call.action === action).length,
		action,
	)

async function delayedRead(page, path, open, leave) {
	await page.evaluate((path) => {
		window.signalCompatibility.requests = []
		window.signalCompatibility.watched = path
	}, path)
	let release
	const barrier = new Promise((resolve) => (release = resolve))
	let status
	let canceledOnPage = false
	let finished
	const delivered = new Promise((resolve) => (finished = resolve))
	const target = (url) => url.pathname === path
	const hold = async (route) => {
		try {
			const response = await route.fetch({ maxRedirects: 0, timeout: 9500 })
			status = response.status()
			await barrier
			try {
				await route.fulfill({ response })
			} catch (error) {
				if (!canceledOnPage || !String(error.message).includes('Route is already handled')) throw error
			}
		} finally {
			finished()
		}
	}
	await page.route(target, hold, { times: 1 })
	try {
		await open()
		await expect.poll(() => page.evaluate(() => window.signalCompatibility.requests.length)).toBe(1)
		await expect.poll(() => status).toBe(200)
		const canceled = page.waitForEvent('requestfailed', {
			predicate: (request) => new URL(request.url()).pathname === path,
		})
		void canceled.catch(() => {})
		await leave()
		await canceled
		await expect
			.poll(() => page.evaluate(() => window.signalCompatibility.requests))
			.toEqual([{ aborted: true, reason: 'AbortError' }])
		canceledOnPage = true
	} finally {
		release()
		await page.unroute(target, hold)
	}
	await delivered
}

async function journey(missing) {
	const variant = missing ? 'missing' : 'native'
	const owner = await seed(variant)
	const second = await seed('second account')
	const context = await browser.newContext({
		ignoreHTTPSErrors: true,
		viewport: { width: 390, height: 844 },
		locale: 'en',
		hasTouch: true,
		isMobile: ENGINE !== 'firefox',
		serviceWorkers: 'block',
	})
	const issues = []
	const aiWrites = []
	await context.route('**/*', (route) => {
		const url = new URL(route.request().url())
		if (url.origin !== home && !['data:', 'blob:'].includes(url.protocol)) {
			issues.push('external request')
			return route.abort()
		}
		if (url.pathname.startsWith(api + '/ai/') && route.request().method() === 'POST') aiWrites.push('POST')
		return route.fallback()
	})
	context.on('weberror', (event) => issues.push(event.error().name))
	await context.addInitScript(prepare, { missing })
	await context.addInitScript(install, { origin: home, legacy: false, mode: 'device' })
	const page = await context.newPage()
	page.setDefaultTimeout(10500)
	const shot = (name) =>
		page.screenshot({ path: join(folder, `${variant}-${name}.png`), animations: 'disabled' })
	try {
		console.log('CHECK', ENGINE, variant)
		const view = owner.project.views.find((view) => view.view_kind === 'kanban')
		await page.goto(`${home}/projects/${owner.project.id}/${view.id}`)
		await signIn(page, owner.credentials)
		await expect(page.getByText(owner.task.title, { exact: true }).first()).toBeVisible()
		await expect.poll(() => bridgeCommands(page, 'session')).toBe(1)
		await expect.poll(() => bridgeCommands(page, 'clientInfo')).toBe(1)
		assert.deepEqual(
			await page.evaluate(() => ({
				initial: window.signalCompatibility.initial,
				native: AbortSignal.any === window.signalCompatibility.native,
				installed: typeof AbortSignal.any,
			})),
			{ initial: missing ? 'undefined' : 'function', native: !missing, installed: 'function' },
		)
		const documentId = await page.evaluate(() => performance.timeOrigin)
		await shot('01-project')
		await button(page, 'Account and display').tap()
		await expect(button(page.getByRole('dialog'), 'App settings')).toBeVisible()
		await page.keyboard.press('Escape')
		await navigate(page, 'Notes')
		await noteCard(page, owner.note).tap()
		await expect(article(page)).toHaveValue(owner.note.content)
		await shot('02-note')
		await page.goBack()
		await expect(page).toHaveURL(home + '/notes')
		await delayedRead(
			page,
			`${api}/notes/${owner.heldNote.id}`,
			() => noteCard(page, owner.heldNote).tap(),
			() => navigate(page, 'Arona'),
		)
		await expect(page).toHaveURL(home + '/ai')
		await expect(page.getByText(owner.heldNote.content, { exact: true })).toHaveCount(0)
		const arona = (chat) => page.locator('.ar-recent').filter({ hasText: chat.title })
		await arona(owner.chat).tap()
		await expect(page.locator('.ar-title')).toContainText(owner.chat.title)
		await shot('03-conversation')
		await page.goBack()
		await expect(page).toHaveURL(home + '/ai')

		const sibling = await context.newPage()
		await sibling.goto(home + '/notes')
		await expect(noteCard(sibling, owner.note)).toBeVisible()
		const previousClears = await bridgeCommands(page, 'clearSession')
		const info = await context.request.get(home + api + '/info')
		assert.equal(info.status(), 200)
		const windowed = (await info.json()).conversation_history_window === true
		console.log('Holding the real conversation read for cancellation:', windowed ? 'window' : 'full')
		await delayedRead(
			page,
			`${api}/ai/conversations/${owner.heldChat.id}${windowed ? '/history-window' : ''}`,
			() => arona(owner.heldChat).tap(),
			async () => {
				await button(sibling, 'Account and display').tap()
				await button(sibling.getByRole('dialog'), 'Sign out').tap()
			},
		)
		await expect(page.locator('input[autocomplete=username]')).toBeVisible()
		await expect.poll(() => bridgeCommands(page, 'clearSession')).toBe(previousClears + 1)
		await expect(page.getByText(owner.heldChat.title, { exact: true })).toHaveCount(0)
		await shot('04-signed-out')
		await sibling.close()
		await signIn(page, second.credentials)
		await expect.poll(() => bridgeCommands(page, 'session')).toBe(2)
		await navigate(page, 'Notes')
		await expect(noteCard(page, second.note)).toBeVisible()
		await expect(noteCard(page, owner.note)).toHaveCount(0)
		await shot('05-new-account')
		assert.equal(await page.evaluate(() => performance.timeOrigin), documentId)
		assert.deepEqual(issues, [])
		assert.deepEqual(aiWrites, [])
		console.log(
			'PASS',
			ENGINE,
			variant,
			'real login, project, note, conversation, sign-out and second identity in one document',
		)
		console.log(
			'PASS',
			ENGINE,
			variant,
			'in-flight note canceled on navigation and conversation canceled on sibling logout',
		)
		console.log(
			'PASS',
			ENGINE,
			variant,
			'simulated .78 handshake, one native clear and no assistant submit or external request',
		)
	} finally {
		await context.close()
	}
}

async function noteRetry() {
	const owner = await seed('owner', true)
	const second = await seed('second account')
	const context = await browser.newContext({
		ignoreHTTPSErrors: true,
		viewport: { width: 390, height: 844 },
		locale: 'en',
		hasTouch: true,
		isMobile: ENGINE !== 'firefox',
		serviceWorkers: 'block',
	})
	const issues = []
	const businessWrites = []
	const accessChanges = []
	const statuses = []
	const path = `${api}/notes/${owner.note.id}`
	const targetRead = (request) => {
		const url = new URL(request.url())
		return url.origin === home && url.pathname === path && request.method() === 'GET'
	}
	await context.route('**/*', (route) => {
		const { origin, protocol } = new URL(route.request().url())
		if (origin === home || ['data:', 'blob:'].includes(protocol)) return route.fallback()
		issues.push('external request')
		return route.abort()
	})
	context.on('request', (request) => {
		const { origin, pathname } = new URL(request.url())
		const method = request.method()
		if (origin !== home || !pathname.startsWith(api + '/') || ['GET', 'HEAD', 'OPTIONS'].includes(method))
			return
		if (pathname === api + '/login' && method === 'POST') accessChanges.push('login')
		else if (pathname === api + '/user/account-sessions/remember' && method === 'POST')
			accessChanges.push('remember')
		else if (pathname !== api + '/user/token/refresh' || method !== 'POST') businessWrites.push(method)
	})
	context.on('weberror', (event) => issues.push(event.error().name))
	await context.addInitScript(prepare, { missing: true })
	await context.addInitScript(install, { origin: home, legacy: false, mode: 'device' })
	const page = await context.newPage()
	const shot = (name, view = page) =>
		view.screenshot({ path: join(folder, `note-retry-${name}.png`), animations: 'disabled' })
	page.on('response', (response) => {
		if (targetRead(response.request())) statuses.push(response.status())
	})
	try {
		await page.goto(home + '/notes')
		await signIn(page, owner.credentials)
		await expect(noteCard(page, owner.note)).toBeVisible()
		await expect.poll(() => bridgeCommands(page, 'session')).toBe(1)
		await expect.poll(() => bridgeCommands(page, 'clientInfo')).toBe(1)
		assert.deepEqual(
			await page.evaluate(() => [window.signalCompatibility.initial, typeof AbortSignal.any]),
			['undefined', 'function'],
		)
		const documentId = await page.evaluate(() => performance.timeOrigin)
		const sibling = await context.newPage()
		await sibling.goto(home + '/notes')
		await expect(noteCard(sibling, owner.note)).toBeVisible()
		await button(sibling.locator('.library header'), 'New note').tap()
		const draft = sibling
			.getByRole('dialog', { name: 'New note', exact: true })
			.getByRole('textbox', { name: 'Title', exact: true })
		const draftText = 'Unsubmitted calibration title'
		await draft.fill(draftText)
		await expect(draft).toHaveValue(draftText)

		let failures = 0
		await page.route(
			(url) => url.pathname === path,
			(route) => {
				if (!targetRead(route.request()) || failures) return route.fallback()
				failures++
				return route.continue({ headers: { ...route.request().headers(), 'x-astering-lab-fault': 'once' } })
			},
		)
		const rejected = page.waitForResponse((response) => targetRead(response.request()))
		await noteCard(page, owner.note).tap()
		const first = await rejected
		assert.equal(first.status(), 503)
		assert.match(first.headers()['content-type'], /^text\/html\b/)
		await expect(page.getByRole('alert')).toHaveText('Could not load note.')
		await expect(article(page)).toHaveCount(0)
		await expect(draft).toHaveValue(draftText)
		await shot('01-503')
		assert.deepEqual(statuses, [503])

		const recovered = page.waitForResponse((response) => targetRead(response.request()))
		await button(page, 'Retry').tap()
		assert.equal((await recovered).status(), 200)
		await expect(article(page)).toHaveValue(owner.note.content)
		await expect(draft).toHaveValue(draftText)
		await shot('02-article')
		await shot('03-kept-draft', sibling)
		assert.equal(await page.evaluate(() => performance.timeOrigin), documentId)
		assert.deepEqual(statuses, [503, 200])
		assert.deepEqual(businessWrites, [])
		console.log('PASS real HTTPS 503, explicit Retry to 200, separate unsent draft and no business writes')

		await button(page, 'Account and display').tap()
		await button(page.getByRole('dialog'), 'Remember and switch').tap()
		await expect(page.locator('input[autocomplete=username]')).toBeVisible()
		await signIn(page, second.credentials)
		await expect.poll(() => bridgeCommands(page, 'session')).toBe(2)
		await navigate(page, 'Notes')
		await expect(noteCard(page, second.note)).toBeVisible()
		await expect(noteCard(page, owner.note)).toHaveCount(0)
		await expect(draft).toHaveCount(0)
		await expect(sibling.getByText(draftText, { exact: true })).toHaveCount(0)
		assert.equal(await page.evaluate(() => performance.timeOrigin), documentId)
		const denied = page.waitForResponse((response) => targetRead(response.request()))
		await page.goto(home + '/notes/' + owner.note.id)
		assert.equal((await denied).status(), 404)
		await expect(page.getByRole('alert')).toHaveText('This note does not exist or is unavailable.')
		await expect(article(page)).toHaveCount(0)
		await expect(button(page, 'Retry')).toHaveCount(0)
		await shot('04-second-account-denied')
		assert.equal(failures, 1)
		assert.deepEqual(statuses, [503, 200, 404])
		assert.deepEqual(accessChanges, ['login', 'remember', 'login'])
		assert.deepEqual(businessWrites, [])
		assert.deepEqual(issues, [])
		console.log('PASS second account cannot see old note or draft, private deep link returns 404')
	} catch (error) {
		await shot('failure').catch(() => {})
		throw error
	} finally {
		await context.close()
	}
}

try {
	if (mode === 'note-retry') await noteRetry()
	else {
		if (mode !== 'missing') await journey(false)
		if (mode !== 'native') await journey(true)
	}
} finally {
	await browser.close()
}
