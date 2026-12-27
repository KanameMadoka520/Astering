/** Exercise task cancellation, network loss and access checks on an isolated
 * board. No task writes or fixture creation. Late replies use a fixed sentinel.
 * The output deliberately omits request URLs, content, identifiers and cookies. */
import assert from 'node:assert/strict'
import { chromium, firefox, webkit, expect as baseExpect } from '@playwright/test'
const { LAB_ORIGIN: base, LAB_LOGIN, ENGINE = 'chromium' } = process.env
assert.ok(
	LAB_LOGIN && process.env.DATABASE_URL?.endsWith('/candidate') && /^http:\/\/127\.0\.0\.1:\d+$/.test(base),
)
const expect = baseExpect.configure({ timeout: 9000 })
const browser = await { chromium, firefox, webkit }[ENGINE].launch({
	executablePath: process.env.BROWSER_PATH,
})
const errors = []
let stage = 'setup'
try {
	const ctx = await browser.newContext({
		locale: 'zh-CN',
		viewport: { width: 390, height: 844 },
		hasTouch: true,
		isMobile: ENGINE !== 'firefox',
		serviceWorkers: 'block',
	})
	const login = await ctx.request.post(base + '/api/v2/login', {
		data: { username: 'mapper', password: LAB_LOGIN },
	})
	assert.ok(login.ok())
	const { token } = await login.json()
	const response = await ctx.request.get(base + '/api/v2/projects?per_page=50', {
		headers: { authorization: 'Bearer ' + token },
	})
	assert.ok(response.ok())
	const project = (await response.json()).items.find((p) => p.identifier === 'ATLAS')
	const view = project.views.find((v) => v.view_kind === 'kanban')
	const target = base + '/projects/' + project.id + '/' + view.id
	const page = await ctx.newPage()
	page.setDefaultTimeout(11000)
	page.on('pageerror', (e) => errors.push(e.name))
	page.on('request', (req) => {
		const url = new URL(req.url())
		if (url.origin !== base && !['data:', 'blob:'].includes(url.protocol)) errors.push('external')
	})
	await page.addInitScript(() => {
		const native = globalThis.fetch
		const tracker = (globalThis.tracker = {
			mode: 'normal',
			reads: 0,
			cancelled: 0,
			writes: 0,
			leaked: 0,
		})
		new MutationObserver(() => {
			if (document.body?.textContent.includes('late-response-marker')) tracker.leaked++
		}).observe(document, { subtree: true, childList: true, characterData: true })
		globalThis.fetch = async function (input, options) {
			const source = input instanceof Request ? input : undefined
			const url = new URL(source?.url ?? input, location.href)
			const method = options?.method ?? source?.method ?? 'GET'
			const signal = options?.signal ?? source?.signal
			if (
				url.origin !== location.origin ||
				(!['HEAD', 'GET'].includes(method) &&
					!(method === 'POST' && url.pathname === '/api/v2/user/token/refresh'))
			) {
				tracker.writes++
				throw Error('Unexpected non-read operation')
			}
			const task = /^\/api\/v2\/tasks\/(\d+)$/.exec(url.pathname)
			if (task) {
				tracker.reads++
				if (tracker.mode === 'broken') throw new TypeError('Simulated network interruption')
				if (tracker.mode === 'late') {
					signal.throwIfAborted()
					await new Promise((resolve) => signal.addEventListener('abort', resolve, { once: true }))
					tracker.cancelled++
					return Response.json({ id: Number(task[1]), title: 'late-response-marker' })
				}
			}
			if (tracker.mode === 'deny' && (task || url.pathname.endsWith('/buckets/tasks')))
				return Response.json({}, { status: 403 })
			return native.call(this, input, options)
		}
	})
	const metrics = () => page.evaluate(() => tracker)
	const mode = (value) => page.evaluate((v) => (tracker.mode = v), value)
	const first = page.locator('[data-board] [data-card] [data-open]').first()
	const panel = page.locator('dialog.detail[open]')
	const close = async () => {
		await panel.locator('header button').first().tap()
		await expect(panel).toHaveCount(0)
		await expect(first).toBeFocused()
	}
	for (const scenario of ['retry', 'deny', 'session']) {
		stage = scenario
		await page.goto(target)
		await expect(first).toBeVisible()
		assert.equal((await metrics()).reads, 0)
		await mode(scenario === 'deny' ? 'deny' : 'late')
		await first.tap()
		await page.waitForFunction(() => tracker.reads === 1)
		if (scenario === 'retry') {
			await expect(panel.locator('h3')).toBeVisible()
			await close()
			await page.waitForFunction(() => tracker.cancelled === 1)
			await mode('broken')
			await first.tap()
			const problem = page.locator('.problem[role=alert]')
			await expect(problem).toBeVisible()
			await expect(panel).toHaveCount(0)
			await mode('normal')
			await problem.locator('button').first().tap()
			await expect(panel.locator('.discussion')).toBeVisible()
			assert.equal((await metrics()).reads, 3)
			await close()
			await first.tap()
			await expect(panel.locator('.discussion')).toBeVisible()
			await close()
			assert.equal((await metrics()).reads, 3)
		} else if (scenario === 'deny') {
			const notice = page.locator('main .stage[role=status]')
			await expect(notice.locator('button')).toBeVisible()
			await expect(panel).toHaveCount(0)
			await expect(first).toHaveCount(0)
			await mode('normal')
			await notice.locator('button').tap()
			await expect(first).toBeVisible()
			// Cover two rapid activations in the same event turn while the
			// denied query still has a null tombstone. They must share one GET.
			await first.evaluate((button) => {
				button.click()
				button.click()
			})
			await expect(panel.locator('.description')).toBeVisible()
			await close()
			assert.equal((await metrics()).reads, 2)
		} else {
			await expect(panel.locator('h3')).toBeVisible()
			await page.evaluate(() => {
				const channel = new BroadcastChannel('astering.session')
				channel.postMessage('ended')
				channel.close()
			})
			await page.locator('#password').waitFor()
			await page.waitForFunction(() => tracker.cancelled === 1)
			await expect(page.locator('[data-board],[data-card],.detail')).toHaveCount(0)
		}
		await page.waitForTimeout(100)
		const result = await metrics()
		assert.equal(result.writes, 0)
		assert.equal(result.leaked, 0)
		console.log(ENGINE, scenario, result)
	}
	assert.deepEqual(errors, [])
} catch (error) {
	// Playwright matcher failures can include the card's accessible name.
	const line = /\[eval1\]:(\d+)/.exec(error.stack ?? '')?.[1]
	console.error(ENGINE, stage, 'failed at script line', line || 'unknown')
	process.exitCode = 1
} finally {
	await browser.close()
}
