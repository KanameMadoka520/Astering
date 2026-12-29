import assert from 'node:assert/strict'
import { once } from 'node:events'
import { readFile } from 'node:fs/promises'
import { createServer as http, request } from 'node:http'
import { createServer as httpsServer } from 'node:https'
import { chromium, expect, firefox, webkit } from '@playwright/test'

const input = []
for await (const chunk of process.stdin) input.push(chunk)
const { upstream, roots, user, tls, engine, expected, scenario } = JSON.parse(Buffer.concat(input))
const peer = new URL(upstream)
assert.equal(peer.hostname, '127.0.0.1')
assert.equal(peer.protocol, 'http:')
const browser = await { chromium, firefox, webkit }[engine].launch({ executablePath: process.env.BROWSER_PATH })
const certificates = tls ? { key: await readFile(tls.key), cert: await readFile(tls.cert) } : undefined

async function exercise(fault, check) {
	const target = '/' + roots[fault]
	assert.match(target, /^\/assets\/[\w.-]+-[\w-]{8}\.js$/)
	const trace = { fault, target, methods: [], responses: [], documents: 0, writes: 0 }
	const browserMode = scenario === 'native-draft'
	const relay = (incoming, outgoing) => {
		const method = incoming.method
		const address = incoming.url
		if (!address?.startsWith('/') || address.startsWith('//') || address.includes('\\')) {
			outgoing.writeHead(400).end()
			return
		}
		const url = new URL(address, upstream)
		if (url.origin !== upstream || incoming.headers.host !== new URL(base).host) {
			outgoing.writeHead(400).end()
			return
		}
		if (!['GET', 'HEAD'].includes(method) && !['/api/v2/login', '/api/v2/user/token/refresh'].includes(url.pathname)) {
			trace.writes++
			outgoing.writeHead(405).end()
			return
		}
		const watched = url.pathname === target
		if (watched) trace.methods.push(method)
		if (watched && fault === 'dependency' && method === 'GET' && !trace.responses.length) {
			trace.responses.push('body disconnected')
			outgoing.writeHead(200, {
				'content-type': 'text/javascript',
				'content-length': '1024',
				'cache-control': 'no-store',
			})
			outgoing.write('/')
			setTimeout(() => outgoing.destroy(), 30)
			return
		}
		if (watched && fault !== 'dependency' && !trace.restored) {
			trace.responses.push(404)
			outgoing.writeHead(404, { 'cache-control': 'no-store' }).end()
			return
		}
		const headers = { ...incoming.headers, host: peer.host }
		if (headers.origin === base) headers.origin = upstream
		const forward = request(url, { method, headers }, (response) => {
			if (watched) trace.responses.push(response.statusCode)
			outgoing.writeHead(response.statusCode, response.headers)
			response.pipe(outgoing)
		})
		forward.on('error', () => outgoing.destroy())
		outgoing.on('close', () => forward.destroy())
		incoming.pipe(forward)
	}
	const server = certificates ? httpsServer(certificates, relay) : http(relay)
	server.listen(0, '127.0.0.1')
	await once(server, 'listening')
	const base = (certificates ? 'https' : 'http') + '://127.0.0.1:' + server.address().port
	const mobile = browserMode && fault === 'note'
	const context = await browser.newContext({
		ignoreHTTPSErrors: !!certificates,
		serviceWorkers: 'block',
		locale: 'en',
		viewport: { width: mobile ? 390 : 1366, height: 900 },
	})
	try {
		if (browserMode) await context.addInitScript(() => {
			const bridge = {
				postMessage(encoded) {
					const command = JSON.parse(encoded)
					// Simulate only the browser-facing bridge. The fault and
					// application document are from real HTTPS and Rust.
					queueMicrotask(() => bridge.onmessage?.({
						data: JSON.stringify({ id: command.id, ok: false, error: 'unavailable' }),
					}))
				},
			}
			window.AsteringNative = bridge
		})
		const signedIn = await context.request.post(base + '/api/v2/login', {
			data: { username: user.username, password: user.password },
		})
		assert.equal(signedIn.status(), 200)
		const page = await context.newPage()
		page.on('request', (req) => {
			if (req.resourceType() === 'document') trace.documents++
		})
		await page.goto(base + '/ai', { waitUntil: 'domcontentloaded' })
		assert.equal(await page.evaluate(() => navigator.serviceWorker.controller), null)
		await check({ base, trace, context, page, browserMode })
		assert.equal(trace.writes, 0)
		assert.equal(trace.documents, 1)
	} finally {
		console.log(JSON.stringify(trace))
		await context.close()
		server.closeAllConnections()
		await new Promise((resolve) => server.close(resolve))
	}
}

