import { base, api, account, browser, project, errors, folder, engine } from './ui-parity-context.mjs'
import { expect } from '@playwright/test'
import assert from 'node:assert/strict'

const button = (p, name) => p.getByRole('button', { name, exact: true })

async function task(actor, width) {
	const result = await actor.ctx.request.post(api + '/projects/' + project + '/tasks', {
		headers: actor.headers,
		data: { title: 'Attachment transfer fixture ' + width },
	})
	assert.equal(result.status(), 201)
	return '/tasks/' + (await result.json()).id
}

function file(name, size) {
	return { name, mimeType: 'text/plain', buffer: Buffer.alloc(size, 'a') }
}

async function choose(p, files) {
	const chosen = p.waitForEvent('filechooser')
	await button(p.locator('dialog.detail'), 'Upload').click()
	await (await chosen).setFiles(files)
	const status = p.getByRole('dialog', { name: 'Upload task attachments' })
	await button(status, 'Start upload').click()
	return status
}

async function read(actor, path) {
	const result = await actor.ctx.request.get(api + path, { headers: actor.headers })
	assert.equal(result.status(), 200)
	return (await result.json()).attachments ?? []
}

async function progress(actor, width) {
	const { p } = actor
	const path = await task(actor, width)
	await p.goto(base + path)
	const cdp = await actor.ctx.newCDPSession(p)
	await cdp.send('Network.enable')
	await cdp.send('Network.emulateNetworkConditions', {
		offline: false,
		latency: 15,
		uploadThroughput: 36 * 1024,
		downloadThroughput: 4 * 1024 * 1024,
	})
	const data = file('measured-transfer.txt', 256 * 1024)
	const modal = await choose(p, data)
	const status = modal.locator('.progress')
	await expect
		.poll(() => status.locator('progress').evaluate((node) => node.value > 0 && node.value < node.max))
		.toBe(true)
	const speed = status.locator('p').last()
	await expect(speed).toContainText(/\d+%.*\d.*\/s/)
	await speed.scrollIntoViewIfNeeded()
	assert.ok(
		await speed.evaluate((node) => {
			const box = node.getBoundingClientRect()
			return node.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2))
		}),
	)
	await p.screenshot({ path: folder + '/transfer-' + width + '.png' })
	await expect(modal.getByRole('status')).toContainText('Uploaded 1 / 1', { timeout: 25000 })
	await cdp.send('Network.disable')
	await cdp.detach()
	await button(modal, 'Done').click()
	await p.reload()
	await expect(p.locator('dialog.detail .files')).toContainText(data.name)
	assert.ok(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
	const files = await read(actor, path)
	assert.equal(files.length, 1)
	assert.equal(files[0].file.size, data.buffer.length)
	console.log('PASS', engine, width, 'live partial progress and speed visible, file persisted after reload')
}

async function retry(actor) {
	const { p } = actor
	const path = await task(actor, 1366)
	const upload = api + path + '/attachments'
	await p.goto(base + path)
	await p.route(
		upload,
		(route) => route.fulfill({ status: 413, json: { title: 'Isolated rejection', status: 413 } }),
		{ times: 1 },
	)
	const failed = await choose(p, file('known-refusal.txt', 1024))
	await expect(failed.getByRole('status')).toContainText('Uploaded 0 / 1')
	assert.equal((await read(actor, path)).length, 0)
	await button(failed, 'Retry files not uploaded').click()
	await expect(failed.getByRole('status')).toContainText('Uploaded 1 / 1')
	await button(failed, 'Done').click()
	await p.route(
		upload,
		async (route) => {
			const real = await route.fetch()
			assert.equal(real.status(), 201)
			await route.abort()
		},
		{ times: 1 },
	)
	const lost = await choose(p, file('lost-receipt.txt', 1024))
	await expect(lost.getByRole('status')).toHaveText('Confirmed uploads 0 / 1')
	await expect(lost.getByText('No reliable receipt. Refresh and check before retrying.', { exact: true })).toBeVisible()
	await expect(button(lost, 'Retry files not uploaded')).toHaveCount(0)
	await button(lost, 'Done').click()
	await expect(p.locator('dialog.detail .files')).toContainText('lost-receipt.txt')
	assert.deepEqual((await read(actor, path)).map(({ file: stored }) => stored.name).sort(), [
		'known-refusal.txt',
		'lost-receipt.txt',
	])
	console.log(
		'PASS',
		engine,
		'definite rejection retried, real stored file with lost receipt did not upload twice',
	)
}

try {
	const writer = await account(1280, 'mapper', 910)
	const phone = await account(390, 'mapper', 910)
	await progress(writer, 1280)
	await progress(phone, 390)
	await retry(writer)
	assert.deepEqual(errors, [])
} finally {
	await browser.close()
}
