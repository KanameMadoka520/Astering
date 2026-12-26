/** Check in-flight catalog and board reads during sign-out or navigation. No task mutations. */
import assert from 'node:assert/strict'
import { chromium, expect } from '@playwright/test'
const { LAB_ORIGIN: base, LAB_LOGIN } = process.env
assert.ok(
	LAB_LOGIN && process.env.DATABASE_URL?.endsWith('/candidate') && /^http:\/\/127\.0\.0\.1:\d+$/.test(base),
)
const browser = await chromium.launch()
try {
	const p = await browser.newPage({ locale: 'zh-CN', viewport: { width: 1366, height: 720 } })
	const issues = []
	p.on('pageerror', (err) => issues.push(err.name))
	p.on('request', (req) => {
		const url = new URL(req.url())
		if (url.origin !== base && !['data:', 'blob:'].includes(url.protocol)) issues.push('external')
	})
	await p.addInitScript(() => {
		const scenario = sessionStorage.getItem('scenario')
		const native = window.fetch
		const tracker = (globalThis.tracker = { stalled: 0, aborted: 0, blocked: 0 })
		window.fetch = async function (input, options) {
			const url = new URL(input instanceof Request ? input.url : input, location.href)
			const method = options?.method ?? (input instanceof Request ? input.method : 'GET')
			const ok = method === 'POST' && ['/api/v2/login', '/api/v2/user/token/refresh'].includes(url.pathname)
			if (url.origin !== location.origin || (!ok && !['GET', 'HEAD'].includes(method))) {
				tracker.blocked++
				throw new Error('Unexpected non-read operation')
			}
			const catalog = scenario === 'catalog' && url.pathname === '/api/v2/projects'
			if (catalog && url.searchParams.get('page') === '1') {
				const response = await native.call(this, input, options)
				if (!response.ok) return response
				// Even a newly seeded lab may have fewer than four pages.
				// Keep the first authorized result; simulate a long catalog after that.
				const data = await response.json()
				return Response.json({ ...data, total_pages: 10 })
			}
			if (catalog || (scenario === 'board' && url.pathname.endsWith('/buckets/tasks'))) {
				const signal = options?.signal ?? input.signal
				signal.throwIfAborted()
				tracker.stalled++
				return new Promise((_, reject) =>
					signal.addEventListener(
						'abort',
						() => {
							tracker.aborted++
							reject(signal.reason)
						},
						{ once: true },
					),
				)
			}
			return native.call(this, input, options)
		}
	})
	const login = p.locator('#password')
	await p.goto(base + '/projects')
	await p.locator('input[autocomplete=username]').fill('mapper')
	await login.fill(LAB_LOGIN)
	const result = p.waitForResponse((r) => new URL(r.url()).pathname === '/api/v2/projects' && r.ok())
	await p.locator('button[type=submit]').click()
	const project = (await (await result).json()).items.find((p) => p.identifier === 'LINE')
	const view = project.views.find((v) => v.view_kind === 'kanban')
	await p.locator('.mast').waitFor()
	for (const action of ['navigate', 'account', 'catalog']) {
		const expected = action === 'catalog' ? 3 : 1
		await p.evaluate(
			(action) => sessionStorage.setItem('scenario', action === 'catalog' ? 'catalog' : 'board'),
			action,
		)
		await p.goto(base + '/projects/' + project.id + '/' + view.id)
		await p.waitForFunction((count) => globalThis.tracker.stalled === count, expected, { timeout: 11000 })
		if (action === 'navigate') {
			await p.locator('#rail a[href="/projects"]').click()
			await p.waitForURL(base + '/projects')
		} else {
			await p.evaluate(() => {
				const change = new BroadcastChannel('astering.session')
				change.postMessage('ended')
				change.close()
			})
			await login.waitFor()
		}
		await p.waitForFunction((count) => globalThis.tracker.aborted === count, expected, { timeout: 6000 })
		await expect(p.locator('[data-board]')).toHaveCount(0)
		assert.deepEqual(await p.evaluate(() => globalThis.tracker), {
			stalled: expected,
			aborted: expected,
			blocked: 0,
		})
		console.log(action, expected, 'pending reads cancelled')
	}
	assert.deepEqual(issues, [])
} finally {
	await browser.close()
}
