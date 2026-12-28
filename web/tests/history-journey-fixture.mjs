import assert from 'node:assert/strict'
import { join } from 'node:path'
import { chromium, firefox, webkit, expect as playwrightExpect } from '@playwright/test'

const {
	LAB_ORIGIN: origin,
	LAB_DATABASE: database,
	HISTORY_EVIDENCE: output,
	HISTORY_VERSION: version,
	SYNTHETIC_LAB_LOGIN: password,
	ENGINE: engine,
} = process.env
assert.match(origin, /^http:\/\/127\.0\.0\.1:\d+$/)
assert.match(database, /^rehearsal_[0-9a-f]{12}_b$/)
assert.ok(password && output && !process.env.DATABASE_URL)
export const legacy = version === 'legacy'
export const expect = playwrightExpect.configure({ timeout: 12_000 })
export const button = (root, name) => root.getByRole('button', { name, exact: true })
const api = origin + '/api/v2'
let browser
let phase = 'start'
const interruptions = new WeakMap()

export function step(label) {
	phase = label
}

export function report(message) {
	console.log(version, message)
}

export async function witness(fn) {
	browser = await { chromium, firefox, webkit }[engine].launch({ executablePath: process.env.BROWSER_PATH })
	try {
		await fn()
	} catch (error) {
		const callsite = error.stack?.split('\n').find((line) => /history-journey-[a-z]+\.mjs:\d+:\d+/.test(line))
		console.error(version, phase, error.name, callsite || '')
		process.exitCode = 1
	} finally {
		await browser.close()
	}
}

export async function actor(username, { width = 1366, zone = 'UTC', language = 'en' } = {}) {
	const context = await browser.newContext({
		locale: language === 'zh-CN' ? 'zh-CN' : 'en-US',
		timezoneId: 'Europe/Paris',
		viewport: { width, height: 900 },
		isMobile: width <= 390 && engine !== 'firefox',
		hasTouch: width <= 390,
		reducedMotion: 'reduce',
		serviceWorkers: 'block',
	})
	await context.route('**/*', (route) => {
		const url = new URL(route.request().url())
		return url.origin === origin || ['blob:', 'data:'].includes(url.protocol)
			? route.continue()
			: route.abort()
	})
	const login = await context.request.post(api + '/login', {
		data: { username, password },
		maxRedirects: 0,
	})
	assert.equal(login.status(), 200, 'synthetic login')
	const { token } = await login.json()
	assert.ok(token)
	const request = (path, data, method = data === undefined ? 'GET' : 'POST') =>
		context.request.fetch(api + path, {
			method,
			data,
			headers: {
				Authorization: 'Bearer ' + token,
				...(method === 'PATCH' && {
					'Content-Type': Array.isArray(data)
						? 'application/json-patch+json'
						: 'application/merge-patch+json',
				}),
			},
			maxRedirects: 0,
		})
	const settings = await request('/user/settings/general', { timezone: zone, language }, 'PATCH')
	assert.ok(settings.ok() || settings.status() === 304, 'synthetic settings HTTP ' + settings.status())
	if (legacy)
		await context.addInitScript(
			({ origin, token }) => {
				if (location.origin !== origin) return
				window.TESTING = true
				localStorage.setItem('API_URL', origin)
				if (!sessionStorage.getItem('journey-initialized')) {
					localStorage.setItem('token', token)
					sessionStorage.setItem('journey-initialized', '1')
				}
			},
			{ origin, token },
		)
	const page = await context.newPage()
	page.setDefaultTimeout(13_000)
	page.on('requestfailed', (request) => {
		if (request.failure()?.errorText.includes('ERR_NETWORK_CHANGED'))
			interruptions.set(page, (interruptions.get(page) ?? 0) + 1)
	})

	async function json(path, data, method) {
		const result = await request(path, data, method)
		assert.ok(result.ok(), `${method ?? 'Request'} ${path} HTTP ${result.status()}`)
		return result.status() === 204 ? undefined : result.json()
	}
	return { page, context, request, json }
}

export async function visit(page, path, ready) {
	for (let attempt = 0; attempt < 3; attempt++) {
		const before = interruptions.get(page) ?? 0
		try {
			await page.goto(origin + path)
			await ready?.waitFor({ timeout: 12_000 })
			return
		} catch (error) {
			if ((interruptions.get(page) ?? 0) === before && !error.message.includes('ERR_NETWORK_CHANGED'))
				throw error
			report(`${phase} read navigation hit loopback ERR_NETWORK_CHANGED`)
			await page.waitForTimeout(500 * (attempt + 1))
		}
	}
	throw new Error('Loopback navigation repeatedly interrupted')
}

export function response(page, path, method = 'GET', query = {}) {
	const pending = page.waitForResponse(
		(response) => {
			const url = new URL(response.url())
			return (
				url.origin === origin &&
				url.pathname === '/api/v2' + path &&
				response.request().method() === method &&
				Object.entries(query).every(([key, value]) => url.searchParams.get(key) === String(value))
			)
		},
		{ timeout: 18_000 },
	)
	void pending.catch(() => {})
	return pending
}

export async function shot(page, name, selector = '') {
	await page.evaluate(() => document.fonts.ready)
	const wider = await page.evaluate((selector) => {
		const panels = selector ? document.querySelectorAll(selector) : []
		return [document.documentElement, ...panels]
			.filter((el) => el.getClientRects().length && el.scrollWidth > el.clientWidth + 1)
			.map((el) => [el.tagName, el.scrollWidth - el.clientWidth])
	}, selector)
	if (wider.length) report(`${name} horizontal overflow ${JSON.stringify(wider)}`)
	await page.screenshot({ path: join(output, name + '.png'), animations: 'disabled' })
	if (!legacy) assert.deepEqual(wider, [], name)
}
