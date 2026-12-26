/** Read-only design review from a synthetic project with a real, local UI build. */
import assert from 'node:assert/strict'
import { chromium, expect as baseExpect } from '@playwright/test'
import { mkdirSync, mkdtempSync } from 'node:fs'
const { LAB_ORIGIN: base, LAB_LOGIN } = process.env
assert.ok(
	LAB_LOGIN && process.env.DATABASE_URL?.endsWith('/candidate') && /^http:\/\/127\.0\.0\.1:\d+$/.test(base),
)
const out = process.env.PROFILE_BOARD ?? mkdtempSync('/tmp/astering-appearance-')
mkdirSync(out, { recursive: true })
const expect = baseExpect.configure({ timeout: 13000 })
const browser = await chromium.launch()
const issues = []
let storageState, href
async function review(mobile) {
	const ctx = await browser.newContext({
		locale: 'zh-CN',
		hasTouch: mobile,
		isMobile: mobile,
		storageState,
		viewport: { width: mobile ? 390 : 1440, height: mobile ? 844 : 900 },
		reducedMotion: 'reduce',
	})
	const p = await ctx.newPage()
	p.setDefaultTimeout(13000)
	const network = []
	const trace = await ctx.newCDPSession(p)
	await trace.send('Network.enable')
	let interruptions = 0
	const pending = new Map()
	trace.on('Network.requestWillBeSent', ({ requestId, request }) => {
		const name = new URL(request.url).pathname.match(/^\/assets\/([a-z0-9._-]+)$/i)?.[1]
		if (name) pending.set(requestId, name)
	})
	trace.on('Network.loadingFailed', ({ requestId, errorText }) => {
		if (pending.has(requestId)) {
			if (errorText === 'net::ERR_NETWORK_CHANGED') interruptions++
			console.log('failure', pending.get(requestId), errorText)
		}
		pending.delete(requestId)
	})
	trace.on('Network.responseReceived', ({ requestId, response }) => {
		if (pending.get(requestId)?.endsWith('.js') && !response.mimeType.includes('javascript'))
			console.log('wrong type', pending.get(requestId), response.mimeType)
	})
	trace.on('Network.loadingFinished', ({ requestId }) => pending.delete(requestId))
	await p.route(
		(url) => url.origin !== base || !/^\/assets\/[a-z0-9._-]+$/i.test(url.pathname),
		async (r) => {
			const req = r.request()
			const u = new URL(req.url())
			const login =
				req.method() === 'POST' && ['/api/v2/login', '/api/v2/user/token/refresh'].includes(u.pathname)
			if (u.origin !== base || (!login && !['GET', 'HEAD'].includes(req.method()))) {
				network.push(req.method())
				await r.abort('blockedbyclient')
			} else await r.continue()
		},
	)
	p.on('pageerror', (err) => issues.push('error ' + err.name))
	p.on('response', (resp) => {
		if (resp.status() < 400) return
		const path = new URL(resp.url()).pathname
		console.log(
			'HTTP',
			resp.status(),
			path.startsWith('/assets/') ? 'asset' : path.startsWith('/api/v2/projects') ? 'projects' : 'other',
		)
	})
	p.on('response', async (r) => {
		if (new URL(r.url()).pathname === '/api/v2/projects' && r.ok()) {
			const item = (await r.json().catch(() => ({}))).items?.find((i) => i.identifier === 'LINE')
			if (item?.views?.some((v) => v.view_kind === 'kanban'))
				href = base + '/projects/' + item.id + '/' + item.views.find((v) => v.view_kind === 'kanban').id
		}
	})
	const board = p.locator('[data-board]')
	const first = board.locator('[data-card] [data-open]').first()
	const frames = () =>
		p.evaluate(async () => {
			await document.fonts.ready
			await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))
		})
	const size = async (width, height, zoom = 100) => {
		await p.setViewportSize({ width, height })
		await p.evaluate((z) => (document.documentElement.style.fontSize = z === 100 ? '' : z + '%'), zoom)
		await frames()
	}
	const inspect = async (tag, screenshot = true) => {
		await frames()
		const faults = await p.evaluate(() => {
			const failures = []
			const width = innerWidth,
				height = innerHeight
			if (document.documentElement.scrollWidth > width + 1) failures.push('page')
			for (const name of ['.mast', '.ba-header', '.ba-tools', '.ba-title', '.ba-switcher', 'dialog[open]']) {
				for (const e of document.querySelectorAll(name)) {
					if (!e.offsetHeight) continue
					const r = e.getBoundingClientRect()
					if (r.width < 1 || r.left < -2 || r.right > width + 2 || r.bottom > height + 2 || r.top < -2)
						failures.push(name + ' outside')
					if (!['.ba-switcher'].includes(name) && e.scrollWidth > e.clientWidth + 2)
						failures.push(name + ' overflow ' + e.clientWidth + '/' + e.scrollWidth)
				}
			}
			const title = document.querySelector('.ba-project span')
			if (title && title.clientWidth < Math.min(50, title.scrollWidth) - 1)
				failures.push('short title ' + title.clientWidth)
			const target = document.querySelector('.ba-track')
			const first = target?.querySelector('[data-lane]')
			if (first && first.clientWidth > target.clientWidth) failures.push('lane wider than viewport')
			if (first && width <= 600 && first.clientWidth < target.clientWidth - 37) failures.push('shrunk lane')
			if (
				target &&
				width === 1366 &&
				[...target.querySelectorAll('[data-lane]')][3]?.getBoundingClientRect().right >
					target.getBoundingClientRect().right + 1
			)
				failures.push('fourth lane clipped')
			if (target && target.clientHeight < 110) failures.push('short lanes')
			return failures
		})
		if (faults.length) issues.push(tag + ' ' + faults.join(','))
		console.log(tag, faults)
		if (screenshot || faults.length)
			await p.screenshot({ path: out + '/' + tag + '.png', animations: 'disabled' })
	}
	const choose = async () => {
		await p.locator('.mast .identity').click()
		const settings = p.locator('dialog[open] .settings')
		await settings.locator('select').first().selectOption('stars')
		const english = settings.getByRole('button', { name: 'English', exact: true })
		if (await english.isVisible()) await english.click()
		await p.keyboard.press('Escape')
	}
	try {
		await p.goto(href ?? base + '/projects')
		if (!storageState) {
			await p.locator('input[autocomplete=username]').fill('mapper')
			await p.locator('#password').fill(LAB_LOGIN)
			await p.locator('button[type=submit]').click()
			await expect.poll(() => href).toBeTruthy()
			await p.goto(href)
		}
		const button = p.locator('[data-module-issue] button')
		const openBoard = async () => {
			await first.or(button).first().waitFor()
			// A genuine switch of the lab network during module loading should also
			// offer exactly the same recovery. Exercise it once, never hide other errors.
			if (interruptions && (await button.isVisible())) {
				console.log('real network change · exercising manual reload')
				await expect(button).toBeEnabled()
				await button.click()
			}
			await first.waitFor()
			interruptions = 0
		}
		await openBoard()
		// Interrupt the real view module, then explicitly recover after reconnecting.
		const interrupted = (url) =>
			url.origin === base && /^\/assets\/Board-[a-zA-Z0-9._-]+\.js$/.test(url.pathname)
		await p.route(interrupted, (r) => r.abort('connectionreset'))
		await p.reload()
		await expect(button).toBeVisible()
		await ctx.setOffline(true)
		await expect(button).toBeDisabled()
		await p.screenshot({ path: out + '/interruption-' + (mobile ? 'mobile' : 'wide') + '.png' })
		await p.unroute(interrupted)
		await ctx.setOffline(false)
		await expect(button).toBeEnabled()
		await button.click()
		await openBoard()
		await expect(button).toHaveCount(0)
		assert.equal(p.url(), href)
		console.log('module recovery OK', mobile ? 'mobile' : 'desktop')
		for (let i = 0; i < Number(process.env.GALLERY_RELOADS ?? '0'); i++) {
			await p.reload()
			await openBoard()
			console.log('reload', i)
		}
		await expect(board.locator('[data-station]')).toHaveCount(5)
		const suffix = mobile ? 'mobile' : 'wide'
		await inspect(suffix + '-rail')
		await first.click()
		await p.locator('dialog.detail[open] .navigation').waitFor()
		await inspect(suffix + '-detail')
		await p.keyboard.press('Escape')
		await expect(p.locator('dialog[open]')).toHaveCount(0)
		if (!mobile) {
			await board.getByRole('button', { name: '分组', exact: true }).click()
			await inspect(suffix + '-groups')
			await board.getByRole('button', { name: '卡片', exact: true }).click()
		}
		for (const [w, h] of mobile
			? [
					[320, 640],
					[390, 844],
					[600, 720],
					[760, 400],
				]
			: [
					[768, 910],
					[840, 815],
					[841, 815],
					[900, 844],
					[1024, 768],
					[1152, 702],
					[1366, 720],
					[2048, 1070],
					[2560, 1440],
				]) {
			await size(w, h)
			await inspect('board-' + w, [320, 760, 841, 1024, 1366, 2048].includes(w))
		}
		await size(mobile ? 390 : 1440, mobile ? 844 : 900)
		if (!mobile) {
			const change = async (name) => {
				await board.getByRole('button', { name: '显示设置' }).click()
				await p.locator('dialog[open]').getByRole('button', { name }).click()
				await p.keyboard.press('Escape')
				await expect(p.locator('dialog[open]')).toHaveCount(0)
			}
			await change('栏目目录')
			await expect(board).toHaveClass(/ledger/)
			await inspect('wide-index')
			await change('多列看板')
		}
		storageState = await ctx.storageState()
		await choose()
		for (const [w, h, z] of mobile
			? [
					[320, 640, 100],
					[320, 640, 200],
					[390, 844, 125],
					[580, 800, 175],
					[460, 760, 150],
				]
			: [
					[841, 746, 100],
					[841, 746, 200],
					[1152, 702, 125],
					[920, 815, 100],
					[1024, 768, 125],
					[1366, 720, 150],
					[1540, 900, 175],
					[1920, 1080, 200],
					[1440, 900, 100],
				]) {
			await size(w, h, z)
			await ctx.setOffline(true)
			await p.locator('.mast .offline').waitFor()
			await inspect('stars-' + w + '-' + z, [320, 390, 841, 1366, 1440, 1920].includes(w))
			await ctx.setOffline(false)
		}
		assert.deepEqual(network, [])
	} catch (e) {
		console.log('browser', issues, network, 'pending', [...pending.values()])
		if (!(await p.locator('input[type=password]').count()))
			await p.screenshot({ path: out + '/error-' + (mobile ? 'mobile' : 'wide') + '.png' })
		throw e
	} finally {
		await ctx.close()
	}
}
try {
	await review(false)
	await review(true)
	assert.deepEqual(issues, [])
} finally {
	await browser.close()
}
