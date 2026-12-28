import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { join } from 'node:path'
import { chromium, firefox, webkit, expect as baseExpect } from '@playwright/test'

export const { LAB_ORIGIN: base, NOTEBOOK_EVIDENCE: folder, SUITE } = process.env
assert.match(base, /^http:\/\/127\.0\.0\.1:\d+$/)
assert.ok(folder)
export const expect = baseExpect.configure({ timeout: 12_000 })

export async function visit(person, path, report) {
	const { page, errors } = person
	for (let attempt = 1; attempt <= 3; attempt++) {
		const before = errors.length
		let interrupted = false
		try {
			await page.goto(base + path)
		} catch (error) {
			if (!error.message.includes('ERR_NETWORK_CHANGED')) throw error
			interrupted = true
		}
		let changes = 0
		for (let i = errors.length - 1; i >= before; i--) {
			if (errors[i] !== 'ERR_NETWORK_CHANGED') continue
			errors.splice(i, 1)
			changes++
		}
		if (!interrupted && !changes) return
		report('ERR_NETWORK_CHANGED during read navigation', attempt, changes)
		await page.waitForTimeout(500 * attempt)
	}
	throw new Error('Loopback notebook navigation repeatedly interrupted')
}

export async function launch() {
	const engine = process.env.ENGINE
	const type = { chromium, firefox, webkit }[engine]
	assert.ok(type)
	return type.launch({
		executablePath: process.env.BROWSER_PATH,
		args:
			engine === 'chromium'
				? ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream']
				: undefined,
	})
}

export async function account(language = 'en') {
	const username = 'notebook-' + randomBytes(5).toString('hex')
	const password = randomBytes(20).toString('hex')
	const credentials = { username, password }
	await request('/register', { ...credentials, email: username + '@example.test' }, { status: 201 })
	const login = await request('/login', credentials)
	const call = (path, body, options) => request(path, body, { ...options, token: login.token })
	await call(
		'/user/settings/general',
		{
			language,
			frontend_settings: { live_notes_timezone: 'Asia/Shanghai' },
		},
		{ method: 'PATCH' },
	)
	return { credentials, call }
}

export async function request(
	path,
	body,
	{ method = body === undefined ? 'GET' : 'POST', status = 200, token } = {},
) {
	const response = await fetch(base + '/api/v2' + path, {
		method,
		headers: {
			'content-type': method === 'PATCH' ? 'application/merge-patch+json' : 'application/json',
			...(token ? { authorization: 'Bearer ' + token } : {}),
		},
		body: body === undefined ? undefined : JSON.stringify(body),
		redirect: 'error',
	})
	assert.equal(response.status, status, method + ' ' + path)
	return status < 300 && status !== 204 ? response.json() : undefined
}

export async function session(browser, profile, credentials) {
	const context = await browser.newContext({
		serviceWorkers: 'block',
		locale: profile.language ?? 'en',
		timezoneId: 'Asia/Shanghai',
		viewport: { width: profile.width, height: profile.height },
		hasTouch: profile.width < 600,
		isMobile: process.env.ENGINE !== 'firefox' && profile.width < 600,
		reducedMotion: profile.reduced ? 'reduce' : 'no-preference',
	})
	const errors = []
	await context.route('**/*', (route) => {
		const url = new URL(route.request().url())
		if (url.origin === base || ['data:', 'blob:'].includes(url.protocol)) return route.continue()
		errors.push('off-origin HTTP request')
		return route.abort()
	})
	const login = await context.request.post(base + '/api/v2/login', { data: credentials })
	assert.equal(login.status(), 200)
	const page = await context.newPage()
	page.on('pageerror', (error) => errors.push(error.name))
	page.on('response', (res) => {
		if (res.status() >= 500) errors.push('HTTP ' + res.status() + ' ' + new URL(res.url()).pathname)
	})
	page.on('requestfailed', (req) => {
		if (req.failure()?.errorText.includes('ERR_NETWORK_CHANGED')) errors.push('ERR_NETWORK_CHANGED')
	})
	return { context, page, errors }
}

export async function shot(page, name) {
	await page.evaluate(() => document.fonts.ready)
	const dimensions = await page.evaluate(() => {
		const parts = document.querySelectorAll(
			'.notebook,.library,.workspace,.toolbar,.sheet,.tabs,.panels,.transcript,.recorder,.deck,.state,.rows,dialog[open]',
		)
		const overflow = Math.max(
			document.documentElement.scrollWidth - innerWidth,
			...[...parts].filter((el) => el.clientWidth > 0).map((el) => el.scrollWidth - el.clientWidth),
		)
		return { width: innerWidth, height: innerHeight, overflow }
	})
	await page.screenshot({ path: join(folder, name + '.png'), animations: 'disabled' })
	assert.ok(dimensions.overflow <= 1, JSON.stringify({ name, ...dimensions }))
	return dimensions
}

export function connections(route, shared = false) {
	return route.fulfill({
		json: [
			{
				id: 'speech-fixture',
				name: 'Synthetic speech fixture',
				model: 'Synthetic ASR',
				sample_rate: 16000,
				default: !shared,
				...(shared ? { shared_by: 'fixture-operator' } : {}),
				endpoint: 'wss://fixture.invalid/realtime',
				protocol: 'dashscope-asr',
			},
		],
	})
}