try {
	if (scenario === 'receipts') {
		await exercise('dependency', async ({ page, trace }) => {
			const composer = page.getByRole('textbox', { name: 'Message Arona', exact: true })
			const error = page.locator('[data-module-issue]')
			if (expected === 'baseline') {
				await expect(error).toBeVisible()
				trace.issue = true
				assert.deepEqual(trace.responses, ['body disconnected'])
			} else {
				await expect(composer).toBeVisible()
				await composer.fill('The conversation is editable.')
				trace.editable = true
				assert.deepEqual(trace.methods, [])
			}
		})
	} else {
		await exercise('models', async ({ trace, context, page, browserMode }) => {
			const composer = page.getByRole('textbox', { name: 'Message Arona', exact: true })
			const unsent = 'Retain the original tab draft.'
			await composer.fill(unsent)
			await page.getByRole('button', { name: 'Account and display', exact: true }).click()
			await page.getByRole('button', { name: 'Models & sharing', exact: true }).click()
			const pane = page.locator('[data-module-issue]')
			await expect(pane).toBeVisible()
			await pane.getByRole('button', { name: 'Reload this page', exact: true }).press('Enter')
			await expect(pane).toContainText('unfinished work')
			assert.ok(trace.responses.length && trace.responses.every((status) => status === 404))
			const link = pane.getByRole('link', { name: 'Open in a new tab', exact: true })
			trace.newTabOffered = await link.count() === 1
			if (browserMode && expected === 'candidate') {
				await expect(link).toHaveCount(0)
			} else {
				await expect(link).toBeVisible()
				assert.equal(await link.getAttribute('rel'), 'noopener noreferrer')
				if (!browserMode) {
					trace.restored = true
					const [newPage] = await Promise.all([context.waitForEvent('page'), link.click()])
					await newPage.waitForLoadState('domcontentloaded')
					assert.deepEqual(await newPage.evaluate(() => [window.opener, document.referrer]), [null, ''])
					await newPage.close()
				}
			}
			await page.goBack()
			await expect(composer).toHaveValue(unsent)
			trace.draftRetained = true
		})
		if (scenario === 'native-draft') await exercise('note', async ({ page, trace }) => {
			const composer = page.getByRole('textbox', { name: 'Message Arona', exact: true })
			const unsent = 'Keep this draft when the next page stalls.'
			await composer.fill(unsent)
			await page.getByRole('button', { name: 'Open navigation', exact: true }).click()
			await page.getByRole('dialog', { name: 'Navigation' }).getByRole('link', { name: 'Notes', exact: true }).click()
			const retry = page.getByRole('button', { name: 'Retry navigation', exact: true })
			await expect(retry).toBeVisible()
			await retry.press('Enter')
			const keep = page.getByRole('button', { name: 'Reload with draft…', exact: true })
			await expect(keep).toBeVisible()
			const link = page.getByRole('link', { name: 'Open in new tab', exact: true })
			trace.newTabOffered = await link.count() === 1
			await expect(link).toHaveCount(expected === 'candidate' ? 0 : 1)
			await page.getByRole('button', { name: 'Stay here', exact: true }).press('Enter')
			await expect(composer).toHaveValue(unsent)
			trace.draftRetained = true
		})
	}
} finally {
	await browser.close()
}
