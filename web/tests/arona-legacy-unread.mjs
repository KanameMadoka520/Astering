import assert from 'node:assert/strict'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { expect } from '@playwright/test'
import { base, browser, chats, evidence, login, sameOrigin, users } from './arona-flow-lab.mjs'

const mode = process.env.ARONA_PRIVATE_MODE
assert.ok(mode?.endsWith('/peer/mode'))
const reply = 'Preparing the original survey scope.'
const issues = []

try {
	for (const width of [1440, 390]) {
		const context = await browser.newContext({
			baseURL: base,
			locale: 'en',
			viewport: { width, height: 900 },
			serviceWorkers: 'block',
		})
		const outsider = await browser.newContext({ baseURL: base })
		const watch = await context.newPage()
		try {
			await sameOrigin(context, issues)
			const headers = await login(context, users[0])
			const otherHeaders = await login(outsider, users[1])
			await context.addInitScript(
				({ origin, token }) => {
					localStorage.setItem('API_URL', origin)
					localStorage.setItem('token', token)
					Object.assign(window, { API_URL: origin })
				},
				{ origin: base, token: headers.Authorization.slice('Bearer '.length) },
			)
			async function create(title) {
				const response = await context.request.post(chats, { headers, data: { title } })
				assert.equal(response.status(), 201)
				return (await response.json()).id
			}
			const source = await create(`Legacy background survey ${width}`)
			const current = await create(`Legacy visible conversation ${width}`)
			const detail = `${chats}/${source}`
			const route = (id) => `${base}/ai?chat=${id}`
			const composer = (page) => page.getByLabel('Your request', { exact: true })
			const row = (id) => watch.locator(`.history-panel [data-chat-id="${id}"]`)
			const toggle = watch.locator('[data-mobile-history-toggle]')
			const receipts = []
			const streams = []
			context.on('response', (response) => {
				const path = new URL(response.url()).pathname
				if (path === detail + '/events') streams.push(response.headers()['content-type'])
				if (path === detail + '/read' && response.request().method() === 'POST')
					receipts.push({
						status: response.status(),
						reply: response.request().postDataJSON().through_reply_id,
					})
			})
			async function record() {
				const response = await context.request.get(detail, { headers })
				assert.equal(response.status(), 200)
				return response.json()
			}
			async function visibility(visible) {
				await watch.evaluate((visible) => {
					Object.defineProperty(document, 'visibilityState', {
						configurable: true,
						get: () => (visible ? 'visible' : 'hidden'),
					})
					document.dispatchEvent(new Event('visibilitychange', { bubbles: true }))
				}, visible)
			}
			async function showHistory(id) {
				if (width < 768 && !(await row(id).isVisible())) await toggle.click()
				await expect(row(id)).toBeVisible()
			}

			await writeFile(mode, 'hold-steer')
			await watch.goto(route(source))
			await composer(watch).fill('Start the steerable survey briefing.')
			await watch.getByRole('button', { name: 'Send request', exact: true }).click()
			await expect(watch.locator('.assistant-message')).toContainText(reply)
			await showHistory(current)
			await row(current).locator('.history-link').click()
			await expect(watch).toHaveURL(new RegExp(`chat=${current}$`))
			await writeFile(mode, 'release-steer')
			await expect.poll(async () => (await record()).unread).toBe(true)
			const latest = (await record()).latest_reply_id
			assert.ok(latest)
			const crossAccount = await outsider.request.post(detail + '/read', {
				headers: otherHeaders,
				data: { through_reply_id: latest },
			})
			assert.ok([403, 404].includes(crossAccount.status()))

			await showHistory(source)
			const badge = row(source).locator('.history-badge.is-unread')
			await expect(badge).toHaveText('Unread')
			assert.equal((await record()).unread, true)
			assert.deepEqual(receipts, [])
			await visibility(false)
			const reader = await context.newPage()
			await reader.bringToFront()
			await reader.goto(route(source))
			await expect(reader.locator('.assistant-message')).toContainText(reply)
			await expect.poll(async () => (await record()).unread).toBe(false)
			await expect.poll(() => receipts).toEqual([{ status: 200, reply: latest }])
			await watch.bringToFront()
			await visibility(true)
			const updated = await badge.waitFor({ state: 'hidden', timeout: 3000 }).then(
				() => true,
				() => false,
			)
			console.log('Legacy cross-tab unread badge cleared on return within three seconds:', updated, width)
			await watch.reload()
			await showHistory(source)
			await expect(badge).toHaveCount(0)
			assert.equal((await record()).unread, false)
			assert.ok(streams.some((content) => content.startsWith('text/event-stream')))
			assert.deepEqual(issues, [])
			assert.ok(await watch.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
			await watch.screenshot({ path: join(evidence, `legacy-read-${width}.png`) })
			console.log(
				'PASS isolated .81 background unread, real SSE, independent account rejection and durable read',
				width,
			)
		} catch (error) {
			await watch.screenshot({ path: join(evidence, `legacy-unread-${width}-failure.png`) }).catch(() => {})
			throw error
		} finally {
			await writeFile(mode, 'release-steer')
			await outsider.close()
			await context.close()
		}
	}
} finally {
	await browser.close()
}
