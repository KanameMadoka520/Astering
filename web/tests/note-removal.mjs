import assert from 'node:assert/strict'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { chromium, expect as playwrightExpect } from '@playwright/test'

const suite = JSON.parse(await readFile('/dev/stdin', 'utf8'))
const { base, evidence, width, owner, other, private: contents, cases, titles, targets, segments } = suite
assert.match(base, /^http:\/\/127\.0\.0\.1:[1-9]\d+$/)
const expect = playwrightExpect.configure({ timeout: 9000 })
const button = (parent, name) => parent.getByRole('button', { name, exact: true })
const browser = await chromium.launch({ executablePath: process.env.BROWSER_PATH })
const context = await browser.newContext({
	baseURL: base,
	locale: 'en',
	viewport: { width, height: width < 600 ? 844 : 850 },
	isMobile: width < 600,
	hasTouch: width < 600,
	serviceWorkers: 'block',
	reducedMotion: 'reduce',
})
await context.route('**/*', (route) =>
	new URL(route.request().url()).origin === base ? route.continue() : route.abort(),
)
const login = await context.request.post('/api/v2/login', { data: owner, maxRedirects: 0 })
assert.equal(login.status(), 200)
const headers = { Authorization: 'Bearer ' + (await login.json()).token }
const page = await context.newPage()
page.setDefaultTimeout(9000)
const errors = []
const results = []
page.on('pageerror', (error) => errors.push(error.name))

async function call(path, status, { authorization = headers, method = 'GET', data } = {}) {
	const response = await context.request.fetch('/api/v2' + path, {
		headers: authorization,
		method,
		data,
		maxRedirects: 0,
	})
	assert.equal(response.status(), status, 'isolated authenticated ' + method)
	return response.ok() ? response.json() : undefined
}

async function open(mode) {
	const { article, transcript } = contents[mode]
	const id = targets[mode]
	const path = '/notes/' + id
	assert.equal((await page.goto(path)).status(), 200)
	await expect(page.getByRole('textbox', { name: 'Note title', exact: true })).toHaveValue(titles[mode])
	await expect(page.getByRole('textbox', { name: 'Article', exact: true })).toHaveValue(article)
	await page.locator('[data-voice-section="transcript"]').click()
	await expect(page.locator('[data-segment]')).toContainText(transcript)
	return { id, path, endpoint: (url) => url.pathname === '/api/v2' + path }
}

async function confirm() {
	await button(page, 'More actions').click()
	await button(page.getByRole('dialog', { name: 'Note information' }), 'Delete note').click()
	await button(page.getByRole('dialog', { name: 'Permanently delete note?' }), 'Delete permanently').click()
}

const pending = () => page.getByText('Deletion not confirmed. Check the note on the server.', { exact: true })
const present = () => page.getByText('Deletion not confirmed. The note is still available.', { exact: true })
const unavailable = () => page.getByText('This note does not exist or is unavailable.', { exact: true })
const noteTitle = () => page.getByRole('textbox', { name: 'Note title', exact: true })
const editor = () => page.getByRole('textbox', { name: 'Article', exact: true })
const row = (mode) => page.locator('[data-note="' + targets[mode] + '"]')
const snap = (name) => page.screenshot({ path: join(evidence, name + '.png'), animations: 'disabled' })
const abort = (route) => route.abort('failed')
const newer = 'A separate device added a later observation.'
const draft = 'A new unsaved observation remains in this editor.'

async function privateReferences(mode) {
	const { article, transcript } = contents[mode]
	await expect(noteTitle()).toHaveCount(0)
	await expect(editor()).toHaveCount(0)
	await expect(page.locator('[data-segment]')).toHaveCount(0)
	await expect(row(mode)).toHaveCount(0)
	await expect(page.getByRole('textbox', { name: 'Draft article' })).toHaveCount(0)
	await expect(button(page, 'Export Markdown')).toHaveCount(0)
	await expect(page.getByText('Note deleted.', { exact: true })).toHaveCount(0)
	await expect(page.getByText(transcript, { exact: true })).toHaveCount(0)
	await expect(page.getByText(article, { exact: true })).toHaveCount(0)
}

async function otherAuthorization() {
	const privateContext = await browser.newContext({ baseURL: base, serviceWorkers: 'block' })
	try {
		const login = await privateContext.request.post('/api/v2/login', { data: other, maxRedirects: 0 })
		assert.equal(login.status(), 200)
		return { Authorization: 'Bearer ' + (await login.json()).token }
	} finally {
		await privateContext.close()
	}
}

