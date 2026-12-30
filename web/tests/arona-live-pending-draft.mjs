import assert from 'node:assert/strict'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { expect } from '@playwright/test'
import {
	base,
	browser,
	chats,
	chooseProfile,
	engine,
	english,
	evidence,
	login,
	sameOrigin,
	users,
} from './arona-flow-lab.mjs'

const context = await browser.newContext({
	baseURL: base,
	viewport: { width: 320, height: 640 },
	hasTouch: true,
	isMobile: engine !== 'firefox',
	serviceWorkers: 'block',
})
const page = await context.newPage()
const field = page.locator('.ar-composer textarea')
const button = (name) => page.getByRole('button', { name, exact: true })
const prompt = 'Start the steerable survey briefing.'
const next = 'A separate local draft to send after the run is complete.'
const edited = 'The newer draft remains editable while the earlier request retries.'
const logoutEarlier = 'The account switch must clear this unconfirmed local message.'
const logoutNewer = 'The account switch must also clear this newer local draft.'
const marker = 'private synthetic proxy response for a pending send'
const mode = process.env.ARONA_PRIVATE_MODE
assert.ok(mode?.endsWith('/peer/mode'))
const create = Promise.withResolvers()
const receipt = Promise.withResolvers()
const blocked = Promise.withResolvers()
const requests = []
let creates = 0
const issues = []
page.setDefaultTimeout(11000)

