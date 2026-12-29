/** Observe genuine connection loss on a private origin and WebKit's own module map. */
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createServer, request } from 'node:http'
import { chromium, webkit } from '@playwright/test'

let input = ''
process.stdin.setEncoding('utf8')
for await (const chunk of process.stdin) input += chunk
const config = JSON.parse(input)
const peer = new URL(config.base)
assert.match(peer.origin, /^http:\/\/127\.0\.0\.1:[1-9][0-9]{2,4}$/)
const assets = /^\/assets\/[\w.-]+-[\w-]{8}\.(?:js|css)$/
const publication = new Set(config.public.map((file) => '/' + file).filter((path) => assets.test(path)))
const dependencies = new Set(config.dependencies.map((file) => '/' + file))
assert.equal(dependencies.size, 2)
for (const path of dependencies) assert.match(path, assets)

async function relay(targets = dependencies) {
	const htmlProbes = []
	const diagnosticGets = new Map()
	const assetGets = []
	let readingBack = false
	const blocked = []
	const served = new Map()
	let documents = 0
	const restored = new Set()
	const waiting = new Map()
	let phase = 'ready'
	const listen = createServer((incoming, outgoing) => {
		const path = incoming.url
		const method = incoming.method
		if (!path?.startsWith('/') || path.startsWith('//') || path.includes('\\')) {
			incoming.destroy()
			return
		}
		const url = new URL(path, peer)
		if (url.origin !== peer.origin || incoming.headers.host !== new URL(origin).host) {
			incoming.destroy()
			return
		}
		if (
			!['HEAD', 'GET'].includes(method) &&
			!(method === 'POST' && ['/api/v2/login', '/api/v2/user/token/refresh'].includes(url.pathname))
		) {
			writes++
			outgoing.writeHead(403).end()
			return
		}
		const headed = method === 'HEAD' && url.pathname === '/'
		const dependency = targets.has(url.pathname)
		const document = method === 'GET' && ['/', '/ai'].includes(url.pathname)
		if (phase === 'armed' && method === 'GET' && dependency) {
			waiting.set(url.pathname, incoming.socket)
			if (waiting.size === targets.size) {
				blocked.push(...waiting.keys())
				phase = 'cut'
				listen.closeAllConnections()
				waiting.clear()
			}
			return
		}
		if (phase === 'cut') {
			if (assets.test(url.pathname)) blocked.push(url.pathname)
			if (headed) htmlProbes.push({ source: url.search ? 'test' : 'product', status: 'socket closed' })
			incoming.socket.destroy()
			return
		}
		const headers = { ...incoming.headers, host: peer.host }
		if (headers.origin === origin) headers.origin = peer.origin
		const upstream = request(url, { headers, method }, (response) => {
			if (headed)
				htmlProbes.push({
					source: url.search ? 'test' : 'product',
					status: response.statusCode,
					credentialFree: !headers.cookie && !headers.authorization && !headers.referer,
				})
			if (document) documents++
			if (readingBack && method === 'GET' && publication.has(url.pathname)) {
				diagnosticGets.set(url.pathname, {
					status: response.statusCode,
					credentialFree: !headers.cookie && !headers.authorization && !headers.referer,
				})
			}
			if (phase === 'restored' && assets.test(url.pathname)) {
				if (method === 'GET')
					assetGets.push({
						path: url.pathname,
						status: response.statusCode,
						destination: headers['sec-fetch-dest'] ?? '',
						credentialFree: !headers.cookie && !headers.authorization && !headers.referer,
					})
				served.set(url.pathname, response.statusCode)
				if (dependency && response.statusCode === 200) restored.add(url.pathname)
			}
			outgoing.writeHead(response.statusCode, response.headers)
			response.pipe(outgoing)
		})
		upstream.on('error', () => outgoing.destroy())
		outgoing.on('close', () => upstream.destroy())
		incoming.pipe(upstream)
	})
	let writes = 0
	listen.listen(0, '127.0.0.1')
	await once(listen, 'listening')
	const origin = 'http://127.0.0.1:' + listen.address().port
	return {
		origin,
		htmlProbes,
		blocked,
		restored,
		served,
		diagnosticGets,
		assetGets,
		readback(active) {
			readingBack = active
		},
		get documents() {
			return documents
		},
		get writes() {
			return writes
		},
		get phase() {
			return phase
		},
		arm() {
			phase = 'armed'
		},
		restore() {
			phase = 'restored'
		},
		async close() {
			listen.closeAllConnections()
			await new Promise((resolve) => listen.close(resolve))
		},
	}
}

