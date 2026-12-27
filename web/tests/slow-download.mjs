import { chromium, expect as baseExpect } from '@playwright/test'
import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import assert from 'node:assert/strict'
const {
	LAB_ORIGIN: base,
	LAB_LOGIN,
	ASTERING_LAB_DIR,
	WALK_OUTPUT: dir,
	FILE_ID: id,
	IMAGE_HASH: hash,
} = process.env
assert.ok(/^http:\/\/127\.0\.0\.1:\d+$/.test(base) && /^\d+$/.test(id) && LAB_LOGIN)
assert.ok(ASTERING_LAB_DIR && dir.startsWith(ASTERING_LAB_DIR + '/network-'))
const browser = await chromium.launch()
const expect = baseExpect.configure({ timeout: 9500 })
async function run(width, height) {
	const mobile = width < 600
	const ctx = await browser.newContext({
		locale: width === 390 ? 'en' : 'zh-CN',
		timezoneId: 'Asia/Shanghai',
		viewport: { width, height },
		isMobile: mobile,
		hasTouch: mobile,
		acceptDownloads: true,
	})
	const wait = async (t) => new Promise((r) => setTimeout(r, t))
	const p = await ctx.newPage()
	const errs = []
	p.setDefaultTimeout(13000)
	const click = (target) => (mobile ? target.tap() : target.click())
	const ui = (zh, en) => (width === 390 ? en : zh)
	try {
		const c = await ctx.newCDPSession(p)
		await c.send('Network.enable')
		const login = await ctx.request.post(base + '/api/v2/login', {
			data: { username: 'mapper', password: LAB_LOGIN },
		})
		assert.equal(login.status(), 200)
		const profile = await ctx.request.get(base + '/api/v2/user', {
			headers: { Authorization: 'Bearer ' + (await login.json()).token },
		})
		assert.equal(profile.status(), 200)
		const account = await profile.json()
		const saved = ['zh-CN', 'en'].includes(account.settings?.language) ? account.settings.language : 'auto'
		const pref = 'astering.ui.person.' + account.id + '.lang.' + saved
		await ctx.addInitScript(
			([key, value]) => localStorage.setItem(key, value),
			[pref, ui('zh-CN', 'en')],
		)
		p.on('pageerror', (e) => errs.push(e.name))
		await p.goto(base + '/drive')
		const file = p.locator('button[data-file="' + id + '"]')
		await expect(file).toBeEnabled()
		const scope = p.locator('aside.network-scope')
		const drive = '**/api/v2/drive/files?*'
		let release
		const suspend = new Promise((r) => (release = r))
		await p.route(
			drive,
			async (route) => {
				await suspend
				await route.continue()
			},
			{ times: 1 },
		)
		await click(p.getByLabel(ui('刷新', 'Refresh'), { exact: true }))
		await wait(300)
		assert.equal(await scope.count(), 0)
		await expect(scope).toContainText(ui('网盘目录', 'Drive'))
		await expect(scope).toContainText(ui('等待服务器响应', 'Waiting for server'))
		await click(scope.locator('.dismiss'))
		await expect(scope).toHaveCount(0)
		release()
		await expect(file).toBeEnabled()
		await click(file)
		const modal = p.locator('dialog[open]').last()
		const button = modal.getByRole('button', { name: ui('下载文件', 'Download'), exact: true })
		await expect(button).toBeEnabled()
		// Keep the preview from competing for the original's bandwidth.
		await expect
			.poll(() =>
				modal
					.locator('img')
					.first()
					.evaluate((n) => n.naturalWidth),
			)
			.toBeGreaterThan(0)
		await c.send('Network.emulateNetworkConditions', {
			offline: false,
			latency: 180,
			downloadThroughput: (768 * 1024) / 8,
			uploadThroughput: (512 * 1024) / 8,
		})
		const done = p.waitForEvent('download', { timeout: 26000 })
		void done.catch(() => {})
		const started = Date.now()
		await click(button)
		await expect(modal.locator('.network-scope')).toBeVisible()
		await expect(scope).toContainText(ui('文件 #', 'File #') + id)
		await expect(scope).toContainText(/KiB\/s/)
		await expect(scope).not.toContainText('private-survey')
		await click(scope.locator('.expand'))
		await expect(scope.locator('ol')).toBeVisible()
		await expect(scope.locator('progress')).toBeVisible()
		await expect(scope.getByText(ui('文件 #', 'File #') + id, { exact: true })).toHaveCount(1)
		const close = modal.getByRole('button', { name: ui('关闭', 'Close'), exact: true })
		assert(await close.evaluate((n) => {
			const r = n.getBoundingClientRect()
			return n.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2))
		}))
		const box = await scope.boundingBox()
		assert(
			box && box.x >= 0 && box.y >= 0 && box.x + box.width <= width + 1 && box.y + box.height <= height + 1,
		)
		await p.screenshot({ path: dir + '/' + width + '-transfer.png' })
		const f = await done
		assert.equal(
			createHash('sha256')
				.update(await readFile(await f.path()))
				.digest('hex'),
			hash,
		)
		await expect(scope).toHaveCount(0)
		assert.deepEqual(errs, [])
		console.log(
			'PASS',
			width,
			'waiting, dismiss, live download inside dialog, byte equality',
			Date.now() - started,
			'ms',
		)
	} catch (e) {
		await p.screenshot({ path: dir + '/' + width + '-failure.png' })
		throw e
	} finally {
		await ctx.close()
	}
}
try {
	for (const dims of [
		[1366, 820],
		[390, 844],
		[320, 640],
	])
		await run(...dims)
} finally {
	await browser.close()
}
