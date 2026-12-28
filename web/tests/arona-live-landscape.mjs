import assert from 'node:assert/strict'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { expect } from '@playwright/test'
import { base, browser, chats, engine, english, evidence, login, sameOrigin, users } from './arona-flow-lab.mjs'

const portrait = process.env.ARONA_PORTRAIT_OVERLAYS === '1'
const context = await browser.newContext({
	baseURL: base,
	viewport: portrait ? { width: 390, height: 844 } : { width: 768, height: 390 },
	isMobile: portrait && engine !== 'firefox',
	hasTouch: portrait,
	serviceWorkers: 'block',
})
const outsider = await browser.newContext({ baseURL: base })
const viewer = await context.newPage()
const issues = []
const receipts = []
const mode = process.env.ARONA_PRIVATE_MODE
const viewersDraft = 'This separate tab has a local draft ready to continue.'
const privateMarker = 'Fixture-private-marker-1972'
const text = (page) => page.locator('.ar-composer textarea')
const image = Buffer.from(
	'iVBORw0KGgoAAAANSUhEUgAAACAAAAAgCAIAAAD8GO2jAAAAKklEQVR4nGOQqV5GU8QwasGoBaMWjFowasGoBaMWjFowasGoBaMWDBULAOZ69D1JDQfDAAAAAElFTkSuQmCC',
	'base64',
)

// Headless Chromium marks both tabs visible. Toggle only the document lifecycle
// that a native tab switch would expose. Requests and modal rendering stay real.
async function markVisibility(page, next) {
	await page.evaluate((next) => {
		Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => next })
		document.dispatchEvent(new Event('visibilitychange', { bubbles: true }))
	}, next)
}

async function goto(page, id) {
	await english(page, users[0].uid)
	await page.goto(`${base}/ai?chat=${id}`)
	const auth = page.locator('input[autocomplete=username]')
	await auth.or(text(page)).first().waitFor()
	if (await auth.isVisible()) {
		await auth.fill(users[0].username)
		await page.locator('#password').fill(users[0].password)
		await page.locator('button[type=submit]').click()
	}
	await expect(text(page)).toBeVisible()
}

