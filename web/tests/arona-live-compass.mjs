import assert from 'node:assert/strict'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { expect } from '@playwright/test'
import { api, base, browser, chats, english, evidence, login, sameOrigin, users } from './arona-flow-lab.mjs'

const title = 'New fixture compass entry'
const content = '<p>A verified observation from the isolated model.</p>'
const final = 'The compass entry is now in the open library.'
const mode = process.env.ARONA_PRIVATE_MODE
assert.ok(mode?.endsWith('/peer/mode'))

async function checkLibrary(width) {
	const context = await browser.newContext({
		baseURL: base, locale: 'en', viewport: { width, height: 900 }, serviceWorkers: 'block',
	})
	const outsider = await browser.newContext({ baseURL: base })
	const page = await context.newPage()
	const problems = []
	page.on('pageerror', (error) => problems.push(error.name))
	page.setDefaultTimeout(12000)
	await sameOrigin(context, problems)
	await english(page, users[0].uid)
	let release = 'release-compass'
	try {
		const headers = await login(context, users[0])
		const otherHeaders = await login(outsider, users[1])
		async function call(path, body) {
			const response = await context.request.fetch(path, { headers, method: body ? 'POST' : 'GET', data: body })
			assert.ok([200, 201].includes(response.status()), `${path} HTTP ${response.status()}`)
			return response.json()
		}
		const space = await call(api + '/compass/spaces', { title: `Fixture observation library ${width}` })
		const path = `/compass/spaces/${space.id}`
		const list = api + path + '/entries'
		const original = await call(list, { title: 'Existing fixture compass entry', kind: 'note', content: '<p>Baseline.</p>' })
		const conversation = await call(chats, { title: `New Compass entry ${width}` })
		const detail = `${chats}/${conversation.id}`
		const preferences = api + '/ai/preferences'
		await call(preferences, {
			revision: (await call(preferences)).revision,
			default_profile: 'custom-only-compass',
			profiles: [{ id: 'custom-only-compass', name: 'Write to the fixture library', options: {
				connection_id: 'arona-fixture', mode: 'write', approval: 'review', max_rounds: 6,
				max_operations: 8, timeout_seconds: 45,
				tool_modules: { notes: 'off', compass: 'write', project_tasks: 'off' },
			} }],
		})
		assert.ok([403, 404].includes((await outsider.request.get(api + path, { headers: otherHeaders })).status()))
		await page.goto(base + path, { waitUntil: 'domcontentloaded' })
		const existing = page.locator(`[data-entry="${original.id}"]`)
		const form = page.locator('input[autocomplete=username]')
		await form.or(existing).waitFor()
		if (await form.isVisible()) {
			await form.fill(users[0].username)
			await page.locator('#password').fill(users[0].password)
			await page.locator('button[type=submit]').click()
		}
		const libraryCount = page.locator('.results h2 .digits')
		await expect(existing).toBeVisible()
		await expect(libraryCount).toHaveText('1')
		const existingNode = await existing.elementHandle()
		let taskReads = 0
		let navigations = 0
		let stream = false
		page.on('request', (request) => {
			if (request.isNavigationRequest() && request.frame() === page.mainFrame()) navigations++
			if (request.method() === 'GET' && /\/api\/v2\/(tasks(?:\/|$)|projects\/\d+\/views\/)/.test(new URL(request.url()).pathname)) taskReads++
		})
		page.on('response', (response) => {
			if (response.url().startsWith(base + detail + '/events') && response.status() === 200 &&
				response.headers()['content-type']?.startsWith('text/event-stream')) stream = true
		})
		const open = page.getByRole('button', { name: 'Open Arona panel' })
		const dock = page.getByRole('dialog', { name: 'Arona panel', exact: true })
		const turn = async () => (await call(detail)).turns?.at(-1)
		await writeFile(mode, 'hold-compass')
		release = `release-compass-${space.id}`
		await open.click()
		await dock.getByRole('button', { name: 'Conversation history' }).click()
		await dock.locator(`.ar-entry a[href*="${conversation.id}"]`).click()
		await dock.locator('.ar-composer textarea').fill(`Create a fixture library entry in space ${space.id}.`)
		await dock.getByRole('button', { name: 'Send', exact: true }).click()
		await dock.getByRole('button', { name: 'Review changes', exact: true }).click()
		const review = page.getByRole('dialog', { name: 'Review changes', exact: true })
		await expect(review).toContainText('create_compass_entry')
		const pending = (await turn()).result.pending
		const args = { space_id: space.id, title, kind: 'note', content }
		assert.deepEqual(JSON.parse(await review.getByRole('textbox', { name: 'Arguments' }).inputValue()), args)
		assert.deepEqual(JSON.parse(pending.arguments), args)
		assert.equal((await call(list)).total, 1)
		await review.getByRole('button', { name: 'Approve', exact: true }).click()
		await expect(review).toHaveCount(0)
		await dock.getByRole('button', { name: 'Minimize', exact: true }).click()
		await expect(dock).toHaveCount(0)
		await expect(libraryCount).toHaveText('2')
		await expect(page.locator('[data-entry]').filter({ hasText: title })).toBeVisible()
		assert.ok(await existingNode.evaluate((node) => node.isConnected))
		const proof = (await turn()).result.operations.find((row) => row.id === pending.id)
		assert.equal(proof.verified, true)
		assert.equal(proof.status, 'succeeded')
		assert.equal((await turn()).status, 'running')
		const stored = await call(list)
		assert.equal(stored.total, 2)
		const created = stored.items.find((row) => row.title === title)
		assert.ok(created?.id)
		const entry = `/compass/entries/${created.id}`
		assert.ok([403, 404].includes((await outsider.request.get(api + entry, { headers: otherHeaders })).status()))
		await page.screenshot({ path: join(evidence, `compass-library-${width}.png`) })
		await writeFile(mode, release)
		await expect.poll(async () => (await turn()).status).toBe('completed')
		await open.click()
		await expect(dock.getByText(final, { exact: true })).toBeVisible()
		const receipt = dock.locator('[data-receipt="compass"]')
		await expect(receipt).toHaveCount(1)
		await expect(receipt.getByRole('link', { name: title })).toHaveAttribute('href', entry)
		assert.equal(taskReads, 0)
		assert.equal(navigations, 0)
		assert.equal(stream, true)
		assert.deepEqual(problems, [])
		console.log('PASS real Rust Compass review, stored entry, immediate library count and scoped reload', width)
	} catch (error) {
		await page.screenshot({ path: join(evidence, `compass-failure-${width}.png`) })
		throw error
	} finally {
		await writeFile(mode, release)
		await context.close()
		await outsider.close()
	}
}

try {
	for (const width of [1440, 390]) await checkLibrary(width)
} finally {
	await browser.close()
}
