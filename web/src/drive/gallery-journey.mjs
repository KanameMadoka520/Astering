import { chromium, webkit, firefox, expect } from '@playwright/test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
// Run only with a fresh temporary clone as described in DRIVE-UX.md.
// The launcher provides a loopback URL and a synthetic login over stdin.
const { base, password, engine: ENGINE, folder } = JSON.parse(readFileSync(0, 'utf8'))
assert.ok(password && folder && ['chromium', 'firefox', 'webkit'].includes(ENGINE))
assert.ok(/^http:\/\/127\.0\.0\.1:\d+$/.test(base))
const browser = await { chromium, webkit, firefox }[ENGINE].launch({
	executablePath: ENGINE === 'webkit' ? process.env.BROWSER_PATH : undefined,
})
const context = await browser.newContext()
const data = { username: 'mapper', password }
async function auth(ctx) {
	const login = await ctx.request.post(base + '/api/v2/login', { data })
	assert.equal(login.status(), 200)
	return (await login.json()).token
}
const token = await auth(context)
const account = await (
	await context.request.get(base + '/api/v2/user', { headers: { Authorization: 'Bearer ' + token } })
).json()
// WebKit does not always support WebP encoding. Use the same synthetic
// raster source in all three engines for byte and dimension comparisons.
const artist = await chromium.launch()
const page = await artist.newPage()
const names = [
	'潮汐和云层的连续观测记录 · 2026 年 12 月第十二次例行采集.webp',
	'晨雾.webp',
	'北岸雨后.webp',
	'雪线.webp',
	'山腰的暮色.webp',
	'海上日出.webp',
	'黄昏岩层.webp',
	'山谷.webp',
	'落日.webp',
	'海面冰川.webp',
	'思绪.webp',
	'湖光.webp',
]
const ids = [],
	originals = []
