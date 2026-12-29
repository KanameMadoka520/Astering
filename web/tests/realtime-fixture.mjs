import assert from 'node:assert/strict'
import { join } from 'node:path'
import { chromium, firefox, webkit, expect as playwrightExpect } from '@playwright/test'

const {
	ENGINE: engine,
	LAB_ORIGIN: home,
	LAB_DATABASE: database,
	REALTIME_EVIDENCE: evidence,
	REALTIME_VERSION: version,
	SYNTHETIC_LAB_LOGIN: password,
} = process.env
assert.match(home, /^http:\/\/127\.0\.0\.1:\d+$/)
assert.match(database, /^rehearsal_[0-9a-f]{12}_b$/)
assert.ok(password && evidence && !process.env.DATABASE_URL)
const api = home + '/api/v2'
const address = new URL(home)
const subscriptions = new Set(['notification.created', 'timer.created', 'timer.updated', 'timer.deleted'])
let stage = 'starting'
export const legacy = version === 'legacy'
export const expect = playwrightExpect.configure({ timeout: 11_000 })
export const log = (message) => console.log(version, stage, message)
export const button = (root, name) => root.getByRole('button', { name, exact: true })
export function step(label) {
	stage = label
}

export async function witness(run) {
	const browser = await { chromium, firefox, webkit }[engine].launch({
		executablePath: process.env.BROWSER_PATH,
	})
	try {
		await run((username, width) => actor(browser, username, width))
	} catch (error) {
		const safeLine = error.stack?.split('\n').find((line) => /realtime-[a-z]+\.mjs:\d+:\d+/.test(line))
		console.error(version, stage, error.name, safeLine || '')
		process.exitCode = 1
	} finally {
		await browser.close()
	}
}

async function actor(browser, username, width = 1366) {
	const context = await browser.newContext({
		viewport: { width, height: 900 },
		isMobile: width <= 390 && engine !== 'firefox',
		hasTouch: width <= 390,
		locale: 'en-US',
		timezoneId: 'UTC',
		serviceWorkers: 'block',
	})
	await context.route('**/*', (route) => {
		const url = new URL(route.request().url())
		return url.origin === home || ['data:', 'blob:'].includes(url.protocol) ? route.continue() : route.abort()
	})
	const connections = [],
		pushes = []
	let cut = false
	await context.routeWebSocket('**/*', (client) => {
		const url = new URL(client.url())
		if (url.host !== address.host || url.pathname !== '/api/v2/ws' || cut) {
			void client.close({ code: 1012 })
			return
		}
		const server = client.connectToServer()
		const state = { client, server, authorized: false, closed: false, subscribed: new Set() }
		connections.push(state)
		client.onMessage((frame) => {
			const event = JSON.parse(frame.toString())
			if (event.action === 'subscribe' && subscriptions.has(event.event)) state.subscribed.add(event.event)
			server.send(frame)
		})
		server.onMessage((frame) => {
			const event = JSON.parse(frame.toString())
			if (event.action === 'auth.success') {
				state.authorized = true
				for (const name of event.subscribed ?? []) if (subscriptions.has(name)) state.subscribed.add(name)
			}
			if (subscriptions.has(event.event)) pushes.push({ event: event.event, id: event.data?.id })
			client.send(frame)
		})
		client.onClose((code, reason) => {
			state.closed = true
			void server.close({ code, reason }).catch(() => {})
		})
		server.onClose((code, reason) => {
			state.closed = true
			void client.close({ code, reason }).catch(() => {})
		})
	})
	async function disconnect() {
		cut = true
		await context.setOffline(true)
		for (const state of connections.filter((socket) => !socket.closed)) {
			state.closed = true
			await Promise.all([state.client.close({ code: 1012 }), state.server.close({ code: 1012 })])
		}
	}
	async function reconnect() {
		cut = false
		await context.setOffline(false)
	}
	async function ready(topic = 'notification.created', count = 1) {
		await expect
			.poll(() => connections.filter((socket) => socket.authorized).length)
			.toBeGreaterThanOrEqual(count)
		await expect
			.poll(() => {
				const current = connections.at(-1)
				return !!current?.authorized && !current.closed && current.subscribed.has(topic)
			})
			.toBe(true)
		return connections.filter((socket) => socket.authorized).length
	}
	const login = await context.request.post(api + '/login', { data: { username, password }, maxRedirects: 0 })
	assert.equal(login.status(), 200, 'synthetic account login')
	const { token } = await login.json()
	assert.ok(token)
	function request(path, data, method = data === undefined ? 'GET' : 'POST', headers = {}) {
		const patch = method === 'PATCH' ? { 'Content-Type': 'application/merge-patch+json' } : {}
		return context.request.fetch(api + path, {
			method,
			data,
			headers: { Authorization: 'Bearer ' + token, ...patch, ...headers },
			maxRedirects: 0,
		})
	}
	async function json(path, data, method, headers) {
		const result = await request(path, data, method, headers)
		if (!result.ok()) log(`${method ?? 'Request'} ${path.split('?')[0]} HTTP ${result.status()}`)
		assert.ok(result.ok())
		return result.status() === 204 ? undefined : result.json()
	}
	const settings = await request('/user/settings/general', { timezone: 'UTC', language: 'en' }, 'PATCH')
	assert.ok(settings.ok() || settings.status() === 304)
	if (legacy)
		await context.addInitScript(
			({ home, token }) => {
				if (location.origin !== home) return
				window.TESTING = true
				localStorage.setItem('API_URL', home)
				if (!sessionStorage.getItem('realtime-initialized')) {
					localStorage.setItem('token', token)
					sessionStorage.setItem('realtime-initialized', '1')
				}
			},
			{ home, token },
		)
	const page = await context.newPage()
	let networkChanges = 0
	page.on('requestfailed', (request) => {
		if (request.failure()?.errorText.includes('ERR_NETWORK_CHANGED')) networkChanges++
	})
	async function visit(path, visible) {
		for (let attempt = 0; attempt < 3; attempt++) {
			const before = networkChanges
			try {
				await page.goto(home + path)
				await visible?.waitFor({ timeout: 11_000 })
				await page.evaluate(() => (window.realtimeDocument = {}))
				return
			} catch (error) {
				if (before === networkChanges && !error.message.includes('ERR_NETWORK_CHANGED')) throw error
				log('loopback ERR_NETWORK_CHANGED during an initial read')
				await page.waitForTimeout(300 * (attempt + 1))
			}
		}
		throw new Error('Loopback navigation repeatedly interrupted')
	}
	async function samePage() {
		assert.ok(
			await page.evaluate(() => Boolean(window.realtimeDocument)),
			'document survives the socket outage',
		)
	}
	async function shot(name) {
		await page.screenshot({ path: join(evidence, name + '.png'), animations: 'disabled' })
	}
	return {
		context,
		page,
		request,
		json,
		visit,
		ready,
		disconnect,
		reconnect,
		pushes,
		connections,
		samePage,
		shot,
	}
}

export function pathOf(message) {
	const url = new URL(message.url())
	return url.origin === home && url.pathname.startsWith('/api/v2/') ? url.pathname.slice(7) : ''
}
