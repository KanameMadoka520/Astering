/** Trace only public component filenames and outcomes on the isolated same-origin Rust site. */
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createServer, request } from 'node:http'
import { chromium, firefox, webkit } from '@playwright/test'

const config = JSON.parse(
	await new Promise((resolve) => {
		let input = ''
		process.stdin.setEncoding('utf8')
		process.stdin.on('data', (part) => (input += part))
		process.stdin.on('end', () => resolve(input))
	}),
)
const { base: upstream, cases, engine, user, assets, expected, scripts, online_hint: onlineHint } = config
assert.match(upstream, /^http:\/\/127\.0\.0\.1:[1-9][0-9]{2,4}$/)
const browser = await { chromium, firefox, webkit }[engine].launch({
	executablePath: process.env.BROWSER_PATH,
})
const entry = '/' + assets.entry
const dependency = '/' + assets.dependency
const publicAsset = /^\/assets\/[\w.-]+-[\w-]{8}\.(?:js|css)$/

function safeFailure(value) {
	return /net::ERR_[A-Z_]+/.exec(value ?? '')?.[0] ?? 'transport failure'
}

async function observeChrome(context, page, base, trace) {
	const cdp = await context.newCDPSession(page)
	const pending = new Map()
	await cdp.send('Network.enable')
	cdp.on('Network.requestWillBeSent', ({ requestId, request }) => {
		const url = new URL(request.url)
		if (url.origin === base && publicAsset.test(url.pathname)) pending.set(requestId, url.pathname)
	})
	cdp.on('Network.loadingFailed', ({ requestId, errorText, blockedReason }) => {
		const pathname = pending.get(requestId)
		if (pathname) trace.cdp.push([pathname, safeFailure(errorText), blockedReason ?? null])
		pending.delete(requestId)
	})
	cdp.on('Network.loadingFinished', ({ requestId }) => pending.delete(requestId))
}

async function withAssetRelay(target, fault, check) {
	const peer = new URL(upstream)
	const results = []
	const server = createServer((incoming, outgoing) => {
		const method = incoming.method
		const path = incoming.url
		if (
			incoming.headers.host !== new URL(origin).host ||
			!path?.startsWith('/') ||
			path.startsWith('//') ||
			path.includes('\\') ||
			(!['GET', 'HEAD'].includes(method) &&
				!(method === 'POST' && ['/api/v2/login', '/api/v2/user/token/refresh'].includes(path)))
		) {
			outgoing.writeHead(403).end()
			return
		}
		const selected = new URL(path, origin).pathname === target
		if (selected && (fault.repeat || !results.length)) {
			results.push(fault.status)
			outgoing.writeHead(fault.status, { 'cache-control': 'no-store', ...fault.headers }).end()
			return
		}
		const headers = { ...incoming.headers, host: peer.host }
		if (headers.origin === origin) headers.origin = upstream
		const forwarded = request(new URL(path, upstream), { headers, method }, (response) => {
			if (selected) results.push(response.statusCode)
			outgoing.writeHead(response.statusCode, response.headers)
			response.pipe(outgoing)
		})
		forwarded.on('error', () => outgoing.destroy())
		outgoing.on('close', () => forwarded.destroy())
		incoming.pipe(forwarded)
	})
	server.listen(0, '127.0.0.1')
	await once(server, 'listening')
	const origin = 'http://127.0.0.1:' + server.address().port
	try {
		await check(origin, results)
	} finally {
		server.closeAllConnections()
		await new Promise((resolve) => server.close(resolve))
	}
}

async function run(which) {
	const worker = which.startsWith('worker-')
	const target = which.endsWith('dependency')
		? dependency
		: '/' +
			assets[
				{
					draft: 'settings',
					css: 'css',
				}[which] ?? 'entry'
			]
	if (worker)
		return withAssetRelay(target, { status: 503 }, (origin, replies) =>
			exercise(which, target, origin, replies),
		)
	if (which === 'redirect') {
		const methods = []
		const other = createServer((incoming, outgoing) => {
			methods.push(incoming.method)
			outgoing.writeHead(403).end()
		})
		other.listen(0, '127.0.0.1')
		await once(other, 'listening')
		try {
			const port = other.address().port
			const targetUrl = `http://127.0.0.1:${port}/isolated-probe.js`
			return await withAssetRelay(
				target,
				{ status: 302, repeat: true, headers: { location: targetUrl } },
				(origin) => exercise(which, target, origin, undefined, { port, methods }),
			)
		} finally {
			other.closeAllConnections()
			await new Promise((resolve) => other.close(resolve))
		}
	}
	return exercise(which, target, upstream)
}

