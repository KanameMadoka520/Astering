// Real browser CORS, never a remote site. The three document URLs are
// synthetic, and only the disposable loopback API can receive test data.
import assert from 'node:assert/strict'
import { chromium, webkit, firefox } from '@playwright/test'
import { readFileSync } from 'node:fs'

const { api, trusted, other, password } = JSON.parse(readFileSync(0, 'utf8'))
for (const value of [api, trusted, other]) assert.match(value, /^http:\/\/127\.0\.0\.1:\d+$/)
assert.equal(new Set([api, trusted, other]).size, 3)

for (const [engine, agent] of Object.entries({ chromium, firefox, webkit })) {
	const browser = await agent.launch({
		executablePath: engine === 'webkit' ? process.env.BROWSER_PATH : undefined,
	})
	try {
		const page = await browser.newPage({ serviceWorkers: 'block' })
		page.setDefaultTimeout(10000)
		const frame = async (origin) => {
			await page.goto(origin + '/edge')
			assert.equal(new URL(page.url()).origin, origin)
		}
		await frame(trusted)
		const read = await page.evaluate(
			async ({ api, password }) => {
				const auth = await fetch(api + '/api/v2/login', {
					credentials: 'include',
					method: 'POST',
					headers: { 'Content-Type': 'application/json' },
					body: JSON.stringify({ username: 'mapper', password }),
				})
				if (!auth.ok) return false
				const token = (await auth.json()).token
				const current = await fetch(api + '/api/v2/user', {
					credentials: 'include',
					headers: { Authorization: 'Bearer ' + token },
				})
				if (!current.ok || (await current.json()).username !== 'mapper') return false
				return Number(auth.headers.get('X-RateLimit-Limit')) > 0
			},
			{ api, password },
		)
		assert.equal(read, true)
		const accounts = async () =>
			page.evaluate(async (api) => {
				try {
					const result = await fetch(api + '/api/v2/user/account-sessions', {
						credentials: 'include',
						headers: { 'X-Astering-Account-Intent': 'manage' },
					})
					return result.status
				} catch {
					return 0
				}
			}, api)
		assert.equal(await accounts(), 0)
		await frame(other)
		const denied = await page.evaluate(async (api) => {
			try {
				await fetch(api + '/api/v2/info', { credentials: 'include' })
				return false
			} catch {
				return true
			}
		}, api)
		assert.equal(denied, true)
		await frame(api)
		assert.equal(await accounts(), 200)
		console.log('PASS', engine, 'trusted login and token, foreign origin refused, device state same-origin')
	} finally {
		await browser.close()
	}
}
