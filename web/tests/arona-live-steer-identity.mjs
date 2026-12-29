import assert from 'node:assert/strict'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { expect as baseExpect } from '@playwright/test'
import { base, browser, chats, engine, english, evidence, login, sameOrigin, users } from './arona-flow-lab.mjs'

const expect = baseExpect.configure({ timeout: 12_000 })
const mobile = engine === 'webkit'
const context = await browser.newContext({
	baseURL: base, locale: 'en', viewport: { width: mobile ? 320 : 1440, height: 900 },
	isMobile: mobile, hasTouch: mobile, serviceWorkers: 'block',
})
const verifier = await browser.newContext({ baseURL: base })
const page = await context.newPage()
const mode = process.env.ARONA_PRIVATE_MODE
assert.ok(mode?.endsWith('/peer/mode'))
const phases = []
const issues = []
page.on('pageerror', (error) => issues.push(error.name))
const start = 'Start the steerable survey briefing.'
const first = 'Use the north trail for the survey.'
const second = 'Keep the original timing and budget.'
const privateInstruction = 'Private draft in the adjacent conversation.'
const ownerDraft = 'Owner draft after three attempted instructions.'
const otherDraft = 'Second account draft stays with its own conversation.'
const releaseResponse = Promise.withResolvers()
const receipt = Promise.withResolvers()
const blockUnsent = Promise.withResolvers()
const input = page.locator('.ar-composer textarea')
const form = page.locator('input[autocomplete=username]')
const history = page.getByRole('dialog', { name: 'History', exact: true })
const directory = page.getByRole('complementary', { name: 'Conversations', exact: true })
const queue = page.getByRole('region', { name: 'Unconfirmed instructions' })
const rows = page.locator('.ar-steer')
const button = (parent, name) => parent.getByRole('button', { name, exact: true })

async function signIn(user) {
	await form.fill(user.username)
	await page.locator('#password').fill(user.password)
	await page.locator('button[type=submit]').click()
	await expect(form).toBeHidden()
}

async function changeUser(user) {
	if (mobile) {
		await button(page, 'Conversation history').click()
		await button(history, 'Open Astering menu').click()
	}
	const navigation = mobile ? page.getByRole('dialog', { name: 'Navigation' }) : page
	await navigation.getByRole('link', { name: 'Drive', exact: true }).click()
	await expect(page).toHaveURL(base + '/drive')
	await button(page, 'Account and display').click()
	await button(page.getByRole('dialog', { name: 'Account and display' }), 'Sign out').click()
	await expect(form).toBeVisible()
	await signIn(user)
	assert.equal(await page.evaluate(() => window.aronaSteerIdentityDocument), true)
}

async function showDirectory() {
	if (mobile) await button(page, 'Conversation history').click()
	await expect(directory).toBeVisible()
}

async function create(headers, title) {
	const response = await context.request.post(chats, { headers, data: { title } })
	assert.equal(response.status(), 201)
	return (await response.json()).id
}