async function baseline() {
	const { transcript } = contents.committed
	const { path, endpoint } = await open('committed')
	const requests = []
	await page.route(endpoint, async (route) => {
		const method = route.request().method()
		requests.push(method)
		if (method !== 'DELETE') return route.continue()
		assert.equal((await route.fetch({ maxRedirects: 0 })).status(), 204)
		await call(path, 404)
		await call(path + '/segments', 404)
		await route.abort('failed')
	})
	await confirm()
	await expect(page.getByText('Deletion not confirmed. Reload to check.', { exact: true })).toBeVisible()
	await expect(page.locator('[data-segment]')).toContainText(transcript)
	await expect(page.getByRole('textbox', { name: 'Note title', exact: true })).toHaveValue(titles.committed)
	await expect(page.locator('a[href^="' + path + '"]').first()).toContainText(titles.committed)
	await page.screenshot({ path: join(evidence, 'baseline-stale-transcript.png'), animations: 'disabled' })
	assert.deepEqual(requests, ['DELETE'], 'baseline leaves the deleted note visible without reading it back')
	results.push({ case: 'baseline', requests, serverDelete: 204, note: 404, segments: 404, staleReferencesVisible: true })
}

async function regression(mode, authorization) {
	const { article, transcript } = contents[mode]
	const { path, endpoint } = await open(mode)
	const requests = []
	const serverDeletes = []
	const browserReads = []
	const browserDeleteReplies = []
	const before = await call(path, 200)
	await call(path, 404, { authorization })
	await call(path + '/segments', 404, { authorization })
	let readFailure = mode === 'read-failure'
	let releaseRead,
		originalReadHeld = false,
		originalReadReleased = false
	const readGate = new Promise((resolve) => (releaseRead = resolve))
	const report = (response) => {
		if (!endpoint(new URL(response.url()))) return
		if (response.request().method() === 'GET') browserReads.push(response.status())
		if (response.request().method() === 'DELETE') browserDeleteReplies.push(response.status())
	}
	page.on('response', report)
	let deletes = 0
	await page.route(endpoint, async (route) => {
		const method = route.request().method()
		requests.push(method)
		if (method === 'GET' && deletes) {
			if (readFailure) return route.fulfill({ status: 503, json: { message: 'Test read outage' } })
			if (mode === 'denied') return route.fulfill({ status: 403, json: { message: 'Test denied read' } })
			if (mode === 'account' && !originalReadHeld) {
				const held = await route.fetch({ maxRedirects: 0 })
				assert.equal(held.status(), 200, 'the in-flight reply belongs to the original account')
				assert.equal((await held.json()).content, article)
				originalReadHeld = true
				await readGate
				await route.fulfill({ response: held }).catch(() => {})
				originalReadReleased = true
				return
			}
		}
		if (method !== 'DELETE') return route.continue()
		deletes++
		if (mode === 'account' || mode === 'denied' || (mode === 'blocked' && deletes === 1)) return abort(route)
		if (mode === 'conflict')
			await call(path, 200, {
				method: 'PUT',
				data: { title: before.title, content: newer, pinned: before.pinned, expected_revision: before.revision },
			})
		const reply = await route.fetch({ maxRedirects: 0 })
		assert.equal(reply.status(), mode === 'conflict' ? 409 : 204)
		serverDeletes.push(reply.status())
		if (mode === 'conflict' || mode === 'blocked') return route.fulfill({ response: reply })
		await call(path, 404)
		await call(path + '/segments', 404)
		return abort(route)
	})
	try {
		if (mode === 'draft') {
			await button(page, 'Edit').click()
			await editor().fill(draft)
			await button(page, 'More actions').click()
			const info = page.getByRole('dialog', { name: 'Note information' })
			await expect(button(info, 'Delete note')).toBeDisabled()
			await button(info, 'Close').click()
			await expect(editor()).toHaveValue(draft)
			await editor().fill(article)
			assert.equal((await call(path, 200)).revision, before.revision)
		} else {
			await confirm()
			if (mode === 'committed') {
				await expect(unavailable()).toBeVisible()
				await privateReferences(mode)
				await snap(mode)
				assert.deepEqual(requests, ['DELETE', 'GET'])
				assert.deepEqual(browserReads, [404])
				assert.deepEqual(browserDeleteReplies, [])
				await button(page, 'Back to notes').click()
				await expect(page.locator('[data-note]').filter({ hasText: suite.sibling })).toBeVisible()
				await expect(row(mode)).toHaveCount(0)
			} else if (mode === 'blocked') {
				await expect(present()).toBeVisible()
				await expect(noteTitle()).toHaveValue(titles[mode])
				await expect(page.locator('[data-segment]')).toContainText(transcript)
				assert.equal((await call(path, 200)).revision, before.revision)
				assert.deepEqual(requests, ['DELETE', 'GET'])
				await snap(mode)
				await confirm()
				await expect(page).toHaveURL(base + '/notes')
				await call(path, 404)
				assert.deepEqual(serverDeletes, [204])
				assert.deepEqual(browserDeleteReplies, [204])
			} else if (mode === 'read-failure') {
				await expect(pending()).toBeVisible()
				await button(page, 'Edit').click()
				await editor().fill(draft)
				await button(page, 'More actions').click()
				const info = page.getByRole('dialog', { name: 'Note information' })
				await expect(button(info, 'Delete note')).toBeDisabled()
				await button(info, 'Close').click()
				await button(page, 'Check deletion').click()
				await expect(button(page, 'Check deletion')).toBeEnabled()
				await expect(pending()).toBeVisible()
				await expect(editor()).toHaveValue(draft)
				assert.deepEqual(browserReads, [503, 503])
				await snap('read-failure-draft')
				readFailure = false
				await button(page, 'Check deletion').click()
				await expect(unavailable()).toBeVisible()
				await privateReferences(mode)
				assert.deepEqual(requests, ['DELETE', 'GET', 'GET', 'GET'])
				assert.deepEqual(browserReads, [503, 503, 404])
			} else if (mode === 'denied') {
				await expect(unavailable()).toBeVisible()
				await privateReferences(mode)
				assert.deepEqual(requests, ['DELETE', 'GET'])
				assert.deepEqual(browserReads, [403])
				assert.equal((await call(path, 200)).revision, before.revision)
				await snap(mode)
			} else if (mode === 'conflict') {
				await expect(pending()).toHaveCount(0)
				await expect(present()).toHaveCount(0)
				await expect.poll(() => browserReads).toEqual([200])
				await button(page, 'Edit').click()
				await expect(editor()).toHaveValue(newer)
				assert.deepEqual(requests, ['DELETE', 'GET'])
				assert.deepEqual(browserDeleteReplies, [409])
				assert.equal((await call(path, 200)).revision, before.revision + 1)
			} else if (mode === 'account') {
				await expect.poll(() => originalReadHeld).toBe(true)
				const documentBefore = await page.evaluate(() => performance.timeOrigin)
				const second = await context.newPage()
				await second.goto('/notes')
				await expect(second.locator('[data-note]').filter({ hasText: suite.sibling })).toBeVisible()
				await button(second, 'Account and display').click()
				await button(second.getByRole('dialog'), 'Sign out').click()
				await expect(button(page, 'Sign in')).toBeVisible()
				const signIn = button(second, 'Sign in')
				await expect(signIn).toBeVisible()
				try {
					await second.locator('input[autocomplete=username]:visible').fill(other.username)
					await second.locator('#password').fill(other.password)
				} catch {
					throw new Error('Second account sign-in fields were unavailable')
				}
				await signIn.click()
				await expect(button(second, 'Account and display')).toBeVisible()
				await second.goto('/notes')
				await expect(second.locator('[data-note]').filter({ hasText: suite.newAccountNote })).toBeVisible()
				releaseRead()
				await expect.poll(() => originalReadReleased).toBe(true)
				assert.equal(await page.evaluate(() => performance.timeOrigin), documentBefore)
				await privateReferences(mode)
				await page.unroute(endpoint)
				const [isolated] = await Promise.all([
					page.waitForResponse((response) => endpoint(new URL(response.url()))),
					page.goto(path + '?section=transcript&segment=' + segments[mode]),
				])
				assert.equal(isolated.status(), 404)
				await expect(unavailable()).toBeVisible()
				await privateReferences(mode)
				await button(page, 'Back to notes').click()
				await expect(page.locator('[data-note]').filter({ hasText: suite.newAccountNote })).toBeVisible()
				await expect(page.locator('[data-note]').filter({ hasText: suite.sibling })).toHaveCount(0)
				assert.equal(deletes, 1)
				assert.deepEqual(serverDeletes, [])
				await snap(mode)
				await second.close()
			} else throw new Error('Unknown regression scenario')
		}
		assert.equal(deletes, mode === 'draft' ? 0 : mode === 'blocked' ? 2 : 1)
		assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1))
		results.push({ case: mode, requests, serverDeletes, browserReads, browserDeleteReplies })
	} finally {
		releaseRead()
		await page.unroute(endpoint)
		page.off('response', report)
	}
}

try {
	const authorization = cases[0] === 'baseline' ? undefined : await otherAuthorization()
	for (const mode of cases) {
		if (mode === 'baseline') await baseline()
		else await regression(mode, authorization)
	}
	assert.deepEqual(errors, [])
} catch (error) {
	await page.screenshot({ path: join(evidence, 'failed.png'), animations: 'disabled' }).catch(() => {})
	let diagnostic = String(error.stack)
	for (const credential of [owner.username, owner.password, other.username, other.password])
		diagnostic = diagnostic.replaceAll(credential, '[synthetic account]')
	console.error(diagnostic)
	process.exitCode = 1
} finally {
	await writeFile(join(evidence, 'results.json'), JSON.stringify({ results, errors }, null, 2) + '\n')
	await browser.close()
}
