import assert from 'node:assert/strict'
import { chromium, webkit, firefox, expect } from '@playwright/test'
const { LAB_ORIGIN: base, LAB_LOGIN, REPORTING, ENGINE = 'chromium' } = process.env
assert.ok(/^http:\/\/127\.0\.0\.1:\d+$/.test(base) && LAB_LOGIN)
const enabled = REPORTING === 'true'
const browser = await { chromium, webkit, firefox }[ENGINE].launch({
	executablePath: process.env.BROWSER_PATH,
})
try {
	const ctx = await browser.newContext({ serviceWorkers: 'block' })
	const page = await ctx.newPage()
	const login = await ctx.request.post(base + '/api/v2/login', {
		data: { username: 'mapper', password: LAB_LOGIN },
	})
	assert.equal(login.status(), 200)
	const profile = await ctx.request.get(base + '/api/v2/user', {
		headers: { authorization: 'Bearer ' + (await login.json()).token },
	})
	assert.equal(profile.status(), 200)
	assert.equal(profile.headers()['x-astering-report-errors'], enabled ? '1' : undefined)
	assert.ok(!(await profile.text()).includes('telemetry.example.invalid'))
	const captured = []
	const foreign = []
	await ctx.route('**/*', async (r) => {
		const req = r.request()
		const u = new URL(req.url())
		if (u.origin !== base) {
			if (['https:', 'http:'].includes(u.protocol)) foreign.push(u.protocol)
			return r.abort()
		}
		if (u.pathname === '/api/v2/diagnostics/browser') {
			const h = await req.allHeaders()
			captured.push({
				body: req.postDataJSON(),
				auth: !!h.authorization?.startsWith('Bearer '),
				referrer: !!h.referer,
				cookie: !!h.cookie,
				path: u.search,
			})
			// A reporting failure must not trigger retries or end a session.
			return r.fulfill({ status: 401, body: '' })
		}
		return r.continue()
	})
	await page.goto(base + '/drive')
	await page.locator('.mast .identity').waitFor({ timeout: 15000 })
	await page.evaluate(() => {
		const signal = (file) =>
			window.dispatchEvent(
				new ErrorEvent('error', { message: 'private', error: new TypeError('secret'), filename: file }),
			)
		signal('https://unrelated.example.invalid/page')
		signal(location.origin + '/assets/one.js?private=1')
		signal(location.origin + '/assets/two.js')
	})
	if (enabled) await expect.poll(() => captured.length).toBe(1)
	await page.waitForTimeout(260)
	assert.deepEqual(
		captured,
		enabled ? [{ body: { kind: 'type' }, auth: true, cookie: false, referrer: false, path: '' }] : [],
	)
	assert.deepEqual(foreign, [])
	assert.equal(new URL(page.url()).pathname, '/drive')
	console.log(ENGINE, 'PASS frontend enabled', enabled, 'redaction, fixed destination and no report retries')
} finally {
	await browser.close()
}
