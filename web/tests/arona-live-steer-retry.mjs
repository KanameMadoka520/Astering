import assert from 'node:assert/strict'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { expect as baseExpect } from '@playwright/test'
import { base, browser, chats, engine, english, evidence, login, sameOrigin, users } from './arona-flow-lab.mjs'

const expect = baseExpect.configure({ timeout: 12_000 })
const width = engine === 'webkit' ? 320 : 390
const context = await browser.newContext({
	baseURL: base, locale: 'en', viewport: { width, height: 844 },
	isMobile: true, hasTouch: true, serviceWorkers: 'block',
})
const page = await context.newPage()
const mode = process.env.ARONA_PRIVATE_MODE
const start = 'Start the steerable survey briefing.'
const first = 'Use the north trail for the survey.'
const later = 'Keep the original timing and budget.'
const draft = 'Keep this third correction as its own unsent draft.'
const issues = []
const attempts = []
const confirmed = []
const release = [Promise.withResolvers(), Promise.withResolvers()]
assert.ok(mode?.endsWith('/peer/mode'))
page.setDefaultTimeout(13_000)
page.on('pageerror', (error) => issues.push(error.name))
const input = page.locator('.ar-composer textarea')
const button = (name) => page.getByRole('button', { name, exact: true })
const queue = page.getByRole('region', { name: 'Unconfirmed instructions' })
const retry = queue.locator('[data-steer-retry]')
const saved = page.locator('.ar-steer')

try {
	await sameOrigin(context, issues)
	await english(page, users[0].uid)
	const headers = await login(context, users[0])
	const created = await context.request.post(chats, { headers, data: { title: 'Retry two survey additions' } })
	assert.equal(created.status(), 201)
	const { id } = await created.json()
	const detail = `${chats}/${id}`
	const steer = base + detail + '/steer'
	const record = async () => {
		const response = await context.request.get(detail, { headers })
		assert.equal(response.status(), 200)
		return response.json()
	}
	const turn = async () => (await record()).turns[0]
	page.on('response', (response) => {
		if (response.url() === steer && response.status() === 201)
			confirmed.push(response.request().postDataJSON().request_id)
	})
	await page.route(steer, async (route) => {
		const body = route.request().postDataJSON()
		const previous = attempts.some(({ request_id }) => request_id === body.request_id)
		attempts.push(body)
		if (previous) return route.continue()
		const index = release[body.message === first ? 0 : 1]
		await index.promise
		await route.abort('failed').catch(() => {})
	})
	await writeFile(mode, 'hold-steer-retry')
	await page.goto(base + '/ai?chat=' + id, { waitUntil: 'domcontentloaded' })
	const username = page.locator('input[autocomplete=username]')
	await username.or(input).first().waitFor()
	if (await username.isVisible()) {
		await username.fill(users[0].username)
		await page.locator('#password').fill(users[0].password)
		await page.locator('button[type=submit]').click()
	}
	await input.fill(start)
	await button('Send').click()
	await expect(page.getByText('Preparing the original survey scope.', { exact: true })).toBeVisible()
	const original = await turn()
	assert.equal(original.status, 'running')

	await input.fill(first)
	await button('Steer').click()
	await expect.poll(() => attempts.length).toBe(1)
	await input.fill(later)
	await button('Steer').click()
	await expect(queue.locator('strong')).toHaveText('2')
	await input.fill(draft)
	assert.equal(attempts.length, 1)
	release[0].resolve()
	await expect(retry).toHaveCount(1)
	await expect(queue).toContainText('No receipt. Retry with the same ID.')
	assert.deepEqual((await turn()).steering ?? [], [])
	await expect(input).toHaveValue(draft)
	await expect(saved).toHaveCount(0)
	await page.screenshot({ path: join(evidence, 'steer-retry-first-blocked.png') })

	await retry.click()
	await expect.poll(() => attempts.length).toBe(3)
	await expect(saved).toHaveCount(1)
	await expect(saved).toContainText(first)
	await expect(queue).toContainText(later)
	await expect(input).toHaveValue(draft)
	assert.deepEqual(confirmed, [attempts[0].request_id])
	assert.deepEqual(attempts[1], attempts[0])
	assert.notEqual(attempts[2].request_id, attempts[0].request_id)
	release[1].resolve()
	await expect(retry).toHaveCount(1)
	await expect(queue).toContainText('No receipt. Retry with the same ID.')
	assert.deepEqual((await turn()).steering.map(({ request_id }) => request_id), [attempts[0].request_id])
	await expect(input).toHaveValue(draft)
	await page.screenshot({ path: join(evidence, 'steer-retry-second-blocked.png') })

	await retry.click()
	await expect(queue).toHaveCount(0)
	await expect(saved).toHaveCount(2)
	await expect(input).toHaveValue(draft)
	assert.equal(attempts.length, 4)
	assert.deepEqual(attempts[3], attempts[2])
	assert.deepEqual(attempts.map(({ message }) => message), [first, first, later, later])
	assert.deepEqual(confirmed, [attempts[0].request_id, attempts[2].request_id])
	const accepted = (await turn()).steering
	assert.ok(attempts.every(({ turn_id }) => turn_id === original.id))
	assert.deepEqual(accepted.map(({ request_id, message, status }) => [request_id, message, status]),
		[attempts[0], attempts[2]].map(({ request_id, message }) => [request_id, message, 'pending']))
	assert.ok(!(await page.evaluate((wording) => [localStorage, sessionStorage].some((storage) =>
		Object.values(storage).some((value) => wording.some((snippet) => value.includes(snippet)))), [first, later, draft])))
	await writeFile(mode, 'release-steer')
	await expect(page.getByText('The final survey keeps the timing and budget and uses the north trail.', { exact: true })).toBeVisible()
	const history = await record()
	assert.deepEqual(history.turns.map(({ id }) => id), [original.id])
	assert.deepEqual(history.turns[0].steering.map(({ request_id, status }) => [request_id, status]),
		accepted.map(({ request_id }) => [request_id, 'applied']))
	await expect(input).toHaveValue(draft)
	assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true)
	assert.deepEqual(issues, [])
	console.log('PASS two pre-server steering failures retry once under the original IDs in order, preserving the newer draft', engine, width)
} catch (error) {
	await page.screenshot({ path: join(evidence, 'steer-retry-failure.png') }).catch(() => {})
	throw error
} finally {
	for (const gate of release) gate.resolve()
	await writeFile(mode, 'release-steer')
	await browser.close()
}