try {
	viewer.setDefaultTimeout(11000)
	await sameOrigin(context, issues)
	await sameOrigin(outsider, issues)
	context.on('page', (page) => page.on('pageerror', (error) => issues.push(error.name)))
	viewer.on('pageerror', (error) => issues.push(error.name))
	const headers = await login(context, users[0])
	const otherHeaders = await login(outsider, users[1])
	const create = await context.request.post(chats, { headers, data: { title: 'Landscape route survey' } })
	assert.equal(create.status(), 201)
	const { id } = await create.json()
	const path = `${chats}/${id}`

	async function record() {
		const response = await context.request.get(path, { headers })
		assert.equal(response.status(), 200)
		return response.json()
	}
	context.on('request', (request) => {
		if (request.method() === 'POST' && request.url() === base + path + '/read')
			receipts.push(request.postDataJSON().through_reply_id)
	})
	let streams = 0
	viewer.on('response', (response) => {
		if (
			response.url() === base + path + '/events' &&
			response.headers()['content-type']?.startsWith('text/event-stream')
		)
			streams++
	})
	await goto(viewer, id)
	await text(viewer).fill(viewersDraft)
	let retainedInput = await text(viewer).elementHandle()
	const reader = viewer.locator('.ar-viewport')
	const latestMarker = (suffix) => viewer.locator('.ar-viewport').getByText(suffix, { exact: true })
	const manager = viewer.locator('.ar-modal[open]').filter({ has: viewer.locator('#ar-modal-title') })
	const manage = () => viewer.getByRole('button', { name: 'Manage conversation' }).click()
	const dialogs = [
		[
			'profile',
			async () => {
				await viewer.getByRole('button', { name: 'Choose profile and model' }).click()
				await expect(viewer.getByRole('dialog', { name: 'Profile and model' })).toBeVisible()
			},
		],
		[
			'drive',
			async () => {
				await viewer.getByRole('button', { name: 'Attach', exact: true }).click()
				await viewer.getByRole('menuitem', { name: 'Choose from Drive' }).click()
				await expect(viewer.getByRole('dialog', { name: 'Choose from Drive' })).toBeVisible()
			},
		],
		[
			'rename',
			async () => {
				await manage()
				await manager.getByRole('button', { name: 'Rename', exact: true }).click()
				await expect(manager.getByRole('textbox', { name: 'Title' })).toHaveValue('Landscape route survey')
			},
		],
		[
			'export',
			async () => {
				await manage()
				await manager.getByRole('button', { name: 'Export', exact: true }).click()
				await expect(manager.getByRole('button', { name: 'Print or save as PDF' })).toBeVisible()
			},
		],
		[
			'image',
			async () => {
				const attached = reader.locator('.ar-file').filter({ hasText: 'landscape.png' })
				await attached.scrollIntoViewIfNeeded()
				await attached.getByRole('button', { name: 'Preview image' }).click()
				await expect(viewer.getByRole('dialog', { name: 'landscape.png' })).toBeVisible()
			},
		],
	]
	if (portrait) dialogs.push(['floating', async () => {
		await viewer.getByRole('button', { name: 'Conversation history', exact: true }).tap()
		await viewer.getByRole('dialog', { name: 'History', exact: true })
			.getByRole('button', { name: 'Open Astering menu', exact: true }).tap()
		await viewer.getByRole('dialog', { name: 'Navigation', exact: true })
			.getByRole('link', { name: 'Drive', exact: true }).tap()
		await expect(viewer).toHaveURL(base + '/drive')
		await viewer.getByRole('button', { name: 'Open Arona panel', exact: true }).tap()
		const floating = viewer.getByRole('dialog', { name: 'Arona panel', exact: true })
		await expect(text(floating)).toHaveValue(viewersDraft)
		await retainedInput.dispose()
		retainedInput = await text(floating).elementHandle()
		await floating.getByRole('button', { name: 'Attach', exact: true }).tap()
		await floating.getByRole('menuitem', { name: 'Choose from Drive', exact: true }).tap()
		await expect(viewer.getByRole('dialog', { name: 'Choose from Drive', exact: true })).toBeVisible()
		await viewer.evaluate(() => {
			Object.defineProperties(visualViewport, {
				height: { configurable: true, value: 420 },
				offsetTop: { configurable: true, value: 18 },
			})
			visualViewport.dispatchEvent(new Event('resize'))
		})
		await expect.poll(async () => Math.round((await floating.boundingBox()).height)).toBe(420)
	}])
	for (const [screen, open] of dialogs) {
		await writeFile(mode, 'hold-' + screen)
		await open()
		if (screen === 'export') {
			const uploaded = await context.request.post(`${path}/attachments`, {
				headers,
				multipart: { file: { name: 'landscape.png', mimeType: 'image/png', buffer: image } },
			})
			assert.equal(uploaded.status(), 201)
		}
		const sender = await context.newPage()
		await sender.bringToFront()
		await markVisibility(viewer, 'hidden')
		try {
			await goto(sender, id)
			await text(sender).fill(`Deliver fixture landscape reply ${screen}.`)
			await sender.getByRole('button', { name: 'Send', exact: true }).click()
			await expect(sender.getByText(`Landscape ${screen} response started.`, { exact: true })).toBeVisible()
		} finally {
			await sender.close()
		}
		await viewer.bringToFront()
		await markVisibility(viewer, 'visible')
		await expect(latestMarker(`Landscape ${screen} response started.`)).toBeVisible()
		const earlier = receipts.length
		console.log('PASS observed the ' + screen + ' run after returning to the active tab')
		await writeFile(mode, 'finish-' + screen)
		await expect.poll(async () => (await record()).turns.at(-1)?.status).toBe('completed')
		const state = await record()
		assert.equal(state.unread, true)
		assert.ok(state.latest_reply_id)
		assert.ok(!JSON.stringify(state).includes(privateMarker))
		const marker = latestMarker(`Landscape ${screen} response finished.`)
		await expect(marker).toHaveCount(1)
		await reader.evaluate((node) => (node.scrollTop = node.scrollHeight))
		await expect(marker).toBeInViewport()
		await expect(viewer.locator('dialog[open]')).toHaveCount(1)
		if (portrait) await viewer.screenshot({ path: join(evidence, 'unread-behind-' + screen + '.png') })
		// The complete reply is geometrically visible for longer than the 800 ms
		// reading threshold, but the modal still owns the screen.
		await viewer.waitForTimeout(1000)
		assert.equal((await record()).unread, true)
		assert.equal(receipts.length, earlier)
		assert.ok(
			[403, 404].includes(
				(
					await outsider.request.post(`${path}/read`, {
						headers: otherHeaders,
						data: { through_reply_id: state.latest_reply_id },
					})
				).status(),
			),
		)
		await viewer.keyboard.press('Escape')
		await expect(viewer.locator('dialog[open]')).toHaveCount(0)
		await reader.evaluate((node) => (node.scrollTop = node.scrollHeight))
		await expect.poll(async () => (await record()).unread).toBe(false)
		assert.deepEqual(receipts.slice(earlier), [state.latest_reply_id])
		await expect(text(viewer)).toHaveValue(viewersDraft)
		assert.ok(await text(viewer).evaluate((node, before) => node === before, retainedInput))
		if (screen === 'profile') {
			assert.ok(state.turns[0].result.reply.length > 15000)
			await expect(viewer.locator('.ar-bar')).toHaveCount(1)
			const dimensions = async (item) => (await item.boundingBox()).height
			assert.ok((await dimensions(viewer.locator('.ar-bar'))) <= 64)
			assert.ok((await dimensions(viewer.locator('.ar-composer'))) <= 136)
			assert.ok((await dimensions(reader)) > 190)
			assert.ok(await viewer.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
			await viewer.screenshot({ path: join(evidence, 'landscape-reader.png') })
		}
		if (screen === 'floating') await expect(viewer).toHaveURL(base + '/drive')
		console.log('PASS withheld a real unread receipt under the ' + screen + ' dialog')
	}
	assert.equal(receipts.length, dialogs.length)
	assert.equal(new Set(receipts).size, dialogs.length)
	assert.ok(streams > 0)
	assert.deepEqual(issues, [])
	await expect(viewer.locator('body')).not.toContainText(privateMarker)
} catch (error) {
	await viewer.screenshot({ path: join(evidence, 'landscape-failure.png') }).catch(() => {})
	throw error
} finally {
	await writeFile(mode, 'release-all')
	await outsider.close()
	await context.close()
	await browser.close()
}
