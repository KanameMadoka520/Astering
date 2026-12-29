import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { chromium, expect } from '@playwright/test'

const { base, chat, password, output, acknowledged } = JSON.parse(readFileSync(0, 'utf8'))
assert.match(base, /^http:\/\/127\.0\.0\.1:[0-9]+$/)
assert.match(chat, /^[a-f0-9-]{36}$/)
const browser = await chromium.launch()
try {
	const context = await browser.newContext({
		baseURL: base,
		locale: 'zh-CN',
		viewport: { width: 390, height: 844 },
		isMobile: true,
		hasTouch: true,
		serviceWorkers: 'block',
	})
	const foreign = []
	await context.route('**/*', (route) => {
		const url = new URL(route.request().url())
		if (url.origin === base || ['data:', 'blob:'].includes(url.protocol)) return route.fallback()
		foreign.push(url.origin)
		return route.abort()
	})
	const login = await context.request.post('/api/v2/login', { data: { username: 'mapper', password } })
	assert.equal(login.status(), 200)
	const page = await context.newPage()
	const errors = []
	const writes = []
	page.on('pageerror', (error) => errors.push(error.name))
	page.on('request', (request) => {
		const { pathname } = new URL(request.url())
		if (request.method() === 'POST' && /\/ai\/conversations\/[^/]+\/(review|messages)$/.test(pathname))
			writes.push(pathname)
	})
	await page.goto('/ai?chat=' + chat, { waitUntil: 'domcontentloaded' })
	const transcript = page.locator('.ar-reader')
	const uncertainty = page.locator('.ar-resume')
	let visible
	if (acknowledged) {
		const answer = transcript.getByText('Synthetic write confirmed.', { exact: true })
		await expect(answer).toBeVisible({ timeout: 9500 })
		await expect(uncertainty).toHaveCount(0)
		visible = { reply: await answer.innerText() }
	} else {
		const warning = transcript.getByText(
			/未收到执行确认，部分更改可能已经生效。|No confirmation arrived\. Some changes may already have taken effect\./,
		)
		await expect(warning).toBeVisible({ timeout: 9500 })
		await expect(uncertainty).toHaveText(
			/无法确认执行结果，已禁止重试。请先核对操作记录和目标内容。|The outcome of this turn is uncertain\. Retry is disabled\. Check the log and affected items first\./,
		)
		await expect(transcript.getByText('Synthetic write confirmed.', { exact: true })).toHaveCount(0)
		visible = { warning: await warning.innerText(), instruction: await uncertainty.innerText() }
	}
	const retry = page.getByRole('button', { name: /^(重试|Retry)$/ })
	await expect(retry).toHaveCount(0)
	await page.screenshot({ path: output, animations: 'disabled' })
	assert.deepEqual(errors, [])
	assert.deepEqual(foreign, [])
	assert.deepEqual(writes, [])
	process.stdout.write(JSON.stringify({ width: 390, ...visible, retryButtons: 0, writeRequests: 0 }))
} finally {
	await browser.close()
}
