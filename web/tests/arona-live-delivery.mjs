import assert from 'node:assert/strict'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { expect } from '@playwright/test'
import { api, base, browser, chats, chooseProfile, english, evidence, login, sameOrigin, users } from './arona-flow-lab.mjs'

const context = await browser.newContext({
	baseURL: base,
	viewport: { width: 390, height: 844 },
	serviceWorkers: 'block',
})
const page = await context.newPage()
page.setDefaultTimeout(11000)
const issues = []
const attempts = []
const steering = []
const prompt = 'Start the steerable survey briefing.'
const htmlMarker = 'fixture-proxy-body-private-733'
const mode = process.env.ARONA_PRIVATE_MODE
const field = page.locator('.ar-composer textarea')
const send = page.getByRole('button', { name: 'Send', exact: true })

try {
	await english(page, users[0].uid)
	await sameOrigin(context, issues)
	page.on('pageerror', (error) => issues.push(error.name))
	const headers = await login(context, users[0])
	const made = await context.request.post(chats, { headers, data: { title: 'Verify lost response' } })
	assert.equal(made.status(), 201)
	const { id } = await made.json()
	const path = `${chats}/${id}`
	async function saved() {
		const response = await context.request.get(path, { headers })
		assert.equal(response.status(), 200)
		return response.json()
	}
	await page.route(base + path + '/messages', async (route) => {
		const data = route.request().postDataJSON()
		attempts.push({ id: data.request_id, message: data.message, mode: data.mode, approval: data.approval })
		if (attempts.length >= 3) return route.continue()
		if (attempts.length === 2) {
			const accepted = await route.fetch({ maxRedirects: 0 })
			assert.ok(accepted.ok())
		}
		return route.fulfill({
			status: 503,
			contentType: 'text/html',
			body: `<html><body>${htmlMarker}</body></html>`,
		})
	})
	page.on('request', (request) => {
		if (request.method() === 'POST' && request.url() === base + path + '/steer')
			steering.push(request.postDataJSON().message)
	})
	let modelFault = true
	await page.route(base + api + '/ai/settings', (route) => {
		if (modelFault && route.request().method() === 'GET')
			return route.fulfill({
				status: 403,
				contentType: 'text/html',
				body: `<html><body>${htmlMarker}</body></html>`,
			})
		return route.fallback()
	})
	await page.goto(base + '/ai?chat=' + id)
	const form = page.locator('input[autocomplete=username]')
	const reloadModels = page.getByRole('button', { name: 'Reload models', exact: true })
	await form.or(reloadModels).first().waitFor()
	if (await form.isVisible()) {
		await form.fill(users[0].username)
		await page.locator('#password').fill(users[0].password)
		await page.locator('button[type=submit]').click()
	}
	await expect(reloadModels).toBeVisible()
	await page.setViewportSize({ width: 320, height: 844 })
	const diagnosis = page.getByText('Could not load model settings.', { exact: true })
	await expect(diagnosis).toBeVisible()
	await expect(page.getByText('HTTP 403 · /api/v2/ai/settings', { exact: true })).toBeVisible()
	await expect(page.locator('body')).not.toContainText(htmlMarker)
	assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
	await page.setViewportSize({ width: 390, height: 844 })
	modelFault = false
	await reloadModels.click()
	await expect(diagnosis).toHaveCount(0)
	await expect(field).toBeVisible()
	console.log(
		'PASS model settings HTTP 403 reports safe metadata, then Reload models recovers the normal composer',
	)
	await chooseProfile(page, 'ask')
	await writeFile(mode, 'hold-steer')
	await field.fill(prompt)
	await send.click()
	await expect(
		page.getByText('No confirmation. Check the conversation before retrying the same message.'),
	).toBeVisible()
	await expect(field).toHaveValue(prompt)
	assert.equal((await saved()).turns.length, 0)
	await expect(page.locator('body')).not.toContainText(htmlMarker)
	await expect(send).toBeEnabled()
	console.log('PASS rejected HTML before admission preserves the draft and exposes no proxy body')
	await send.click()
	await expect(page.getByText('Preparing the original survey scope.', { exact: true })).toBeVisible()
	const current = (await saved()).turns.at(-1)
	assert.equal(current.status, 'running')
	assert.equal(current.request_id, attempts[0].id)
	assert.equal(current.prompt, prompt)
	await expect(field).toHaveValue('')
	await expect(page.getByRole('button', { name: 'Steer', exact: true })).toBeDisabled()
	await expect(page.locator('body')).not.toContainText(htmlMarker)
	await expect(
		page.getByText('No confirmation. Check the conversation before retrying the same message.'),
	).toHaveCount(0)
	const newer = 'A separate local draft to send after the run is complete.'
	await field.fill(newer)
	await writeFile(mode, 'release-steer')
	await expect.poll(async () => (await saved()).turns.at(-1)?.status).toBe('completed')
	await expect(field).toHaveValue(newer)
	assert.deepEqual(steering, [])
	assert.equal((await saved()).turns.length, 1)
	assert.equal(attempts.length, 2)
	assert.deepEqual(attempts[1], attempts[0])
	assert.equal(attempts[0].mode, 'read')
	assert.deepEqual(issues, [])
	await page.screenshot({ path: join(evidence, 'delivery-reconciled.png') })
	console.log(
		'PASS admitted send recovered by authentic conversation receipt with one turn, no duplicate instruction and the new draft intact',
	)
} catch (error) {
	await page.screenshot({ path: join(evidence, 'delivery-failure.png') }).catch(() => {})
	throw error
} finally {
	await writeFile(mode, 'release-steer')
	await context.close()
	await browser.close()
}
