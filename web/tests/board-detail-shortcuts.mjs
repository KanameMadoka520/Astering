import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { chromium, expect, firefox, webkit } from '@playwright/test'
const { base, password } = JSON.parse(readFileSync(0, 'utf8'))
assert.match(base, /^http:\/\/127\.0\.0\.1:\d+$/)
const engine = process.env.BOARD_SHORTCUT_ENGINE || 'chromium'
assert.ok(['chromium', 'firefox', 'webkit'].includes(engine))
const browser = await { chromium, firefox, webkit }[engine].launch({
	executablePath: process.env.BROWSER_PATH,
})
try {
	for (const width of [320, 390, 600, 1366]) {
		const touch = width <= 600
		const context = await browser.newContext({
			locale: 'zh-CN',
			hasTouch: touch,
			isMobile: touch && engine !== 'firefox',
			viewport: { width, height: touch ? 844 : 720 },
			reducedMotion: 'reduce',
			serviceWorkers: 'block',
		})
		try {
			const login = await context.request.post(base + '/api/v2/login', {
				data: { username: 'mapper', password },
			})
			assert.ok(login.ok())
			const { token } = await login.json()
			const projects = await context.request.get(base + '/api/v2/projects?per_page=50', {
				headers: { authorization: 'Bearer ' + token },
			})
			assert.ok(projects.ok())
			const project = (await projects.json()).items.find((item) => item.identifier === 'ATLAS')
			const view = project.views.find((item) => item.view_kind === 'kanban')
			const page = await context.newPage()
			page.setDefaultTimeout(10000)
			const violations = [],
				requests = []
			await page.route('**/*', (route) => {
				const request = route.request(),
					path = new URL(request.url())
				if (['data:', 'blob:'].includes(path.protocol)) return route.continue()
				if (
					path.origin !== base ||
					!(
						['GET', 'HEAD'].includes(request.method()) ||
						(request.method() === 'POST' && path.pathname === '/api/v2/user/token/refresh')
					)
				) {
					violations.push(request.method())
					return route.abort()
				}
				if (/^\/api\/v2\/tasks\/\d+(?:\/|$)/.test(path.pathname)) requests.push(path.pathname)
				return route.continue()
			})
			page.on('pageerror', (error) => violations.push(error.name))
			// Block the deferred paint. A command in this interval must work on its first keypress.
			await page.addInitScript(() => {
				const raf = requestAnimationFrame,
					cancel = cancelAnimationFrame
				const queued = new Map()
				let hold = false,
					id = 0
				globalThis.setDetailFrameHold = (enabled) => {
					hold = enabled
					if (enabled) return
					for (const callback of queued.values()) raf(callback)
					queued.clear()
				}
				globalThis.requestAnimationFrame = (callback) => {
					if (!hold || !document.querySelector('dialog.detail[open]')) return raf(callback)
					const handle = --id
					queued.set(handle, callback)
					return handle
				}
				globalThis.cancelAnimationFrame = (handle) => {
					if (handle < 0) queued.delete(handle)
					else cancel(handle)
				}
			})
			await page.goto(base + '/projects/' + project.id + '/' + view.id)
			const card = page.locator('[data-board] [data-card] [data-open]').first()
			const detail = page.locator('dialog.detail[open]')
			const close = detail
				.locator(':scope > .inside > header')
				.getByRole('button', { name: '关闭', exact: true })
			const description = detail.locator('.description')
			const editor = description.locator('[contenteditable=true]')
			const activate = (button) => (touch ? button.tap() : button.click())
			await activate(card)
			await expect(description).toBeVisible()
			await expect(close).toBeFocused()
			await activate(detail.getByRole('button', { name: '任务快捷键', exact: true }))
			const keys = page.getByRole('dialog', { name: '任务快捷键', exact: true })
			await keys.getByRole('checkbox').check()
			await activate(keys.getByRole('button', { name: '返回任务', exact: true }))
			await activate(close)
			await expect(card).toBeFocused()

			await page.evaluate(() => globalThis.setDetailFrameHold(true))
			await activate(card)
			await expect(close).toBeFocused()
			await expect(detail.getByRole('button', { name: '编辑任务', exact: true })).toBeVisible()
			await expect(description).toHaveCount(touch ? 0 : 1)
			const before = await detail.locator('h3').boundingBox()
			await page.keyboard.press('e')
			await expect(description).toHaveCount(1)
			await page.evaluate(() => globalThis.setDetailFrameHold(false))
			await expect(editor).toBeFocused()
			const after = await detail.locator('h3').boundingBox()
			assert.ok(Math.abs(after.width - before.width) < 1)
			await activate(close)
			await expect(card).toBeFocused()

			await page.evaluate(() => globalThis.setDetailFrameHold(true))
			await activate(card)
			await expect(close).toBeFocused()
			await expect(description).toHaveCount(touch ? 0 : 1)
			const beforeClose = requests.length
			await activate(close)
			await expect(card).toBeFocused()
			await page.evaluate(() => globalThis.setDetailFrameHold(false))
			await expect(detail).toHaveCount(0)
			assert.equal(requests.length, beforeClose)
			assert.deepEqual(violations, [])
			console.log(
				width,
				'PASS first-stage close focus and editing controls; trusted E opened description during the held frame; rapid close kept same card and query count',
			)
		} finally {
			await context.close()
		}
	}
} finally {
	await browser.close()
}
