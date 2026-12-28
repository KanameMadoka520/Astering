/** Real negative browser checks. Both frontends and APIs are isolated local builds. */
import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { once } from 'node:events'
import { readFileSync } from 'node:fs'
import http from 'node:http'
import { chromium } from '@playwright/test'

const { front, ui, backend, service, directory, accounts } = JSON.parse(readFileSync(0, 'utf8'))
const vue = ui === 'vue'
const local = (url, old) =>
	old ? /^http:\/\/172\.\d+\.\d+\.\d+:3456$/.test(url) : /^http:\/\/127\.0\.0\.1:\d+$/.test(url)
assert.ok(local(front, vue) && local(backend, service === 'go'))
const origin = 'http://127.0.0.1:13456'
const dest = (req) => {
	assert.equal(req.headers.host, '127.0.0.1:13456')
	const { hostname, port } = new URL(req.url.startsWith('/api/') ? backend : front)
	return { hostname, port, path: req.url, headers: req.headers, method: req.method }
}

// Retain the lab's same-origin cookies and WebSocket. The proxy does not
// fabricate, intercept or alter application responses.
const sockets = new Set()
const track = (socket) => {
	if (sockets.has(socket)) return
	sockets.add(socket)
	socket.once('close', () => sockets.delete(socket))
	socket.on('error', () => socket.destroy())
}
const proxy = http.createServer((req, res) => {
	const hop = http.request(dest(req), (reply) => {
		res.writeHead(reply.statusCode, reply.headers)
		reply.pipe(res)
	})
	hop.once('socket', track)
	res.once('close', () => {
		if (!res.writableFinished) hop.destroy()
	})
	hop.on('error', (err) => {
		if (!res.destroyed) console.error('HTTP proxy upstream', err.code, 'reused', hop.reusedSocket)
		if (!res.headersSent) res.writeHead(502)
		res.end()
	})
	req.pipe(hop)
})
proxy.on('connection', track)
proxy.on('upgrade', (req, socket, head) => {
	const hop = http.request(dest(req))
	hop.once('socket', track)
	socket.once('close', () => hop.destroy())
	hop.on('upgrade', (res, upstream, initial) => {
		socket.write('HTTP/1.1 101 Switching Protocols\r\n')
		for (const [k, v] of Object.entries(res.headers)) socket.write(k + ': ' + v + '\r\n')
		socket.write('\r\n')
		if (initial.length) socket.write(initial)
		if (head.length) upstream.write(head)
		socket.pipe(upstream).pipe(socket)
		upstream.on('error', () => socket.destroy())
		socket.on('close', () => upstream.destroy())
	})
	hop.on('response', () => socket.destroy())
	hop.on('error', () => socket.destroy())
	hop.end()
})

const browser = await chromium.launch({ args: ['--disable-background-networking'] })
class NetworkInterruption extends Error {}

async function navigation(page, width, shot) {
	const mobile = width === 320
	const forbidden = page.locator('a[href^="/time-tracking"], a[href^="/admin"]')
	if (mobile) {
		const open = vue
			? page.locator('.menu-show-button')
			: page.getByRole('button', { name: /打开导航|Open navigation/ })
		await open.tap()
	}
	const sidebar = page.locator(vue ? '#app-sidebar.is-active' : mobile ? 'dialog.side[open]' : '#rail')
	await sidebar.locator('a[href="/drive"]').waitFor()
	assert.equal(await forbidden.count(), 0)
	if (mobile) {
		await shot('navigation')
		await sidebar.locator(vue ? '.menu-hide-button' : '.cap button').tap()
		await sidebar.waitFor({ state: 'hidden' })
	}
	const account = page.locator(vue ? '.username-dropdown-trigger' : '.mast .identity')
	if (mobile) await account.tap()
	else await account.click()
	if (vue) {
		await page.locator('.dropdown-item[href^="/user/settings"]').first().waitFor()
	} else {
		const settings = page.getByRole('button', { name: /^(个人设置|Account settings)$/ })
		if (mobile) await settings.tap()
		else await settings.click()
		await page.locator('.profile-page .more a[href="/user/settings/storage"]').waitFor()
		await page.waitForLoadState('networkidle')
	}
	assert.equal(await forbidden.count(), 0)
	await shot('account')
}

