import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { chromium, expect as playwrightExpect, firefox, webkit } from '@playwright/test'

export const { base, evidence, users, engine } = JSON.parse(await readFile('/dev/stdin', 'utf8'))
assert.match(base, /^https?:\/\/127\.0\.0\.1:\d+$/)
export const api = '/api/v2'
export const expect = playwrightExpect.configure({ timeout: 10000 })
const privateValues = new Set(users.map((user) => user.password))

export function protect(value) {
	if (value) privateValues.add(value)
	return value
}

export function pathOf(message) {
	return new URL(message.url()).pathname
}

export function response(page, method, path) {
	return page.waitForResponse((message) => message.request().method() === method && pathOf(message) === path)
}

export async function call(context, path, { method = 'GET', status = 200, headers, data } = {}) {
	const reply = await context.request.fetch(api + path, { method, headers, data, maxRedirects: 0 })
	assert.equal(reply.status(), status, `${method} ${path}`)
	return status !== 204 ? reply.json() : undefined
}

export async function signIn(context, user) {
	const { token } = await call(context, '/login', {
		method: 'POST',
		data: { username: user.username, password: user.password },
	})
	return { Authorization: `Bearer ${protect(token)}` }
}

export async function flow(suite, exercise) {
	const browser = await { chromium, firefox, webkit }[engine].launch({
		executablePath: process.env.BROWSER_PATH,
	})
	const issues = []
	const context = async (width = 1440, user, locale = 'en') => {
		const isolated = await browser.newContext({
			baseURL: base,
			ignoreHTTPSErrors: base.startsWith('https:'),
			serviceWorkers: 'block',
			locale,
			hasTouch: width < 500,
			viewport: { width, height: width < 500 ? 780 : 900 },
		})
		await isolated.route('**/*', (route) => {
			const link = new URL(route.request().url())
			if (link.origin === base || ['data:', 'blob:'].includes(link.protocol)) return route.fallback()
			issues.push('external request')
			return route.abort()
		})
		const headers = user ? await signIn(isolated, user) : undefined
		const page = await isolated.newPage()
		if (user) {
			await page.addInitScript(
				({ uid, locale }) => {
					for (const suffix of ['auto', 'zh-CN', 'en'])
						localStorage.setItem(`astering.ui.person.${uid}.lang.${suffix}`, locale)
				},
				{ uid: user.uid, locale },
			)
		}
		page.on('pageerror', (error) => issues.push(`${error.name}: ${error.message}`))
		return {
			client: isolated,
			headers,
			page,
			screenshot: (label) => page.screenshot({ path: join(evidence, label + '.png') }),
		}
	}
	try {
		await exercise(context)
		assert.deepEqual(issues, [])
		console.log('PASS', suite, engine)
	} catch (error) {
		let message = String(error.stack ?? error)
		if (issues.length) message += '\nBrowser errors: ' + issues.join(' | ')
		for (const value of privateValues) message = message.replaceAll(value, '[credential]')
		message = message.replace(/#share-auth-token=[^\s"'<>]+|\/shares?\/[^/\s"'<>]+\/auth/g, '[invitation]')
		console.error(message)
		process.exitCode = 1
	} finally {
		await browser.close()
	}
}