function instrument(context, origin) {
	const entries = new Map()
	const failures = new Set()

	context.on('requestfailed', (req) => {
		const url = new URL(req.url())
		if (url.origin === origin && assets.test(url.pathname)) failures.add(url.pathname)
	})
	context.on('response', (res) => {
		const url = new URL(res.url())
		if (url.origin !== origin || !dependencies.has(url.pathname)) return
		entries.set(url.pathname, res.status())
	})
	return { entries, failures }
}

const browser = await { webkit, chromium }[config.engine].launch({ executablePath: process.env.BROWSER_PATH })
async function exercise(path, action, experiment) {
	const transport = await relay()
	const { origin } = transport
	const context = await browser.newContext({
		serviceWorkers: experiment === 'worker' ? 'allow' : 'block',
		locale: 'en',
		viewport: { width: path === 'link' ? 390 : 1366, height: 900 },
	})
	context.setDefaultTimeout(7500)
	const network = instrument(context, origin)
	await context.addInitScript(() => {
		const events = []
		for (const type of ['online', 'offline']) addEventListener(type, () => events.push(type))
		window.webkitRecoveryNetworkEvents = events
	})
	const page = await context.newPage()
	const trace = {
		engine: config.engine,
		path,
		action,
		experiment,
		exceptions: [],
		interruptedWorkerErrors: 0,
	}
	page.on('pageerror', (error) => {
		const workerTransportError = ['FetchEvent.respondWith received an error', 'Cannot load http'].includes(
			error.name,
		)
		if (experiment === 'worker' && transport.phase === 'cut' && workerTransportError)
			trace.interruptedWorkerErrors++
		else trace.exceptions.push(/^[A-Za-z]+Error$/.test(error.name) ? error.name : 'unknown')
	})
	let navigations = 0
	page.on('request', (req) => {
		if (
			req.isNavigationRequest() &&
			req.resourceType() === 'document' &&
			new URL(req.url()).origin === origin
		)
			navigations++
	})
	const chat = (target) => target.locator('.ar-composer textarea:visible')
	const state = () =>
		page.evaluate(() => ({
			online: navigator.onLine,
			events: window.webkitRecoveryNetworkEvents,
			pathname: location.pathname,
		}))
	const testHead = () =>
		page.evaluate(async () => {
			try {
				const response = await fetch('/?wk-transport-check', {
					method: 'HEAD',
					credentials: 'omit',
					cache: 'no-store',
					referrerPolicy: 'no-referrer',
				})
				return response.status
			} catch {
				return 'socket closed'
			}
		})
	try {
		const signIn = await context.request.post(origin + '/api/v2/login', {
			data: { username: config.user.username, password: config.user.password },
		})
		assert.equal(signIn.status(), 200)
		const openArona = async () => {
			await page.getByRole('button', { name: 'Open navigation', exact: true }).click()
			await page.locator('a[href="/ai"]:visible').first().click()
		}
		if (path === 'link') {
			await page.goto(origin)
			if (experiment === 'worker') {
				await page.waitForFunction(() => !!navigator.serviceWorker.controller, undefined, { timeout: 7500 })
				trace.controller = await page.evaluate(
					() => new URL(navigator.serviceWorker.controller.scriptURL).pathname,
				)
				assert.equal(trace.controller, '/sw.js')
			}
			trace.initial = await state()
			transport.arm()
			await openArona()
		} else {
			transport.arm()
			await page.goto(origin + '/ai', { waitUntil: 'domcontentloaded' })
		}
		const issue =
			path === 'link' ? page.locator('[data-navigation-state="failed"]') : page.locator('[data-module-issue]')
		await issue.waitFor()
		assert.equal(transport.phase, 'cut')
		trace.cut = await state()
		trace.cutHead = await testHead()
		assert.equal(trace.cutHead, 'socket closed')
		assert.equal(navigations, 1)
		assert.equal(await chat(page).count(), 0)
		for (const path of dependencies) {
			assert.ok(transport.blocked.includes(path), 'Transport did not close the selected dependency')
			assert.ok(network.failures.has(path), 'WebKit did not report failure of a selected dependency')
		}

		const reload = issue.getByRole('button', { name: 'Reload this page', exact: true })
		trace.reloadShown = (await reload.count()) === 1
		if (action === 'reload' && trace.reloadShown && !trace.cut.online) {
			await reload.press('Enter')
			await issue.getByText('Server unreachable.', { exact: false }).waitFor()
			trace.unavailableBeforeReconnect = true
			assert.equal(navigations, 1)
		}

		transport.restore()
		trace.reconnectedHead = await testHead()
		assert.equal(trace.reconnectedHead, 200)
		trace.reconnected = await state()
		assert.equal(navigations, 1)
		assert.equal(await chat(page).count(), 0)
		assert.equal(transport.restored.size, 0)
		if (experiment === 'no-store' || experiment === 'reload') {
			const failed = [...network.failures].filter((path) => publication.has(path))
			assert.ok(failed.length <= 24)
			assert.ok([...dependencies].every((path) => failed.includes(path)))
			transport.readback(true)
			trace.diagnosticAssetReads = await page.evaluate(
				async ({ failed, cache }) => {
					const reads = []
					for (let start = 0; start < failed.length; start += 4) {
						const batch = await Promise.all(
							failed.slice(start, start + 4).map(async (path) => {
								const response = await fetch(path, {
									cache,
									credentials: 'omit',
									redirect: 'error',
									referrerPolicy: 'no-referrer',
									signal: AbortSignal.timeout(3500),
								})
								const policy = response.headers.get('cache-control') ?? ''
								const type = response.headers.get('content-type')?.split(';')[0]
								const mime = path.endsWith('.css')
									? ['text/css']
									: ['application/javascript', 'text/javascript']
								const valid =
									response.status === 200 &&
									response.type === 'basic' &&
									mime.includes(type) &&
									/(?:^|,)\s*public\b/i.test(policy) &&
									/(?:^|,)\s*immutable\b/i.test(policy) &&
									!/(?:^|,)\s*(?:private|no-store)\b/i.test(policy)
								if (!valid) return [path, response.status, null]
								return [path, response.status, (await response.arrayBuffer()).byteLength]
							}),
						)
						reads.push(...batch)
					}
					return reads
				},
				{ failed, cache: experiment },
			)
			transport.readback(false)
			assert.ok(
				trace.diagnosticAssetReads.every(
					([path, status, bytes]) =>
						status === 200 &&
						bytes > 0 &&
						transport.diagnosticGets.get(path)?.status === 200 &&
						transport.diagnosticGets.get(path)?.credentialFree,
				),
			)
			assert.deepEqual(transport.restored, dependencies)
			trace.readbackCompleteBeforeUI = true
			transport.served.clear()
			transport.restored.clear()
		}
		if (action === 'reload') {
			assert.ok(trace.reloadShown)
			await Promise.all([
				page.waitForEvent('framenavigated', (frame) => frame === page.mainFrame()),
				reload.press('Enter'),
			])
			const outcome = page.locator('.ar-composer textarea:visible,[data-module-issue]').first()
			await outcome.waitFor()
			assert.equal(navigations, 2)
			trace.recovered = (await chat(page).count()) ? 'same tab, explicit reload' : null
		} else if (action === 'new-tab') {
			const link = issue.getByRole('link', { name: 'Open in a new tab', exact: true })
			if (config.mode === 'product') {
				await link.click()
				await issue.getByText('Files restored. Open in a new tab to continue.').waitFor()
				assert.equal(context.pages().length, 1)
			}
			const [tab] = await Promise.all([context.waitForEvent('page'), link.click()])
			const outcome = tab.locator('.ar-composer textarea:visible,[data-module-issue]').first()
			await outcome.waitFor()
			assert.equal(navigations, 1)
			assert.ok(await issue.isVisible())
			assert.equal(new URL(tab.url()).pathname, '/ai')
			assert.ok(await tab.evaluate(() => window.opener === null && document.referrer === ''))
			trace.recovered = (await chat(tab).count()) ? 'explicit new tab' : null
			await tab.close()
		} else {
			const retry = issue.getByRole('button', { name: 'Retry navigation', exact: true })
			trace.retryAvailable = await retry.isEnabled()
			if (trace.retryAvailable && action === 'retry') {
				await retry.click()
				await page
					.locator('.ar-composer textarea:visible,[data-navigation-state="failed"] a[target="_blank"]')
					.first()
					.waitFor()
				trace.recovered = (await chat(page).count()) ? 'same document, explicit retry' : null
				trace.retryRestoredDependencies = [...transport.restored]
			} else if (!trace.retryAvailable) {
				assert.equal((await state()).pathname, '/')
				assert.equal(await issue.getByRole('link', { name: 'Open in a new tab' }).count(), 0)
			}
			if (!trace.recovered && config.mode === 'product' && config.engine === 'chromium') {
				const link = issue.getByRole('link', { name: 'Open in new tab', exact: true })
				const popup = context.waitForEvent('page')
				const prepared = issue.getByText('Files restored. Open in a new tab to continue.')
				await link.click()
				if ((await Promise.race([popup, prepared.waitFor().then(() => null)])) === null) await link.click()
				const tab = await popup
				await chat(tab).waitFor()
				assert.equal(new URL(tab.url()).pathname, '/ai')
				assert.ok(await tab.evaluate(() => window.opener === null && document.referrer === ''))
				assert.equal((await state()).pathname, '/')
				await tab.close()
				trace.recovered = 'native new tab after same-document retry'
			}
			if (!trace.recovered) {
				await issue.getByRole('button', { name: 'Stay here', exact: true }).click()
				assert.equal((await state()).pathname, '/')
				await openArona()
				await page.locator('.ar-composer textarea:visible,[data-navigation-state="failed"]').first().waitFor()
				trace.recovered = (await chat(page).count()) ? 'same document, open route again' : null
				trace.reopenResult = trace.recovered ?? 'same navigation error'
			}
			assert.equal(navigations, 1)
		}
		if (trace.recovered && !trace.readbackCompleteBeforeUI && experiment !== 'worker') {
			assert.deepEqual(transport.restored, dependencies)
			assert.ok([...dependencies].every((path) => network.entries.get(path) === 200))
		}
		if (config.mode === 'product') {
			assert.deepEqual(trace.exceptions, [])
			const naturalGet = transport.assetGets.filter(
				(item) => item.destination === 'empty' && item.credentialFree,
			)
			trace.productResourceReads = naturalGet.map(({ path, status }) => [path, status])
			assert.ok(naturalGet.every(({ path }) => publication.has(path) && network.failures.has(path)))
			assert.ok(
				[...dependencies].every((path) =>
					naturalGet.some((item) => item.path === path && item.status === 200),
				),
			)
		}
		assert.equal(transport.writes, 0)
		assert.ok(transport.htmlProbes.every((probe) => probe.status !== 200 || probe.credentialFree))
		trace.servedAssetsAfterAction = transport.served.size
		trace.recoveredDependencies = [...transport.restored]
		if (!trace.recovered) {
			const fresh = await browser.newContext({ serviceWorkers: 'block', locale: 'en' })
			try {
				const signIn = await fresh.request.post(origin + '/api/v2/login', {
					data: { username: config.user.username, password: config.user.password },
				})
				assert.equal(signIn.status(), 200)
				const freshPage = await fresh.newPage()
				await freshPage.goto(origin + '/ai', { waitUntil: 'domcontentloaded' })
				await chat(freshPage).waitFor({ timeout: 7500 })
				assert.deepEqual(transport.restored, dependencies)
				trace.freshContextDiagnostic = 'same origin and dependencies 200'
			} finally {
				await fresh.close()
			}
			assert.ok(trace.recovered, 'Recovered transport did not restore the page through its offered action')
		}
	} finally {
		trace.originalNavigations = navigations
		trace.servedDocuments = transport.documents
		trace.failedDependencies = [...dependencies].filter((path) => network.failures.has(path))
		trace.distinctFaults = new Set(transport.blocked).size
		trace.restored = [...transport.restored]
		trace.htmlProbes = transport.htmlProbes
		trace.writes = transport.writes
		console.log(JSON.stringify(trace))
		await context.close()
		await transport.close()
	}
}