async function exercise(which, target, base, workerReplies, otherOrigin) {
	const mobile = which === 'missing' || which === 'session'
	const context = await browser.newContext({
		serviceWorkers: workerReplies ? 'allow' : 'block',
		locale: 'en',
		viewport: { width: mobile ? 390 : 1440, height: 900 },
	})
	context.setDefaultTimeout(11000)
	const page = await context.newPage()
	const trace = {
		which,
		target,
		documents: 0,
		writes: 0,
		requests: 0,
		methods: [],
		replies: [],
		failures: [],
		cdp: [],
	}
	const redirect = otherOrigin && `http://127.0.0.1:${otherOrigin.port}/isolated-probe.js`
	let injected = 0
	let allowSettings = false
	let reached, interrupt
	const firstEntry = new Promise((resolve) => (reached = resolve))
	const goOffline = new Promise((resolve) => (interrupt = resolve))
	if (engine === 'chromium') await observeChrome(context, page, base, trace)
	page.on('response', (res) => {
		const url = new URL(res.url())
		if (
			url.origin === base &&
			(url.pathname === target || /^\/api\/v2\/user(?:\/token\/refresh)?$/.test(url.pathname))
		)
			trace.replies.push([url.pathname, res.status()])
	})
	page.on('request', (req) => {
		if (req.resourceType() === 'document') trace.documents++
	})
	context.on('request', (req) => {
		if (
			!['HEAD', 'GET'].includes(req.method()) &&
			/^\/api\/v2\/(tasks|projects|notes|ai)(\/|$)/.test(new URL(req.url()).pathname)
		)
			trace.writes++
	})
	page.on('requestfailed', (req) => {
		const url = new URL(req.url())
		if (url.origin === base && publicAsset.test(url.pathname))
			trace.failures.push([url.pathname, safeFailure(req.failure()?.errorText)])
	})
	if (!workerReplies)
		await context.route('**/*', async (route) => {
			const req = route.request()
			const url = new URL(req.url())
			if (url.origin !== base) {
				if (req.url() === redirect) return route.continue()
				trace.blockedCrossOrigin = (trace.blockedCrossOrigin ?? 0) + 1
				return route.abort()
			}
			if (which === 'csp' && req.resourceType() === 'document') {
				const response = await route.fetch()
				const allowed = scripts.filter((path) => '/' + path !== target).map((path) => base + '/' + path)
				return route.fulfill({
					response,
					headers: {
						...response.headers(),
						'content-security-policy': "script-src 'unsafe-inline' " + allowed.join(' '),
					},
				})
			}
			if (url.pathname !== target) return route.continue()
			trace.requests++
			trace.methods.push(req.method())
			if (req.method() === 'HEAD') {
				const headers = await req.allHeaders()
				assert.ok(!headers.cookie && !headers.referer && !headers.authorization)
				if (which === 'html-probe' || which === 'private-probe') {
					return route.fulfill({
						status: 200,
						contentType: which === 'html-probe' ? 'text/html' : 'application/javascript',
						headers: { 'cache-control': which === 'html-probe' ? 'public, immutable' : 'private, no-store' },
					})
				}
			}
			if (which === 'draft' && !allowSettings)
				return route.fulfill({
					status: 404,
					contentType: 'text/plain',
					headers: { 'cache-control': 'no-store' },
				})
			if (which === 'offline' && trace.requests === 1) {
				reached()
				await goOffline
				return route.abort('internetdisconnected')
			}
			if (['html-probe', 'private-probe'].includes(which) && !injected++)
				return route.abort('connectionreset')
			if (['reset', 'temporary', 'css', 'dependency'].includes(which) && !injected++) {
				if (which !== 'temporary') return route.abort('connectionreset')
				return route.fulfill({
					status: 503,
					contentType: 'text/plain',
					headers: { 'cache-control': 'no-store' },
				})
			}
			if (which === 'forbidden' || which === 'unauthorized') {
				return route.fulfill({
					status: which === 'forbidden' ? 403 : 401,
					contentType: 'text/plain',
					headers: { 'cache-control': 'no-store' },
				})
			}
			return route.continue()
		})
	if (onlineHint && !['offline', 'offline-link'].includes(which) && !workerReplies) {
		// The browser network remains private while the OS indicator models a connected WebKit device.
		await context.addInitScript(() => Object.defineProperty(navigator, 'onLine', { get: () => true }))
	}
	await page.addInitScript(() => {
		const events = []
		addEventListener('securitypolicyviolation', (event) => {
			const target = new URL(event.blockedURI, location.origin)
			if (/^\/assets\/[\w.-]+-[\w-]{8}\.js$/.test(target.pathname)) events.push(['CSP', target.pathname])
		})
		addEventListener('vite:preloadError', (event) => {
			const prefix =
				/^(Failed to fetch dynamically imported module|Unable to preload CSS|Importing a module script failed|error loading dynamically imported module)/
			events.push(['vite', prefix.exec(String(event.payload?.message))?.[0] ?? 'other'])
		})
		addEventListener(
			'error',
			(event) => {
				const link = event.target
				if (!(link instanceof HTMLLinkElement)) return
				const path = new URL(link.href).pathname
				if (/^\/assets\/[\w.-]+-[\w-]{8}\.(?:js|css)$/.test(path)) events.push([link.rel, path])
			},
			true,
		)
		window.viewRecoveryEvents = events
	})
	const state = () =>
		page.evaluate(
			(path) => ({
				chat: !!document.querySelector('.ar-composer textarea'),
				issue: !!document.querySelector('[data-module-issue]'),
				login: !!document.querySelector('input[autocomplete=username]'),
				online: navigator.onLine,
				events: window.viewRecoveryEvents,
				resources: performance
					.getEntriesByType('resource')
					.filter((event) => new URL(event.name).pathname === path)
					.map((event) => [event.initiatorType, event.responseStatus, !!new URL(event.name).search]),
			}),
			target,
		)
	const outcome = page
		.locator('.ar-composer textarea,[data-module-issue],input[autocomplete=username]')
		.first()
	async function manualReload() {
		if (engine === 'webkit') await context.unrouteAll({ behavior: 'wait' })
		await Promise.all([
			page.waitForEvent('framenavigated', (frame) => frame === page.mainFrame()),
			page.getByRole('button', { name: /Reload this page/ }).click(),
		])
		await outcome.waitFor()
		trace.reloaded = await state()
		assert.equal(trace.documents, 2)
		if (trace.reloaded.issue && engine === 'webkit' && expected === 'recover') {
			const [tab] = await Promise.all([
				page.waitForEvent('popup'),
				page.getByRole('link', { name: 'Open in a new tab', exact: true }).click(),
			])
			await tab.locator('.ar-composer textarea').waitFor()
			await tab.close()
			trace.newTabRecovered = true
		} else assert.ok(trace.reloaded.chat)
	}
	try {
		const login = await context.request.post(base + '/api/v2/login', {
			data: { username: user.username, password: user.password },
		})
		assert.equal(login.status(), 200)
		if (which === 'session') {
			const { token } = await login.json()
			const headers = { Authorization: 'Bearer ' + token }
			const revoked = await context.request.post(base + '/api/v2/logout', { headers, data: {} })
			assert.ok(revoked.ok(), `logout ${revoked.status()}`)
			assert.equal((await context.request.get(base + '/api/v2/user', { headers })).status(), 401)
		}
		if (which === 'offline-link' || workerReplies) {
			await page.goto(base, { waitUntil: 'domcontentloaded' })
			const arona = page.locator('a[href="/ai"]:visible').first()
			await arona.waitFor()
			assert.equal(trace.requests, 0)
			if (workerReplies) {
				await page.waitForFunction(() => !!navigator.serviceWorker.controller)
				assert.deepEqual(workerReplies, [])
			} else await context.setOffline(true)
			await arona.evaluate((link) => link.click())
		} else {
			await page.goto(base + '/ai', { waitUntil: 'domcontentloaded' })
			if (which === 'offline') {
				await firstEntry
				await context.setOffline(true)
				interrupt()
			}
		}
		if (which === 'offline-link') {
			const blocked = page.locator('[data-navigation-state="failed"]')
			await blocked.waitFor()
			assert.equal(new URL(page.url()).pathname, '/')
			assert.ok(await blocked.getByRole('button', { name: 'Retry navigation' }).isDisabled())
			await context.setOffline(false)
			const retry = blocked.getByRole('button', { name: 'Retry navigation' })
			if (engine === 'chromium') {
				await retry.click()
				await page.locator('.ar-composer textarea,[data-navigation-state="failed"]').first().waitFor()
			}
			trace.backOnline = await state()
			assert.equal(trace.documents, 1)
			assert.equal(trace.writes, 0)
			return
		}
		await outcome.waitFor()
		trace.first = await state()
		if (workerReplies) {
			assert.ok(trace.first.chat && !trace.first.issue)
			assert.deepEqual(workerReplies, [503, 200])
		} else if (['csp', 'redirect'].includes(which)) {
			assert.ok(trace.first.issue && !trace.first.chat)
			if (which === 'csp')
				assert.ok(trace.first.events.some(([type, path]) => type === 'CSP' && path === target))
			if (expected === 'recover') {
				assert.equal(trace.methods.filter((method) => method === 'GET').length, which === 'csp' ? 0 : 1)
				if (otherOrigin) assert.ok(otherOrigin.methods.length <= 1 && !otherOrigin.methods.includes('HEAD'))
				if (engine === 'chromium' && which === 'csp')
					assert.equal(trace.cdp.filter(([, , blocked]) => blocked === 'csp').length, 1)
			}
		} else if (['html-probe', 'private-probe'].includes(which)) {
			if (expected === 'recover') {
				assert.ok(trace.first.issue && !trace.first.chat)
				assert.deepEqual(trace.methods, ['GET', 'HEAD'])
			}
		} else if (which === 'draft') {
			assert.ok(trace.first.chat)
			const input = page.locator('.ar-composer textarea')
			const unsent = 'Synthetic text for the current tab only.'
			await input.fill(unsent)
			await page.getByRole('button', { name: 'Account and display', exact: true }).click()
			await page.getByRole('button', { name: 'Models & sharing', exact: true }).click()
			const issue = page.locator('[data-module-issue]')
			await issue.getByRole('button', { name: 'Reload this page', exact: true }).press('Enter')
			assert.match(await issue.innerText(), /unsent messages|unfinished work/)
			assert.equal(trace.documents, 1)
			if (expected === 'recover') {
				allowSettings = true
				const [tab] = await Promise.all([
					page.waitForEvent('popup'),
					issue.getByRole('link', { name: 'Open in a new tab', exact: true }).click(),
				])
				await tab.locator('[data-connection-add]').waitFor()
				assert.equal(new URL(tab.url()).pathname, '/user/settings/ai')
				assert.equal(new URL(page.url()).pathname, '/user/settings/ai')
				assert.ok(await tab.evaluate(() => window.opener === null && document.referrer === ''))
				await tab.close()
			}
			await page.locator('a[href="/ai"]:visible').first().click()
			await input.waitFor()
			assert.equal(await input.inputValue(), unsent)
			assert.equal(trace.writes, 0)
			trace.draftPreserved = true
			return
		} else if (which === 'session') {
			assert.ok(trace.first.login && !trace.first.issue && !trace.first.chat)
			assert.equal(trace.requests, 0)
			assert.ok(trace.replies.some(([path, status]) => path.endsWith('/token/refresh') && status === 401))
		} else if (['missing', 'forbidden', 'unauthorized'].includes(which)) {
			assert.ok(trace.first.issue && !trace.first.chat)
			assert.ok(
				trace.replies.some(
					([, status]) => status === { missing: 404, forbidden: 403, unauthorized: 401 }[which],
				),
			)
			assert.equal(trace.methods.filter((method) => method === 'GET').length, 1)
		} else if (which === 'offline') {
			assert.ok(trace.first.issue && !trace.first.online)
			await context.setOffline(false)
			if (engine === 'chromium') await page.waitForFunction(() => navigator.onLine)
			await page.waitForTimeout(600)
			trace.backOnline = await state()
			assert.equal(trace.documents, 1)
			if (trace.backOnline.issue) {
				await manualReload()
			}
		} else if (which === 'dependency') {
			assert.ok(trace.first.issue && !trace.first.chat)
			assert.equal(trace.requests, 1)
		} else if (trace.first.online) {
			assert.ok(trace.first.chat && !trace.first.issue)
			assert.equal(trace.methods.filter((method) => method === 'GET').length, 2)
			assert.ok(trace.replies.some(([path, status]) => path === target && status === 200))
		} else {
			assert.ok(trace.first.issue && !trace.first.chat)
			await manualReload()
		}
		if (which !== 'offline' && (trace.first.online || !['reset', 'temporary', 'css'].includes(which)))
			assert.equal(trace.documents, 1)
		assert.equal(trace.writes, 0)
	} finally {
		interrupt()
		if (workerReplies) trace.workerReplies = workerReplies
		if (otherOrigin) trace.redirectTargetMethods = otherOrigin.methods
		console.log(engine, JSON.stringify(trace))
		await context.close()
	}
}

try {
	for (const which of cases) {
		try {
			await run(which)
		} catch (error) {
			console.error(which, error)
			process.exitCode = 1
		}
	}
} finally {
	await browser.close()
}