for (let j = names.length - 1; j >= 0; j--) {
	const src = await page.evaluate((i) => {
		const c = document.createElement('canvas'),
			x = c.getContext('2d')
		c.width = i % 4 === 1 ? 720 : 1440
		c.height = i % 4 === 1 ? 1280 : 880
		const w = c.width,
			h = c.height
		const hue = [205, 191, 35, 221, 249, 21][i % 6]
		const g = x.createLinearGradient(0, 0, 0, h)
		g.addColorStop(0, 'hsl(' + hue + ',56%,55%)')
		g.addColorStop(0.64, 'hsl(' + (i % 2 ? 38 : 29) + ',91%,86%)')
		g.addColorStop(1, '#ffeede')
		x.fillStyle = g
		x.fillRect(0, 0, w, h)
		x.fillStyle = '#ffedb5'
		x.beginPath()
		x.arc(w * (0.3 + 0.38 * (i % 2)), h * 0.31, w * 0.083, 0, Math.PI * 2)
		x.fill()
		for (let n = 0; n < 6; n++) {
			x.beginPath()
			x.moveTo(0, h)
			for (let a = 0; a <= w; a++) {
				const k = (a / w) * 6.28 + i + 2 * n
				const y =
					0.5 +
					0.088 * n +
					0.085 * Math.sin(k * 1.12) +
					0.047 * Math.sin(k * 2.7) +
					0.017 * Math.cos(k * 11) +
					0.004 * Math.sin(k * 48)
				x.lineTo(a, h * y)
			}
			x.lineTo(w, h)
			x.fillStyle = 'hsl(' + (hue + (i % 3) * 8 + 9 * n) + ',42%,' + (66 - 9 * n) + '%)'
			x.fill()
		}
		return c.toDataURL('image/webp', 0.94).split(',')[1]
	}, j)
	originals[j] = Buffer.from(src, 'base64')
	const endpoint = base + '/api/v2/drive/files'
	const headers = { Authorization: 'Bearer ' + token }
	const up = await context.request.post(endpoint, {
		headers,
		multipart: { file: { name: names[j], mimeType: 'image/webp', buffer: Buffer.from(src, 'base64') } },
	})
	assert.equal(up.status(), 200)
	const f = await up.json()
	ids[j] = f.file_id
	if (j !== 4) {
		const res = await context.request.patch(endpoint + '/' + f.file_id, {
			headers,
			data: {
				action: 'edit',
				category: j % 3 === 0 ? '冬季观察 · 原始手稿' : '野外记录',
				pinned: j === 0,
				name: names[j],
				revision: f.revision,
			},
		})
		assert.equal(res.status(), 200)
	}
}
await artist.close()
await context.close()
async function run(width, height, english = false) {
	const touch = width < 600
	const ctx = await browser.newContext({
		locale: english ? 'en-US' : 'zh-CN',
		timezoneId: 'Asia/Shanghai',
		viewport: { width, height },
		hasTouch: touch,
		isMobile: touch && ENGINE !== 'firefox',
	})
	await auth(ctx)
	const p = await ctx.newPage()
	if (english)
		await p.addInitScript((id) => {
			for (const suffix of ['zh-CN', 'auto', 'en'])
				localStorage.setItem('astering.ui.person.' + id + '.lang.' + suffix, 'en')
			for (const suffix of ['auto', 'light', 'dark', 'stars'])
				localStorage.setItem('astering.ui.person.' + id + '.theme.' + suffix, 'stars')
		}, account.id)
	const errs = [],
		calls = []
	p.setDefaultTimeout(9200)
	p.on('pageerror', (e) => errs.push(e.name))
	p.on('request', (r) => {
		const u = new URL(r.url())
		if (u.origin !== base && !['data:', 'blob:'].includes(u.protocol)) errs.push('other')
		if (u.pathname.includes('/drive/files/')) calls.push(u.pathname)
	})
	const root = p.locator('.browser.drive-ui')

	const tap = (target) => (touch ? target.tap() : target.click())
	const photo = (i) => root.locator('[data-file="' + ids[i] + '"]')
	const shot = async (n) => {
		await p.evaluate(() => document.fonts.ready)
		await p.waitForTimeout(240)
		const metrics = await root.evaluate((node) => {
			const els = (sel) => [...node.querySelectorAll(sel)]
			return {
				overflow: [
					document.documentElement,
					node,
					...els('header,.views,.tools,footer,dialog,.inner,.bulk,.results,.summary,.record'),
				].filter((n) => n.scrollWidth > n.clientWidth + 1).length,
				visible: els('.results')[0].clientHeight,
				buttons: els('.bulk button').map((n) => [n.offsetLeft, n.offsetTop, n.offsetWidth, n.offsetHeight]),
			}
		})
		console.log(ENGINE, width, english ? 'en' : 'zh', n, JSON.stringify(metrics))
		await p.screenshot({ path: folder + '/' + width + (english ? 'en' : '') + '-' + n + '.png' })
		assert.equal(metrics.overflow, 0)
	}
	await p.goto(base + '/drive')
	await expect(photo(0)).toBeEnabled()
	await expect(photo(0).locator('img')).toBeVisible()
	await p.waitForTimeout(720)
	assert.equal(await p.locator('html').getAttribute('lang'), english ? 'en' : 'zh-CN')
	if (english) assert.equal(await p.locator('html').getAttribute('data-tone'), 'stars')
	await shot('grid')
	if (touch && ENGINE === 'chromium' && !english) {
		const cdp = await ctx.newCDPSession(p)
		const box = await photo(0).boundingBox()
		const touch = ({ type, dy }) =>
			cdp.send('Input.dispatchTouchEvent', {
				type,
				touchPoints: type === 'touchEnd' ? [] : [{ x: box.x + 36, y: box.y + 55 + dy }],
			})
		await touch({ type: 'touchStart', dy: 0 })
		await touch({ type: 'touchMove', dy: -32 })
		await p.waitForTimeout(510)
		await touch({ type: 'touchEnd' })
		assert.equal(await root.locator('.bulk').count(), 0)
		assert.ok((await root.locator('.results').evaluate((n) => n.scrollTop)) > 0)
		await root.locator('.results').evaluate((n) => (n.scrollTop = 0))
		await touch({ type: 'touchStart', dy: 0 })
		await p.waitForTimeout(550)
		await touch({ type: 'touchEnd' })
		await expect(photo(0)).toHaveAttribute('aria-pressed', 'true')
		assert.equal(await root.locator('dialog').count(), 0)
		await cdp.detach()
		console.log('PASS touch movement cancels hold, long touch selects one')
	} else {
		await tap(root.locator('.manage'))
		await tap(photo(0))
	}
	await tap(photo(1))
	await expect(root.locator('.count strong')).toContainText('2 / 12')
	await expect(photo(0)).toHaveAttribute('aria-pressed', 'true')
	await shot('selected')
	if (touch) {
		const cmds = await root
			.locator('.commands button')
			.evaluateAll((nodes) => nodes.map((n) => [n.offsetWidth, n.offsetHeight, n.offsetTop]))
		assert.equal(cmds.length, 4)
		assert.ok(
			cmds.every(([w, h, y]) => w >= 70 && h >= 44 && y === cmds[0][2] && Math.abs(w - cmds[0][0]) < 2),
		)
	}
	await tap(root.locator('.count button'))
	await expect(root.locator('.count strong')).toContainText('12 / 12')
	await tap(root.locator('.count button'))
	await expect(root.locator('.count strong')).toContainText('0 / 12')
	await tap(photo(0))
	await tap(photo(1))
	await tap(root.locator('.views button').nth(1))
	await expect(photo(0)).toHaveAttribute('aria-pressed', 'true')
	await expect(photo(1)).toHaveAttribute('aria-pressed', 'true')
	await shot('list')
	await tap(root.locator('.views button').first())
	await tap(root.locator('.manage'))
	await tap(photo(0))
	await shot('detail')
	const foot = await root
		.locator('dialog[open] footer button')
		.evaluateAll((nodes) => nodes.map((n) => n.offsetTop))
	assert.equal(foot.length, 2)
	assert.equal(foot[0], foot[1])
	const downloads = () => calls.filter((v) => v.endsWith('/download')).length
	assert.equal(downloads(), 0)
	const open = root.locator('button.open')
	await tap(open)
	const original = root.locator('dialog.original')
	const picture = original.locator('.picture')
	await expect(picture.locator('img')).toBeVisible()
	await expect(original.locator('footer')).toContainText('1440 × 880')
	await shot('original')
	const uri = await picture.locator('img').getAttribute('src')
	assert.ok(uri.startsWith('blob:'))
	if (ENGINE === 'chromium') {
		const ready = p.waitForEvent('download')
		await tap(original.locator('header button').last())
		const file = await ready
		assert.equal(file.suggestedFilename(), names[0])
		assert.deepEqual(readFileSync(await file.path()), originals[0])
	}
	assert.equal(downloads(), 1)
	await tap(picture)
	await expect(picture).toHaveAttribute('aria-pressed', 'true')
	await shot('zoom')
	const size = await picture.locator('img').boundingBox()
	assert.equal(size.width, 1440)
	assert.equal(size.height, 880)
	assert.ok((await original.locator('.pan').evaluate((n) => n.scrollLeft)) > 0)
	await tap(original.locator('footer button'))
	await expect(picture).toHaveAttribute('aria-pressed', 'false')
	await expect(original.locator('.pan')).toHaveJSProperty('scrollLeft', 0)
	await tap(original.locator('header button').first())
	await expect(original).toHaveCount(0)
	await expect(open).toBeVisible()
	assert.equal(
		await p.evaluate(async (url) => {
			try {
				await fetch(url)
				return true
			} catch {
				return false
			}
		}, uri),
		false,
	)
	await tap(root.locator('dialog[open] header button').first())
	await tap(photo(1))
	await tap(open)
	await expect(original.locator('footer')).toContainText('720 × 1280')
	await shot('portrait')
	await p.keyboard.press('Escape')
	await expect(original).toHaveCount(0)
	await expect(open).toBeVisible()
	assert.equal(downloads(), 2)
	if (ENGINE === 'chromium' && width === 390) {
		const url = base + '/api/v2/drive/files/' + ids[1] + '/download'
		await p.route(url, (r) => r.fulfill({ status: 503, body: 'Unavailable' }), { times: 1 })
		await tap(open)
		await expect(original.locator('[role=alert]')).toBeVisible()
		await shot('failed')
		await tap(original.locator('.state button'))
		await expect(original.locator('footer')).toContainText('720 × 1280')
		await p.keyboard.press('Escape')
		await expect(original).toHaveCount(0)
		await p.route(
			url,
			async (r) => {
				await new Promise((resolve) => setTimeout(resolve, 700))
				await r.continue()
			},
			{ times: 1 },
		)
		await tap(open)
		await expect(original.locator('[role=status]')).toBeVisible()
		await tap(original.locator('header button').first())
		await p.waitForTimeout(840)
		await expect(original).toHaveCount(0)
		await expect(open).toBeVisible()
		console.log('PASS explicit retry and delayed close')
	}
	assert.deepEqual(errs, [])
	await ctx.close()
}
try {
	for (const [w, h] of [
		[320, 640],
		[390, 844],
		[1366, 800],
	])
		await run(w, h)
	await run(320, 640, true)
} finally {
	await browser.close()
}
