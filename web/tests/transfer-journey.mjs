// Compare the old and new transfer indicators against the same network conditions.
import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { readFile } from 'node:fs/promises'

export async function transferJourney({
	base,
	width,
	zh,
	legacy,
	expect,
	inside,
	context,
	page,
	shot,
	headers,
}) {
	const phrase = (en, cn) => (zh ? cn : en)
	const file = {
		name: 'private-network-fixture.bin',
		mimeType: 'application/octet-stream',
		buffer: randomBytes(96 * 1024),
	}
	const uploaded = await context.request.post(base + '/api/v2/drive/files', { headers, multipart: { file } })
	assert.ok(uploaded.ok(), 'file upload ' + uploaded.status())
	const { file_id: id } = await uploaded.json()
	assert.ok(Number.isSafeInteger(id) && id > 0)
	const list = /\/api\/v2\/drive\/files(?:\?|$)/
	const scope = legacy ? '.network-activity' : 'aside.network-scope'
	const detail = legacy ? '.activity-task' : 'ol li'
	const expand = legacy ? '.activity-toggle' : '.expand'
	const resource = legacy ? phrase('Drive list', '网盘列表') : phrase('Drive', '网盘目录')
	let release
	const waiting = new Promise((r) => (release = r))
	const defer = async (route) => {
		if (route.request().method() === 'GET') await waiting
		await route.continue().catch(() => {})
	}
	await page.route(list, defer)
	try {
		await page.goto(base + '/drive', { waitUntil: 'domcontentloaded' })
		const waitingUI = page.locator(scope)
		await expect(waitingUI.getByRole('status')).toContainText(resource)
		const toggle = waitingUI.locator(expand)
		await toggle.press('Enter')
		await expect(toggle).toHaveAttribute('aria-expanded', 'true')
		const rows = waitingUI.locator(detail).filter({ hasText: resource })
		await expect(rows).toHaveCount(1)
		await expect(rows).toContainText(phrase(/Waiting for (the )?server/, '等待服务器响应'))
		await expect(rows).toContainText(phrase(/\d+\s?s\b/, /\d+\s?秒/))
		await expect(waitingUI.locator('progress')).toHaveCount(0)
		await expect(waitingUI).not.toContainText(/KiB|MiB|%|private-network-fixture/)
		await inside(waitingUI, width, 'pending directory notice')
		const search = page.locator(legacy ? '.drive-search input' : '.drive-ui .search input[type=search]')
		const reachable = await search.evaluate((el) => {
			const rect = el.getBoundingClientRect()
			return document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2) === el
		})
		console.log('search under pending activity', legacy ? 'legacy' : 'candidate', width, reachable)
		if (!legacy || reachable) {
			if (width < 600) await search.tap({ timeout: 2700 })
			else await search.click({ timeout: 2700 })
			await expect(search).toBeFocused()
		}
		await search.fill('draft while waiting')
		await expect(search).toHaveValue('draft while waiting')
		await shot('list-wait')
		await search.fill('')
		release()
		const fileCard = page.locator(legacy ? '.drive-card' : 'button[data-file="' + id + '"]')
		await expect(fileCard).toHaveCount(1)
		await expect(waitingUI).toHaveCount(0)
		await page.unroute(list, defer)
		const title = phrase('Details and usages', '详情与使用位置')
		if (legacy) await fileCard.getByRole('button', { name: title, exact: true }).click()
		else await fileCard.click()
		const dialog = legacy ? page.getByRole('dialog', { name: title }) : page.locator('dialog[open]').last()
		if (legacy) await expect(dialog.locator('.drive-usages-section')).toBeVisible()
		const name = legacy ? phrase('Download original', '下载原文件') : phrase('Download', '下载文件')
		const download = dialog.getByRole('button', { name, exact: true })
		await expect(download).toBeEnabled()
		const cdp = await context.newCDPSession(page)
		const normal = { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1 }
		try {
			await cdp.send('Network.enable')
			await cdp.send('Network.emulateNetworkConditions', {
				...normal,
				latency: 250,
				downloadThroughput: 16 * 1024,
			})
			const saved = page.waitForEvent('download', { timeout: 25000 })
			void saved.catch(() => {})
			await download.click({ timeout: 5000 })
			const meter = dialog.locator(scope)
			await expect(meter).toBeVisible()
			await meter.locator(expand).click()
			await expect(meter.locator(detail)).toContainText('#' + id)
			await expect(meter).toContainText(/KiB|MiB/)
			await expect(meter).not.toContainText(file.name)
			if (!(await meter.locator('progress').count())) await expect(meter).not.toContainText('%')
			await inside(meter, width, 'dialog transfer notice')
			await shot('dialog-transfer')
			await cdp.send('Network.emulateNetworkConditions', normal)
			const result = await saved
			const actual = await readFile(await result.path())
			assert.ok(actual.equals(file.buffer), 'download differs')
			await expect(meter).toHaveCount(0)
		} finally {
			await cdp.send('Network.emulateNetworkConditions', normal).catch(() => {})
			await cdp.detach().catch(() => {})
		}
	} finally {
		release()
		await page.unroute(list, defer).catch(() => {})
	}
}