async function draftRecovery() {
	const settings = '/' + config.settings
	assert.ok(publication.has(settings))
	const transport = await relay(new Set([settings]))
	const { origin } = transport
	const context = await browser.newContext({
		serviceWorkers: 'block',
		locale: 'en',
		viewport: {
			width: 1366,
			height: 900,
		},
	})
	context.setDefaultTimeout(7500)
	const page = await context.newPage()
	const trace = { engine: config.engine, action: 'draft' }
	const draft = 'Retain this synthetic unsent text.'
	let documents = 0
	page.on('request', (req) => {
		if (req.isNavigationRequest() && req.resourceType() === 'document') documents++
	})
	try {
		const signIn = await context.request.post(origin + '/api/v2/login', {
			data: { username: config.user.username, password: config.user.password },
		})
		assert.equal(signIn.status(), 200)
		await page.goto(origin + '/ai', { waitUntil: 'domcontentloaded' })
		const composer = page.locator('.ar-composer textarea:visible')
		await composer.fill(draft)
		await page.getByRole('button', { name: 'Account and display', exact: true }).click()
		transport.arm()
		await page.getByRole('button', { name: 'Models & sharing', exact: true }).click()
		const issue = page.locator('[data-module-issue]')
		await issue.waitFor()
		assert.equal(transport.phase, 'cut')
		transport.restore()
		await issue.getByRole('button', { name: 'Reload this page', exact: true }).press('Enter')
		await issue.getByText('This tab has unfinished work.', { exact: false }).waitFor()
		assert.equal(documents, 1)
		assert.equal(transport.assetGets.length, 0)
		assert.equal(transport.htmlProbes.length, 0)
		trace.originalReloadBlocked = true
		const link = issue.getByRole('link', { name: 'Open in a new tab', exact: true })
		const popup = context.waitForEvent('page')
		const prepared = issue.getByText('Files restored. Open in a new tab to continue.')
		await link.click()
		if ((await Promise.race([popup, prepared.waitFor().then(() => null)])) === null) await link.click()
		const tab = await popup
		await tab.locator('[data-connection-add]').waitFor()
		assert.ok(await tab.evaluate(() => window.opener === null && document.referrer === ''))
		assert.equal(new URL(tab.url()).pathname, '/user/settings/ai')
		await tab.close()
		await page.locator('a[href="/ai"]:visible').first().click()
		assert.equal(await composer.inputValue(), draft)
		assert.equal(documents, 1)
		assert.equal(transport.writes, 0)
		trace.draftPreserved = true
	} finally {
		trace.originalNavigations = documents
		trace.settingsRecovered = transport.restored.has(settings)
		trace.writes = transport.writes
		console.log(JSON.stringify(trace))
		await context.close()
		await transport.close()
	}
}

