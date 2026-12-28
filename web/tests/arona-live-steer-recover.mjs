import assert from 'node:assert/strict'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { expect } from '@playwright/test'
import { base, browser, chats, english, evidence, login, sameOrigin, users } from './arona-flow-lab.mjs'

const prompt = 'Start the steerable survey briefing.'
const privateCorrection = 'Keep this synthetic correction in the live page.'
const queuedCorrection = 'Keep this second synthetic correction out of browser storage.'
const mode = process.env.ARONA_PRIVATE_MODE
assert.ok(mode?.endsWith('/peer/mode'))

const context = await browser.newContext({
	baseURL: base,
	locale: 'en',
	viewport: { width: 390, height: 900 },
	serviceWorkers: 'block',
})
const page = await context.newPage()
page.setDefaultTimeout(12000)
const issues = []
page.on('pageerror', (error) => issues.push(error.name))
await sameOrigin(context, issues)
await english(page, users[0].uid)
try {
	const headers = await login(context, users[0])
	const created = await context.request.post(chats, {
		headers,
		data: { title: 'Private correction recovery' },
	})
	assert.equal(created.status(), 201)
	const chat = await created.json()
	const detail = `${chats}/${chat.id}`
	async function turn() {
		const response = await context.request.get(detail, { headers })
		assert.equal(response.status(), 200)
		return (await response.json()).turns?.at(-1)
	}
	const posts = []
	let failedVerification = 0
	let blockVerification = false
	await page.route(base + detail + '/steer', (route) => {
		posts.push(route.request().postDataJSON())
		return route.abort('failed')
	})
	await page.route(base + detail, (route) => {
		if (blockVerification && route.request().method() === 'GET') {
			failedVerification++
			return route.abort('failed')
		}
		return route.fallback()
	})
	await page.goto(base + '/ai?chat=' + chat.id, { waitUntil: 'domcontentloaded' })
	const form = page.locator('input[autocomplete=username]')
	const input = page.locator('.ar-composer textarea')
	await form.or(input).waitFor()
	if (await form.isVisible()) {
		await form.fill(users[0].username)
		await page.locator('#password').fill(users[0].password)
		await page.locator('button[type=submit]').click()
	}
	await input.fill(prompt)
	await page.getByRole('button', { name: 'Send', exact: true }).click()
	await expect(page.getByText('Preparing the original survey scope.', { exact: true })).toBeVisible()
	const original = await turn()
	assert.equal(original.status, 'running')
	const send = async (message) => {
		await input.fill(message)
		await page.getByRole('button', { name: 'Steer', exact: true }).click()
	}
	const queue = page.getByRole('region', { name: 'Unconfirmed instructions' })
	const restore = queue.getByRole('button', { name: 'Copy to draft', exact: true })
	await send(privateCorrection)
	await expect(queue).toContainText('No receipt. Retry with the same ID.')
	await send(queuedCorrection)
	await expect(queue.locator('strong')).toHaveText('2')
	await expect(restore).toHaveCount(0)
	assert.deepEqual(
		posts.map((post) => [post.message, post.turn_id]),
		[[privateCorrection, original.id]],
	)
	await page.getByRole('button', { name: 'Stop', exact: true }).click()
	await expect.poll(async () => (await turn()).status).toBe('stopped')
	await expect(restore).toHaveCount(2)
	assert.equal((await turn()).steering?.length ?? 0, 0)
	blockVerification = true
	await restore.first().click()
	await expect(
		page.getByText('Could not verify delivery. The instruction is still in the queue.'),
	).toBeVisible()
	assert.ok(failedVerification > 0)
	await expect(input).toHaveValue('')
	await expect(queue.locator('strong')).toHaveText('2')
	blockVerification = false
	await restore.first().click()
	await expect(input).toHaveValue(privateCorrection)
	await expect(input).toBeFocused()
	await expect(queue.locator('strong')).toHaveText('1')
	await expect(queue).toContainText(queuedCorrection)
	const stored = await page.evaluate(() => JSON.stringify([localStorage, sessionStorage]))
	for (const text of [privateCorrection, queuedCorrection]) assert.ok(!stored.includes(text))
	await page.screenshot({ path: join(evidence, 'steer-recovered-draft.png') })
	const cancelDialog = page.waitForEvent('dialog')
	const canceledReload = page.reload({ waitUntil: 'domcontentloaded' }).catch(() => undefined)
	const warning = await cancelDialog
	assert.equal(warning.type(), 'beforeunload')
	await warning.dismiss()
	assert.equal(await canceledReload, undefined)
	await expect(input).toHaveValue(privateCorrection)
	await expect(queue).toContainText(queuedCorrection)
	await input.fill('')
	await expect(queue.locator('strong')).toHaveText('1')
	const acceptDialog = page.waitForEvent('dialog')
	const acceptedReload = page.reload({ waitUntil: 'domcontentloaded' })
	const queuedWarning = await acceptDialog
	assert.equal(queuedWarning.type(), 'beforeunload')
	await queuedWarning.accept()
	assert.equal((await acceptedReload).status(), 200)
	await expect(input).toHaveValue('')
	await expect(queue).toHaveCount(0)
	assert.equal(posts.length, 1)
	assert.equal((await turn()).steering?.length ?? 0, 0)
	assert.deepEqual(issues, [])
	console.log(
		'PASS actual Rust stop, failed authority check, private manual recovery, canceled reload, and confirmed queue disposal',
	)
} catch (error) {
	await page.screenshot({ path: join(evidence, 'steer-recovery-failure.png') })
	throw error
} finally {
	await writeFile(mode, 'release-steer')
	await context.close()
	await browser.close()
}
