import assert from 'node:assert/strict'
import { join } from 'node:path'
import { expect } from '@playwright/test'
import { api, base, browser, chats, evidence, login, sameOrigin, users } from './arona-flow-lab.mjs'

const context = await browser.newContext({
	baseURL: base,
	viewport: { width: 320, height: 640 },
	hasTouch: true,
	isMobile: true,
	serviceWorkers: 'block',
})
const page = await context.newPage()
const create = Promise.withResolvers()
const issues = []
const pending = 'Read the original saved constraints.'
const next = 'Keep preparing the next message.'
let creates = 0
let sent
page.setDefaultTimeout(11000)

try {
	await sameOrigin(context, issues)
	const headers = await login(context, users[0])
	await page.addInitScript(
		({ origin, token }) => {
			localStorage.setItem('API_URL', origin)
			localStorage.setItem('token', token)
			Object.assign(window, { API_URL: origin })
		},
		{ origin: base, token: headers.Authorization.slice('Bearer '.length) },
	)
	await page.route(base + api + '/ai/settings', (route) => {
		assert.equal(route.request().method(), 'GET')
		return route.fulfill({
			json: {
				assistant: 'fixture',
				connections: [
					{
						id: 'fixture',
						name: 'Isolated local fixture',
						kind: 'chat',
						protocol: 'openai-chat',
						base_url: 'https://arona.invalid/v1',
						model: 'fixture',
						has_key: true,
					},
				],
			},
		})
	})
	await page.route(base + chats, async (route) => {
		if (route.request().method() !== 'POST') return route.fallback()
		creates++
		await create.promise
		return route.continue()
	})
	await page.route(base + chats + '/*/messages', async (route) => {
		sent = route.request().postDataJSON()
		return route.fulfill({ status: 503, json: { message: 'Isolated send rejected before admission' } })
	})
	await page.goto(base + '/ai')
	const editor = page.getByLabel('Your request', { exact: true })
	const send = page.getByRole('button', { name: 'Send request', exact: true })
	await editor.fill(pending)
	await send.click()
	await expect.poll(() => creates).toBe(1)
	await expect(editor).toBeEditable()
	await expect(send).toBeDisabled()
	await editor.fill(next)
	await expect(editor).toHaveValue(next)
	create.resolve()
	await expect.poll(() => sent?.message).toBe(pending)
	assert.equal(sent.mode, 'read')
	assert.notEqual(sent.allow_delete, true)
	await expect(editor).toHaveValue(next)
	await expect(page.getByText('The message could not be sent. Your draft has been kept.')).toBeVisible()
	const id = new URL(page.url()).searchParams.get('chat')
	assert.ok(id)
	const saved = await context.request.get(`${chats}/${id}`, { headers })
	assert.equal(saved.status(), 200)
	assert.equal((await saved.json()).turns?.length ?? 0, 0)
	assert.deepEqual(issues, [])
	await page.screenshot({ path: join(evidence, 'legacy-pending-draft-320.png') })
	console.log(
		'PASS isolated .81 keeps the new editor draft and sends the earlier read-only text after actual creation',
	)
} catch (error) {
	await page.screenshot({ path: join(evidence, 'legacy-pending-draft-failure.png') }).catch(() => {})
	throw error
} finally {
	create.resolve()
	await context.close()
	await browser.close()
}
