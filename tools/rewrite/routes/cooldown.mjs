/** Synthetic form values only. All writes are intercepted before the network. */
import assert from 'node:assert/strict'
import { chromium, firefox, webkit, expect as baseExpect } from '@playwright/test'
const { LAB_ORIGIN: base, ENGINE = 'chromium' } = process.env
assert.ok(process.env.DATABASE_URL?.endsWith('/candidate') && /^http:\/\/127\.0\.0\.1:\d+$/.test(base))
const expect = baseExpect.configure({ timeout: 9500 })
const browser = await { chromium, firefox, webkit }[ENGINE].launch({
	executablePath: process.env.BROWSER_PATH,
})
async function verify(width) {
	const lang = width === 1366 ? 'en' : 'zh-CN'
	const page = await browser.newPage({ locale: lang, viewport: { width, height: 720 } })
	const calls = { resume: 0, credentials: 0 },
		errors = []
	page.on('pageerror', (e) => errors.push(e.name))
	page.setDefaultTimeout(10000)
	const fail = (r, status, seconds) =>
		r.fulfill({ status, headers: seconds ? { 'Retry-After': String(seconds) } : {}, json: {} })
	await page.route('**/*', (r) => {
		const request = r.request(),
			u = new URL(request.url())
		if (u.origin !== base) {
			errors.push('external')
			return r.abort()
		}
		if (request.method() === 'GET') return r.continue()
		if (u.pathname === '/api/v2/user/token/refresh')
			return ++calls.resume === 1 ? fail(r, 429, 3) : fail(r, 503)
		if (u.pathname === '/api/v2/login') return ++calls.credentials === 1 ? fail(r, 429, 3) : fail(r, 403)
		errors.push('write')
		return r.abort()
	})
	try {
		await page.goto(base)
		const signIn = page.locator('button[type=submit]')
		const retry = page.getByRole('button', { name: lang === 'en' ? 'Retry' : '重试', exact: true })
		const clock = page.getByRole('timer')
		await expect(retry).toBeDisabled()
		await expect(clock).toContainText(lang === 'en' ? 'Wait' : '秒')
		await expect(signIn).toBeEnabled()
		await expect(retry).toBeEnabled()
		await expect(clock).toHaveCount(0)
		assert.equal(calls.resume, 1)
		await retry.click()
		await expect.poll(() => calls.resume).toBe(2)
		const username = page.locator('input[autocomplete=username]')
		await username.fill('fixture')
		await page.locator('#password').fill('never-sent')
		await signIn.click()
		await expect(signIn).toBeDisabled()
		await expect(clock).toContainText(lang === 'en' ? 'Wait' : '秒')
		await username.press('Enter')
		await expect(signIn).toBeEnabled()
		await expect(clock).toHaveCount(0)
		await expect(username).toHaveValue('fixture')
		assert.equal(calls.credentials, 1)
		await signIn.click()
		await expect.poll(() => calls.credentials).toBe(2)
		await expect(
			page.getByText(lang === 'en' ? 'Check your credentials' : '登录失败', { exact: false }),
		).toBeVisible()
		assert.deepEqual(errors, [])
		console.log(
			ENGINE,
			width,
			'separate session and credential cooldown, exact seconds, no auto replay, form retained, manual resubmit OK',
		)
	} finally {
		await page.close()
	}
}
try {
	for (const width of [320, 1366]) await verify(width)
} finally {
	await browser.close()
}