async function visit(width) {
	const zh = width === 320
	const { name, secret } = accounts[zh ? 'zh-CN' : 'en']
	const context = await browser.newContext({
		locale: zh ? 'zh-CN' : 'en-US',
		viewport: { width, height: width === 320 ? 680 : 860 },
		hasTouch: width === 320,
		isMobile: width === 320,
		serviceWorkers: 'block',
	})
	const fragment = randomBytes(18).toString('hex')
	let restricted = 0,
		leak = false,
		errors = 0,
		profiles = 0
	await context.route('**/*', (route) => {
		const request = route.request()
		const url = new URL(request.url())
		if (url.href.includes(fragment) || (request.headers().referer || '').includes(fragment)) leak = true
		if (/^\/api\/v[12]\/(?:admin\/|(?:projects\/\d+\/|tasks\/\d+\/)?time-entries(?:\/|$))/.test(url.pathname))
			restricted++
		return url.origin === origin ? route.continue() : route.abort()
	})
	await context.routeWebSocket('**/*', (ws) => {
		if (new URL(ws.url()).host === '127.0.0.1:13456') ws.connectToServer()
		else ws.close()
	})
	const page = await context.newPage()
	page.setDefaultTimeout(15500)
	page.on('pageerror', () => errors++)
	let disconnected = 0,
		broken = 0
	page.on('requestfailed', (req) => {
		if (req.resourceType() !== 'script') return
		const reason = req.failure()?.errorText
		if (reason === 'net::ERR_NETWORK_CHANGED') disconnected++
		else if (reason !== 'net::ERR_ABORTED') broken++
	})
	page.on('response', (res) => {
		if (res.status() >= 400 && res.request().resourceType() === 'script') broken++
		if (/^\/api\/v[12]\/user$/.test(new URL(res.url()).pathname) && res.status() === 200) profiles++
	})
	const navigate = async (path) => {
		disconnected = 0
		await page.goto(origin + path, { waitUntil: 'domcontentloaded' })
		await page.waitForLoadState('networkidle')
		if (disconnected && !errors && !broken && !restricted && !leak) {
			throw new NetworkInterruption(
				[ui, service, width, path.split('#')[0], disconnected, 'scripts net::ERR_NETWORK_CHANGED'].join(' '),
			)
		}
	}
	const shot = async (label) => {
		await page.waitForLoadState('networkidle')
		const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)
		assert.ok(overflow <= 1, label + ' has horizontal overflow ' + overflow)
		await page.screenshot({
			animations: 'disabled',
			path: directory + '/' + [ui, service, width, label].join('-') + '.png',
		})
	}
	try {
		const [invite] = await Promise.all([
			page.waitForResponse((r) => new URL(r.url()).pathname === '/api/v2/invite-links/check'),
			navigate('/register#invite-link=' + fragment),
		])
		assert.equal(invite.status(), 404)
		const invalidInvite = page.getByText(
			zh ? /此邀请链接无效|此邀请暂不可用/ : /invite link is invalid|invitation is unavailable/i,
		)
		await invalidInvite.first().waitFor()
		assert.ok(!new URL(page.url()).hash && !leak)
		assert.equal(await page.locator('input[type=password]:visible').count(), 0)
		await shot('invitation')
		if (!vue) {
			const retry = page.waitForResponse((r) => new URL(r.url()).pathname === '/api/v2/invite-links/check')
			await page.getByRole('button', { name: zh ? '重新核验' : 'Retry', exact: true }).press('Enter')
			assert.equal((await retry).status(), 404)
			await invalidInvite.first().waitFor()
			assert.equal(await page.locator('input[type=password]:visible').count(), 0)
		}
		await navigate('/login')
		const user = page.locator(vue ? '#username' : 'input[autocomplete=username]')
		const password = page.locator('input[type=password]').first()
		await user.fill(name)
		await password.fill(secret)
		const auth = page.waitForResponse(
			(r) => new URL(r.url()).pathname.endsWith('/login') && r.request().method() === 'POST',
		)
		await page.locator(vue ? '.login-submit' : 'button[type=submit].primary').click()
		assert.equal((await auth).status(), 200)
		await password.waitFor({ state: 'hidden' })
		await page.waitForURL((url) => url.pathname !== '/login' && url.origin === origin)
		await page.waitForLoadState('networkidle')
		await navigation(page, width, shot)
		for (const path of [
			'/admin',
			'/admin/users',
			'/admin/projects',
			'/admin/invite-links',
			'/time-tracking',
		]) {
			await navigate(path)
			if (vue) {
				await page
					.locator('.not-found')
					.getByRole('heading', { name: zh ? '页面不存在' : 'Not found', exact: true })
					.waitFor()
			} else {
				const unavailable =
					path === '/time-tracking'
						? zh
							? /此站点未开放工时追踪/
							: /Time tracking is unavailable/
						: zh
							? /此账号不能使用这个功能/
							: /This feature is unavailable/
				await page.getByText(unavailable).first().waitFor()
				if (path === '/admin/users') {
					const refresh = page.waitForResponse((r) => new URL(r.url()).pathname === '/api/v2/user')
					await page.getByRole('button', { name: zh ? '重新检查' : 'Check again' }).press('Enter')
					assert.equal((await refresh).status(), 200)
					await page.getByText(unavailable).first().waitFor()
				}
			}
			assert.ok(!new URL(page.url()).pathname.startsWith('/login'))
			assert.equal(await page.locator('input[type=password]:visible').count(), 0)
			if (path === '/admin/users' || path === '/time-tracking') await shot(path.slice(1).replace('/', '-'))
		}
		assert.ok(profiles > 0, 'signed-in profile never loaded')
		assert.ok(!leak)
		assert.equal(restricted, 0)
		assert.equal(broken, 0)
		assert.equal(errors, 0)
		console.log(
			'PASS',
			ui,
			service,
			width,
			zh ? 'zh-CN' : 'en',
			'invitation fragment, sidebar, account menu, 5 direct routes, no protected requests',
		)
	} finally {
		await context.close()
	}
}

try {
	proxy.listen(13456, '127.0.0.1')
	await once(proxy, 'listening')
	const pair = async () => {
		for (const width of [1366, 320]) await visit(width)
	}
	try {
		await pair()
	} catch (error) {
		if (!(error instanceof NetworkInterruption)) throw error
		console.warn('RESTART both viewports after', error.message)
		await pair()
	}
} finally {
	await browser.close()
	for (const socket of sockets) socket.destroy()
	proxy.close()
}
