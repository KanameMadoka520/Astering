import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { expect } from '@playwright/test'
import {
	base,
	browser,
	chats,
	english,
	evidence,
	login,
	model,
	sameOrigin,
	users,
} from './arona-flow-lab.mjs'

const started = '2026-12-27T12:00:00Z'
const accepted = 'An accepted fixture correction.'
const refused = 'A refused private correction.'
const unsent = 'A local only unconfirmed correction.'

async function journey(width, user, otherUser) {
	const context = await browser.newContext({
		baseURL: base,
		viewport: { width, height: 900 },
		locale: 'en',
		serviceWorkers: 'block',
	})
	const outsider = await browser.newContext({ baseURL: base })
	const page = await context.newPage()
	page.setDefaultTimeout(9000)
	const issues = []
	page.on('pageerror', (error) => issues.push(error.name))
	await sameOrigin(context, issues)
	await english(page, user.uid)
	let release = () => {}
	let finish = () => {}
	const firstAttempt = new Promise((resolve) => (release = resolve))
	const streamEnd = new Promise((resolve) => (finish = resolve))
	try {
		const headers = await login(context, user)
		const otherHeaders = await login(outsider, otherUser)
		await model(context, headers)
		const create = async (title) => {
			const response = await context.request.post(chats, { headers, data: { title } })
			assert.equal(response.status(), 201)
			return response.json()
		}
		const first = await create('Original fixture run')
		const other = await create('Another fixture conversation')
		const path = chats + '/' + first.id
		const turn = {
			id: randomUUID(),
			execution_id: randomUUID(),
			status: 'running',
			prompt: 'Start a fixture run.',
			started,
			steering: [],
		}
		const record = { ...first, unread: false, turns: [] }
		const stopped = { turn_id: turn.id, request_id: randomUUID(), message: refused }
		assert.equal((await context.request.post(path + '/steer', { headers, data: stopped })).status(), 409)
		assert.ok(
			[403, 404].includes(
				(
					await outsider.request.post(path + '/steer', {
						headers: otherHeaders,
						data: stopped,
					})
				).status(),
			),
		)

		const calls = []
		let dropRead = false
		let starts = 0
		let stops = 0
		await page.route(base + path, (route) => {
			if (dropRead) {
				dropRead = false
				return route.fulfill({ status: 503 })
			}
			return route.fulfill({ json: record })
		})
		await page.route(base + path + '/messages', (route) => {
			starts++
			record.turns.push(turn)
			return route.fulfill({ status: 201, json: record })
		})
		await page.route(base + path + '/stop', (route) => {
			stops++
			assert.deepEqual(JSON.parse(route.request().headers()['x-astering-stop-target']), {
				running: { id: turn.id, execution: turn.execution_id },
			})
			turn.status = 'completed'
			delete turn.execution_id
			turn.result = { reply: 'The fixture run finished.' }
			finish()
			return route.fulfill({ status: 204 })
		})
		await page.route(base + path + '/events', async (route) => {
			await streamEnd
			await route
				.fulfill({
					contentType: 'text/event-stream',
					body: 'event: activity\ndata: ' + JSON.stringify({ turn, compacting: false }) + '\n\n',
				})
				.catch(() => {})
		})
		await page.route(base + path + '/steer', async (route) => {
			const input = route.request().postDataJSON()
			assert.equal(input.turn_id, turn.id)
			calls.push(input)
			if (calls.length === 1) {
				await firstAttempt
				return route.fulfill({ status: 503 })
			}
			if (calls.length === 2) {
				assert.deepEqual(input, calls[0])
				turn.steering.push({
					id: randomUUID(),
					request_id: input.request_id,
					message: input.message,
					created: started,
					status: 'pending',
				})
				dropRead = true
				return route.abort()
			}
			if (calls.length === 3) {
				assert.deepEqual(input, calls[0])
				return route.fulfill({ status: 201, json: record })
			}
			return route.fulfill({ status: input.message === refused ? 409 : 503 })
		})
		await page.goto(base + '/ai?chat=' + first.id, { waitUntil: 'domcontentloaded' })
		const input = page.locator('.ar-composer textarea')
		const loginForm = page.locator('input[autocomplete=username]')
		const reinitialize = page.getByRole('button', { name: 'Reload this page' })
		await loginForm.or(input).or(reinitialize).waitFor({ timeout: 15000 })
		if (await reinitialize.isVisible()) {
			await reinitialize.click()
			await loginForm.or(input).waitFor({ timeout: 15000 })
			console.log('Fixture recovered an initial page asset failure before editing', width)
		}
		if (await loginForm.isVisible()) {
			await loginForm.fill(user.username)
			await page.locator('#password').fill(user.password)
			await page.locator('button[type=submit]').click()
		}
		const send = async (message, label = 'Steer') => {
			await input.fill(message)
			await page.getByRole('button', { name: label, exact: true }).click()
		}
		await send(turn.prompt, 'Send')
		await send(accepted)
		await expect.poll(() => calls.length).toBe(1)
		await send(refused)
		const queue = page.getByRole('region', { name: 'Unconfirmed instructions' })
		const retry = queue.locator('[data-steer-retry]')
		await expect(queue.locator('strong')).toHaveText('2')
		assert.equal(calls.length, 1)
		release()
		await expect(retry).toBeVisible()
		const find = async (id) => {
			if (width < 760) await page.getByRole('button', { name: 'Conversation history' }).click()
			await page.locator(`.ar-entry a[href*="${id}"]:visible`).click()
		}
		await find(other.id)
		await expect(queue).toHaveCount(0)
		await input.fill('A different in-memory conversation draft.')
		await find(first.id)
		await expect(queue.locator('strong')).toHaveText('2')
		await retry.click()
		await expect.poll(() => calls.length).toBe(2)
		await expect(retry).toBeVisible()
		await expect(queue).toContainText('No receipt. Retry with the same ID.')
		await expect(page.locator('.ar-steer')).toHaveCount(0)
		await retry.click()
		await expect.poll(() => calls.length).toBe(4)
		await expect(queue).toContainText('The run declined this instruction')
		await expect(page.locator('.ar-steer')).toHaveCount(1)
		await expect(page.locator('.ar-steer')).toContainText(accepted)
		assert.deepEqual(
			calls.map((item) => item.message),
			[accepted, accepted, accepted, refused],
		)
		assert.notEqual(calls[3].request_id, calls[0].request_id)
		await send(unsent)
		await expect(queue.locator('strong')).toHaveText('2')
		await page.getByRole('button', { name: 'Stop', exact: true }).click()
		await expect(queue).toContainText('Run ended. Not sent to another turn.')
		await queue.locator('[data-steer-restore]').first().click()
		await expect(input).toHaveValue(refused)
		await expect(queue.locator('strong')).toHaveText('1')
		await expect(queue).toContainText(unsent)
		await expect(queue).toContainText('Only accepted items survive reload.')
		assert.ok(!(await page.evaluate(() => JSON.stringify([localStorage, sessionStorage]))).includes(unsent))
		await page.screenshot({ path: join(evidence, `steering-${width}.png`) })
		page.once('dialog', (confirmation) => confirmation.accept())
		await page.reload({ waitUntil: 'domcontentloaded' })
		await expect(page.locator('.ar-steer')).toHaveCount(1)
		await expect(page.locator('.ar-steer')).toContainText(accepted)
		await expect(queue).toHaveCount(0)
		await expect(input).toHaveValue('')
		assert.equal(calls.length, 4)
		assert.equal(starts, 1)
		assert.equal(stops, 1)
		assert.equal(turn.steering.length, 1)
		await expect(page.getByText('The fixture run finished.', { exact: true })).toBeVisible()
		assert.deepEqual(issues, [])
		console.log('PASS steering FIFO, matching retry IDs, refusal recovery, and privacy across reload', width)
	} catch (error) {
		await page.screenshot({ path: join(evidence, `steering-failure-${width}.png`) })
		throw error
	} finally {
		release()
		finish()
		await context.close()
		await outsider.close()
	}
}

try {
	await journey(1440, users[0], users[2])
	await journey(390, users[1], users[2])
} finally {
	await browser.close()
}
