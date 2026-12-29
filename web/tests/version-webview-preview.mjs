import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { chromium, expect } from '@playwright/test'

const cfg = JSON.parse(await readFile('/dev/stdin', 'utf8'))
const {
	base,
	user,
	chat,
	project,
	version,
	task,
	profile,
	expected,
	width,
	fail_read: failRead,
	pages,
	task_page: taskPage,
	second_rows: secondRows,
} = cfg
assert.match(base, /^http:\/\/127\.0\.0\.1:\d+$/)
const embedded = profile === 'webview'
const android =
	'Mozilla/5.0 (Linux; Android 14; Pixel 7' +
	(embedded ? '; wv) ' : ') ') +
	'AppleWebKit/537.36 (KHTML, like Gecko) ' +
	(embedded ? 'Version/4.0 ' : '') +
	'Chrome/132.0.0.0 Mobile Safari/537.36'
const browser = await chromium.launch({ executablePath: process.env.BROWSER_PATH })
const context = await browser.newContext({
	userAgent: android,
	serviceWorkers: 'block',
	locale: 'en',
	viewport: { width, height: 900 },
})
const page = await context.newPage()
page.setDefaultTimeout(10_000)
const origin = new URL(base).origin
const versions = `/projects/${project}/versions/${version}`
const draft = 'Keep this exact unsent text while reading the restore difference.'
const trace = { documents: 0, writes: [], reads: [], leavePrompts: 0 }
const errors = []
let readUnavailable = failRead
let awaitingReview = false
const snapshot = () => (awaitingReview ? chat : { ...chat, turns: [] })
async function advance(pending) {
	awaitingReview = pending
	await page.evaluate(() => {
		window.dispatchEvent(new Event('focus'))
		document.dispatchEvent(new Event('visibilitychange', { bubbles: true }))
	})
}
try {
	await context.route('**/*', (route) => {
		const request = route.request()
		const url = new URL(request.url())
		if (url.origin !== origin) return route.abort()
		if (
			!['GET', 'HEAD'].includes(request.method()) &&
			!['/api/v2/login', '/api/v2/user/token/refresh'].includes(url.pathname)
		) {
			trace.writes.push(url.pathname)
			return route.abort()
		}
		return route.fallback()
	})
	const chatAPI = `/api/v2/ai/conversations/${chat.id}`
	await page.route(
		(url) => url.pathname === chatAPI,
		(route) => (route.request().method() === 'GET' ? route.fulfill({ json: snapshot() }) : route.fallback()),
	)
	await page.route(
		(url) => url.pathname === chatAPI + '/history-window',
		(route) =>
			route.request().method() === 'GET'
				? route.fulfill({
						json: {
							mode: 'full',
							conversation: snapshot(),
							total_turns: awaitingReview ? 1 : 0,
							start: 0,
							revision: '',
						},
					})
				: route.fallback(),
	)
	await page.route(
		(url) => url.pathname === '/api/v2' + versions + '/preview',
		(route) => {
			if (readUnavailable) {
				readUnavailable = false
				return route.fulfill({ status: 503, json: { message: 'Temporary read failure' } })
			}
			return route.fallback()
		},
	)
	if (embedded)
		await context.addInitScript(() => {
			// Use the browser's real unload path for the same-site window handoff in .78.
			window.addEventListener(
				'click',
				(event) => {
					const link = event.target.closest?.('a[target="_blank"]')
					if (!link || link.origin !== location.origin) return
					event.preventDefault()
					location.assign(link.href)
				},
				true,
			)
		})
	const login = await context.request.post(base + '/api/v2/login', {
		data: { username: user.username, password: user.password },
	})
	assert.equal(login.status(), 200)
	page.on('pageerror', (err) => errors.push(err.name))
	page.on('request', (req) => {
		if (req.resourceType() === 'document') trace.documents++
	})
	context.on('response', (res) => {
		const url = new URL(res.url())
		if (url.pathname.startsWith('/api/v2' + versions)) {
			trace.reads.push([
				url.pathname.slice(('/api/v2' + versions).length),
				url.searchParams.get('page'),
				res.status(),
			])
		}
	})
	page.on('dialog', async (dialog) => {
		assert.equal(dialog.type(), 'beforeunload')
		trace.leavePrompts++
		if (trace.leavePrompts === 1) await dialog.dismiss()
		else await dialog.accept()
	})
	const chatURL = `${base}/ai?chat=${chat.id}`
	const compareURL = `${base}/projects/${project}/versions?version=${version}`
	await page.goto(chatURL, { waitUntil: 'domcontentloaded' })
	assert.equal(await page.evaluate(() => typeof window.AsteringNative?.postMessage), 'undefined')
	const editor = page.getByRole('textbox', { name: 'Message Arona', exact: true })
	await editor.fill(draft)
	await expect(editor).toHaveValue(draft)
	trace.draftBeforeApproval = true
	await advance(true)
	await page.getByRole('button', { name: 'Review changes', exact: true }).click()
	const review = page.getByRole('dialog', { name: 'Review changes', exact: true })
	await expect(review).toContainText('Private snapshot for comparison')
	assert.deepEqual(trace.reads, [])
	const popup = review.getByRole('link', { name: 'Review full preview in a new tab', exact: true })
	const inline = review.getByRole('button', { name: 'Review full preview', exact: true })
	if (embedded && expected === 'baseline') {
		await expect(popup).toHaveAttribute('href', compareURL.slice(base.length))
		await popup.click({ noWaitAfter: true })
		await expect.poll(() => trace.leavePrompts).toBe(1)
		await expect(review).toBeVisible()
		await popup.click({ noWaitAfter: true })
		await expect(page).toHaveURL(compareURL)
		await expect(page.locator('.version-detail')).toContainText('Current permissions')
		assert.equal(trace.leavePrompts, 2)
		awaitingReview = false
		await page.goto(chatURL, { waitUntil: 'domcontentloaded' })
		await expect(editor).toHaveValue('')
		trace.draftLostAfterLeaving = true
	} else {
		let view = page
		if (embedded) {
			await expect(popup).toHaveCount(0)
			await inline.press('Enter')
			await expect(inline).toHaveAttribute('aria-expanded', 'true')
		} else {
			await expect(inline).toHaveCount(0)
			assert.equal(await popup.getAttribute('rel'), 'noopener noreferrer')
			const [opened] = await Promise.all([page.waitForEvent('popup'), popup.click()])
			view = opened
			await expect(view).toHaveURL(compareURL)
			assert.equal(await view.evaluate(() => window.opener), null)
		}
		const diff = view.locator('.version-detail')
		if (embedded && failRead) {
			await diff.getByRole('button', { name: 'Reload', exact: true }).click()
			assert.ok(trace.reads.some(([path, , status]) => path === '/preview' && status === 503))
		}
		await expect(diff).toContainText('Current permissions')
		if (!embedded) {
			await expect(diff.getByRole('button', { name: 'Restore this version', exact: true })).toBeVisible()
			await expect(diff.getByRole('button', { name: 'Delete snapshot', exact: true })).toBeVisible()
		}
		const pager = diff.getByRole('navigation', { name: 'Pages' })
		const next = pager.getByRole('button', { name: 'Next page', exact: true })
		await next.click()
		await expect(pager).toContainText(`2 / ${pages}`)
		await expect(diff.locator('.entity')).toHaveCount(secondRows)
		if (taskPage === 1) await pager.getByRole('button', { name: 'Previous page', exact: true }).click()
		for (let current = 2; current < taskPage; current++) {
			await next.click()
			await expect(pager).toContainText(`${current + 1} / ${pages}`)
		}
		const taskRow = diff.getByRole('button', { name: /Current reference task|Saved reference task/ })
		await taskRow.press('Enter')
		const values = diff.locator('.comparison').getByRole('definition')
		await expect(values.filter({ hasText: /Current reference task/ })).toBeVisible()
		await expect(values.filter({ hasText: /Saved reference task/ })).toBeVisible()
		await diff.getByRole('button', { name: 'Contents', exact: true }).click()
		await diff.getByRole('combobox', { name: 'Content type', exact: true }).selectOption('task')
		await expect(diff.getByRole('button', { name: /Saved reference task/ })).toHaveCount(1)
		if (embedded) {
			assert.ok(trace.reads.some(([path, page, code]) => path === '/preview' && page === '2' && code === 200))
			assert.ok(trace.reads.some(([path, , code]) => path === `/entities/task/${task}` && code === 200))
			assert.equal(
				await diff.getByRole('button', { name: /Restore this version|Delete snapshot/ }).count(),
				0,
			)
			assert.equal(await review.evaluate((dialog) => dialog.scrollWidth <= dialog.clientWidth + 1), true)
			await inline.press('Enter')
			await expect(diff).toHaveCount(0)
		} else await view.close()
		await review.getByRole('button', { name: 'Close', exact: true }).click()
		await advance(false)
		await expect(editor).toHaveValue(draft)
		await expect(page).toHaveURL(chatURL)
		assert.equal(trace.documents, 1)
		assert.equal(trace.leavePrompts, 0)
		trace.draftRetained = true
	}
	assert.deepEqual(trace.writes, [])
	assert.deepEqual(errors, [])
} catch (error) {
	console.log(
		JSON.stringify({
			errors,
			screen: await page
				.locator('main')
				.innerText({ timeout: 500 })
				.then((s) => s.slice(0, 360))
				.catch(() => ''),
		}),
	)
	throw error
} finally {
	console.log(JSON.stringify(trace))
	await browser.close()
}