try {
	await writeFile(mode, 'hold-steer-identity')
	await sameOrigin(context, issues)
	for (const user of users) await english(page, user.uid)
	const other = await login(context, users[1])
	const owner = await login(context, users[0])
	const ownerCheck = await login(verifier, users[0])
	const original = await create(owner, 'Original account running survey')
	const independent = await create(other, 'Independent account conversation')
	const path = `${chats}/${original}`
	const steer = path + '/steer'
	const attempts = []
	const turn = async () => {
		const response = await verifier.request.get(path, { headers: ownerCheck })
		assert.equal(response.status(), 200)
		return (await response.json()).turns[0]
	}
	await page.route(base + steer, async (route) => {
		const body = route.request().postDataJSON()
		attempts.push(body)
		if (body.message === privateInstruction) {
			await blockUnsent.promise
			return route.abort('failed').catch(() => {})
		}
		if (body.message !== second) return route.continue()
		const response = await route.fetch()
		assert.equal(response.status(), 201)
		receipt.resolve(body.request_id)
		await releaseResponse.promise
		await route.fulfill({ response }).catch(() => {})
	})

	await page.goto(base + '/ai?chat=' + original, { waitUntil: 'domcontentloaded' })
	await form.or(input).first().waitFor()
	if (await form.isVisible()) await signIn(users[0])
	await page.evaluate(() => { window.aronaSteerIdentityDocument = true })
	await input.fill(start)
	await button(page, 'Send').click()
	await expect(page.getByText('Preparing the original survey scope.', { exact: true })).toBeVisible()
	const running = await turn()
	assert.equal(running.status, 'running')

	phases.push('only two instructions are persisted before the account changes')
	for (const wording of [first, second, privateInstruction]) {
		await input.fill(wording)
		await button(page, 'Steer').click()
	}
	await input.fill(ownerDraft)
	await expect.poll(async () => (await turn())?.steering?.length).toBe(2)
	const genuine = await receipt.promise
	const accepted = (await turn()).steering
	assert.deepEqual(accepted.map((item) => item.message), [first, second])
	assert.equal(accepted[1].request_id, genuine)
	await expect(queue).toContainText(privateInstruction)
	await expect(input).toHaveValue(ownerDraft)

	phases.push('switch identity while both the confirmed response and local work are pending')
	await changeUser(users[1])
	await page.goBack()
	await showDirectory()
	await expect(directory).not.toContainText('Original account running survey')
	await directory.locator(`a[href*="chat=${independent}"]`).click()
	await expect(page).toHaveURL(base + '/ai?chat=' + independent)
	await input.fill(otherDraft)
	assert.ok([403, 404].includes((await context.request.get(path, { headers: other })).status()))
	const unauthorized = await context.request.post(steer, {
		headers: other, data: { turn_id: running.id, request_id: genuine, message: second },
	})
	assert.ok([403, 404].includes(unauthorized.status()))
	assert.equal((await context.request.get(path, { headers: owner })).status(), 401)
	releaseResponse.resolve()
	blockUnsent.resolve()
	await writeFile(mode, 'release-steer')
	await expect.poll(async () => (await turn())?.status).toBe('interrupted')
	await expect(rows).toHaveCount(0)
	await expect(queue).toHaveCount(0)
	await expect(input).toHaveValue(otherDraft)
	await expect(page.getByText(first, { exact: true })).toHaveCount(0)
	await page.screenshot({ path: join(evidence, 'steer-second-account.png') })

	phases.push('return to the original account and read only confirmed instructions')
	await changeUser(users[0])
	await page.goBack()
	await showDirectory()
	await directory.locator(`a[href*="chat=${original}"]`).click()
	await expect(rows).toHaveCount(2)
	await expect(rows.nth(0)).toContainText(first)
	await expect(rows.nth(1)).toContainText(second)
	await expect(queue).toHaveCount(0)
	await expect(input).toHaveValue('')
	await button(page, 'Retry').click()
	await expect(page.getByText('The final survey keeps the timing and budget and uses the north trail.', { exact: true })).toBeVisible()
	const finished = await turn()
	assert.equal(finished.status, 'completed')
	assert.equal(finished.id, running.id)
	assert.deepEqual(finished.steering.map(({ request_id, status }) => [request_id, status]),
		accepted.map(({ request_id }) => [request_id, 'applied']))
	assert.ok(attempts.every(({ turn_id }) => turn_id === running.id))
	assert.deepEqual(attempts.filter(({ message }) => [first, second].includes(message)).map(({ message }) => message),
		[first, second])
	assert.ok(attempts.filter(({ message }) => message === privateInstruction).length <= 1)
	assert.equal(await page.evaluate((wording) => [localStorage, sessionStorage].some((storage) =>
		Object.values(storage).some((value) => wording.some((snippet) => value.includes(snippet)))),
		[privateInstruction, ownerDraft, otherDraft]), false)
	assert.deepEqual(issues, [])
	await page.screenshot({ path: join(evidence, 'steer-owner-confirmed.png') })
	console.log('PASS a late genuine steering receipt stays with its original account and the local queue is not replayed', engine)
} catch (error) {
	console.log('Steering identity phases:', phases)
	await page.screenshot({ path: join(evidence, 'steer-identity-failure.png') }).catch(() => {})
	throw error
} finally {
	releaseResponse.resolve()
	blockUnsent.resolve()
	await writeFile(mode, 'release-steer')
	await context.close()
	await verifier.close()
	await browser.close()
}