const cases = {
	baseline: [
		['direct', 'reload'],
		['direct', 'new-tab'],
		['link', 'retry'],
	],
	diagnostics: [
		['link', 'retry', 'worker'],
		['direct', 'reload', 'no-store'],
		['direct', 'reload', 'reload'],
	],
	reopen: [
		['link', 'reopen'],
		['link', 'reopen', 'reload'],
	],
	product: [
		['direct', 'reload'],
		['direct', 'new-tab'],
		['link', 'retry'],
		['link', 'retry', 'worker'],
	],
}
try {
	if (config.mode === 'draft') await draftRecovery()
	for (const [path, action, experiment] of cases[config.mode] ?? []) {
		try {
			await exercise(path, action, experiment)
		} catch (error) {
			// Playwright timeout details can include request URLs and page text.
			console.error(
				path,
				action,
				experiment ?? 'baseline',
				error.name,
				error.stack
					?.split('\n')
					.find((line) => /restore-webkit\.mjs:\d+:\d+/.test(line))
					?.trim(),
			)
			process.exitCode = 1
		}
	}
} catch (error) {
	console.error(
		config.mode,
		error.name,
		error.stack
			?.split('\n')
			.find((line) => /restore-webkit\.mjs:\d+:\d+/.test(line))
			?.trim(),
	)
	process.exitCode = 1
} finally {
	await browser.close()
}