try {
	await english(page, users[0].uid)
	await sameOrigin(context, issues)
	page.on('pageerror', (error) => issues.push(error.name))
	const headers = await login(context, users[0])
	const alternate = await context.request.post(chats, {
		headers,
		data: { title: 'Unrelated fresh conversation' },
	})
	assert.equal(alternate.status(), 201)
	const second = (await alternate.json()).id
	await page.route(base + chats, async (route) => {
		if (route.request().method() !== 'POST') return route.fallback()
		creates++
		await create.promise
		return route.continue()
	})
	await page.route(base + chats + '/*/messages', async (route) => {
		requests.push(route.request().postDataJSON())
		if (requests.length === 2) {
			const accepted = await route.fetch({ maxRedirects: 0 })
			assert.equal(accepted.status(), 201)
			await receipt.promise
		}
		if (requests.length === 3) await blocked.promise
		return route.fulfill({ status: 503, contentType: 'text/html', body: `<p>${marker}</p>` })
	})
	await page.goto(base + '/ai')
	const form = page.locator('input[autocomplete=username]')
	await form.or(field).first().waitFor()
	if (await form.isVisible()) {
		await form.fill(users[0].username)
		await page.locator('#password').fill(users[0].password)
		await page.locator('button[type=submit]').click()
	}
	await chooseProfile(page, 'ask')
	await writeFile(mode, 'hold-steer')
	await field.fill(prompt)
	await button('Send').click()
	await expect.poll(() => creates).toBe(1)
	assert.equal(requests.length, 0)
	await expect(button('Choose profile and model')).toBeDisabled()
	await expect(button('Send')).toBeDisabled()
	await expect(field).toBeEditable()
	await field.fill('A separate local draft')
	await field.press('End')
	await field.press('Shift+Enter')
	await field.press('a')
	await expect(field).toHaveValue('A separate local draft\na')
	await field.fill(next)
	await field.press('Control+Enter')
	assert.equal(requests.length, 0)
	create.resolve()
	const message = 'No confirmation. Check the conversation before retrying the same message.'
	await expect(page.getByText(message)).toBeVisible()
	await expect(field).toHaveValue(next)
	const id = new URL(page.url()).searchParams.get('chat')
	assert.ok(id)
	const saved = async () => {
		const result = await context.request.get(`${chats}/${id}`, { headers })
		assert.equal(result.status(), 200)
		return result.json()
	}
	assert.equal((await saved()).turns.length, 0)
	assert.equal(requests.length, 1)
	assert.equal(requests[0].message, prompt)
	assert.equal(requests[0].mode, 'read')
	assert.notEqual(requests[0].allow_delete, true)
	await expect(page.locator('body')).not.toContainText(marker)
	await expect(button('Restore earlier message')).toBeVisible()
	assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
	await page.screenshot({ path: join(evidence, 'pending-draft-review.png') })
	console.log(
		'PASS next draft editable during real creation, permissions locked, original 503 preserves both texts',
	)
	const history = page.getByRole('dialog', { name: 'History', exact: true })
	async function switchTo(chat) {
		await button('Conversation history').press('Enter')
		await history.locator(`a[href*="chat=${chat}"]`).press('Enter')
		await expect(page).toHaveURL(`${base}/ai?chat=${chat}`)
	}
	await switchTo(second)
	await expect(field).toHaveValue('')
	await expect(button('Restore earlier message')).toHaveCount(0)
	await switchTo(id)
	await expect(field).toHaveValue(next)

	await button('Restore earlier message').press('Enter')
	await expect(field).toHaveValue(prompt)
	await button('Send').click()
	await expect.poll(async () => (await saved()).turns.at(-1)?.status).toBe('running')
	await expect(field).toHaveValue(next)
	await field.fill(edited)
	receipt.resolve()
	await expect(page.getByText('Preparing the original survey scope.', { exact: true })).toBeVisible()
	await writeFile(mode, 'release-steer')
	await expect.poll(async () => (await saved()).turns.at(-1)?.status).toBe('completed')
	await expect(field).toHaveValue(edited)
	await expect(page.getByText(message)).toHaveCount(0)
	await expect(page.locator('body')).not.toContainText(marker)
	const rows = (await saved()).turns
	assert.equal(creates, 1)
	assert.equal(rows.length, 1)
	assert.equal(rows[0].request_id, requests[0].request_id)
	assert.equal(rows[0].result.configuration?.mode, 'read')
	assert.notEqual(rows[0].result.configuration?.allow_delete, true)
	assert.deepEqual(requests[1], requests[0])
	await page.screenshot({ path: join(evidence, 'pending-draft-recovered.png') })
	console.log(
		'PASS keyboard recovery keeps next draft and reconciles lost HTTP response without duplicate turns',
	)
	await switchTo(second)
	await field.fill(logoutEarlier)
	await button('Send').click()
	await expect.poll(() => requests.length).toBe(3)
	await field.fill(logoutNewer)
	blocked.resolve()
	await expect(button('Restore earlier message')).toBeVisible()
	await expect(field).toHaveValue(logoutNewer)
	await button('Conversation history').press('Enter')
	await button('Open Astering menu').click()
	const navigation = page.getByRole('dialog', { name: 'Navigation', exact: true })
	await navigation.locator('a[href="/drive"]').click()
	await expect(page).toHaveURL(base + '/drive')
	await button('Account and display').click()
	await page.getByRole('dialog').getByRole('button', { name: 'Sign out', exact: true }).click()
	await expect(form).toBeVisible()
	await form.fill(users[1].username)
	await page.locator('#password').fill(users[1].password)
	await page.locator('button[type=submit]').click()
	await expect(button('Account and display')).toBeVisible()
	await page.goto(base + '/ai')
	for (const text of [edited, logoutEarlier, logoutNewer]) {
		await expect(page.locator('body')).not.toContainText(text)
	}
	await expect(button('Restore earlier message')).toHaveCount(0)
	assert.ok(!(await field.count()) || (await field.inputValue()) === '')
	const otherHeaders = await login(context, users[1])
	assert.ok(
		[403, 404].includes((await context.request.get(`${chats}/${id}`, { headers: otherHeaders })).status()),
	)
	assert.deepEqual(issues, [])
	console.log(
		'PASS another conversation and another real account did not receive the draft or recovery state',
	)
} catch (error) {
	await page.screenshot({ path: join(evidence, 'pending-draft-failure.png') }).catch(() => {})
	throw error
} finally {
	create.resolve()
	receipt.resolve()
	blocked.resolve()
	await writeFile(mode, 'release-steer')
	await context.close()
	await browser.close()
}
