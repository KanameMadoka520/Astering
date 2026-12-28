import assert from 'node:assert/strict'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { chromium, firefox, webkit, expect as baseExpect } from '@playwright/test'

const {
	LAB_ORIGIN: base,
	LAB_DATABASE: db,
	APP_EVIDENCE: folder,
	APP_VERSION: variant,
	SYNTHETIC_LAB_LOGIN: password,
	IMPORT_CHALLENGES: challenges,
	ENGINE: engine,
} = process.env
assert.ok(!process.env.DATABASE_URL && password && folder && challenges)
assert.match(db, variant === 'roundtrip' ? /^rehearsal_[0-9a-f]{12}_a$/ : /^rehearsal_[0-9a-f]{12}_b$/)
assert.match(base, /^http:\/\/127\.0\.0\.1:\d+$/)
assert.match(variant, /^(?:(?:legacy|rust)-(?:off|on)|roundtrip)$/)
const legacy = variant.startsWith('legacy')
const enabled = !variant.endsWith('-off')
const english = engine === 'firefox'
const width = { chromium: 1366, webkit: 390, firefox: 320 }[engine]
const endpoints = new Map([
	['microsoft-todo', 'https://login.microsoftonline.com/common/oauth2/v2.0/authorize'],
	['todoist', 'https://app.todoist.com/oauth/authorize'],
	['trello', 'https://trello.com/1/authorize'],
])
const files = ['csv', 'ticktick', 'wekan', 'vikunja-file', 'planka']
const expect = baseExpect.configure({ timeout: 12_000 })
const browser = await { chromium, firefox, webkit }[engine].launch({
	executablePath: process.env.BROWSER_PATH,
})
const context = await browser.newContext({
	locale: english ? 'en' : 'zh-CN',
	viewport: { width, height: width === 320 ? 640 : 844 },
	isMobile: engine === 'webkit',
	hasTouch: width < 500,
	serviceWorkers: 'block',
	reducedMotion: width === 320 ? 'reduce' : 'no-preference',
})
const writes = []
const visits = []
const errors = []
let active
// Only intercept the provider's top-level consent screen. The browser, its
// callback, the app's one-use grant, token exchange and writes remain real.
async function consent(route, url) {
	const source = active
	assert.ok(variant === 'roundtrip' && source && endpoints.has(source))
	assert.ok(url.origin + url.pathname === endpoints.get(source))
	assert.equal(route.request().method(), 'GET')
	const q = url.searchParams
	const trello = source === 'trello'
	const callback = new URL(q.get(trello ? 'return_url' : 'redirect_uri'))
	assert.ok(callback.origin === base && callback.pathname === '/migrate/' + source)
	const state = (trello ? callback.searchParams : q).get('state')
	assert.ok(/^[a-f0-9]{64}$/.test(state))
	if (trello) {
		assert.equal(q.get('scope'), 'read')
		assert.equal(q.get('callback_method'), 'fragment')
		callback.hash = 'token=lab-code'
	} else {
		const challenge = q.get('code_challenge')
		assert.ok(/^[A-Za-z0-9_-]{43}$/.test(challenge))
		assert.equal(q.get('code_challenge_method'), 'S256')
		await writeFile(join(challenges, source), challenge, { mode: 0o600, flag: 'wx' })
		callback.searchParams.set('state', state)
		callback.searchParams.set('code', 'lab-code')
	}
	visits.push(source)
	// WebKit cannot fulfil a mocked redirect response. Return a consent
	// document there and let the browser navigate to the validated callback.
	if (engine === 'webkit')
		return route.fulfill({
			status: 200,
			contentType: 'text/html',
			headers: { 'cache-control': 'no-store', 'referrer-policy': 'no-referrer' },
			body:
				'<!doctype html><meta charset="utf-8"><script>location.replace(' +
				JSON.stringify(callback.href) +
				')</script>',
		})
	return route.fulfill({
		status: 302,
		headers: { location: callback.href, 'cache-control': 'no-store' },
		body: '',
	})
}

const listing = '/user/settings/migrate'
const page = await context.newPage()
page.setDefaultTimeout(13_000)
const byName = (zh, en) => page.getByRole('button', { name: english ? en : zh, exact: true })
const link = (source) =>
	page.locator('a.' + (legacy ? 'migration-service-link' : 'source') + '[href="/migrate/' + source + '"]')
const action = async (button) => (width < 500 ? button.tap() : button.click())
async function layout(name) {
	await page.evaluate(() => document.fonts.ready)
	assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1), false)
	await page.screenshot({ path: join(folder, name + '.png'), animations: 'disabled' })
}

async function screen() {
	const login = await context.request.post(base + '/api/v2/login', { data: { username: 'mapper', password } })
	assert.equal(login.status(), 200)
	const { token } = await login.json()
	assert.ok(token)
	if (legacy)
		await context.addInitScript(
			({ base, token }) => {
				localStorage.setItem('API_URL', base)
				localStorage.setItem('token', token)
			},
			{ base, token },
		)
	await context.route('**/*', async (route) => {
		const req = route.request()
		const url = new URL(req.url())
		if (url.origin === base) {
			if (req.method() === 'POST' && url.pathname.startsWith('/api/v2/migration/')) writes.push(url.pathname)
			return route.continue()
		}
		if (req.isNavigationRequest() && req.frame() === page.mainFrame()) {
			try {
				return await consent(route, url)
			} catch (e) {
				errors.push('consent ' + e.name)
				console.log('Authorization check failed', e.name, active)
			}
		}
		return route.abort().catch(() => {})
	})
	page.on('pageerror', (err) => errors.push(err.name))
	const info = await context.request.get(base + '/api/v2/info')
	assert.equal(info.status(), 200)
	const available = (await info.json()).available_migrators
	await page.goto(base + listing, { waitUntil: 'domcontentloaded' })
	await expect(link('csv')).toBeVisible()
	const headers = { Authorization: 'Bearer ' + token }
	for (const source of [...files, ...endpoints.keys()]) {
		const ok = files.includes(source) || enabled
		assert.equal(available.includes(source), ok, source)
		await expect(link(source)).toHaveCount(ok ? 1 : 0)
		if (ok) await expect(link(source)).toBeVisible()
		const api = base + '/api/v2/migration/' + source
		const status = await context.request.get(api + '/status', { headers })
		assert.equal(status.status(), ok ? 200 : 404, source + ' status')
		if (endpoints.has(source)) {
			const grant = await context.request.get(api + '/auth', { headers })
			assert.equal(grant.status(), ok ? 200 : 404, source + ' auth')
			if (ok) assert.ok((await grant.json()).url.startsWith('https://'))
		}
	}
	if (!legacy) await layout('sources')
	assert.deepEqual(writes, [])
	console.log('PASS', variant, engine, width, 'runtime links, status and grant availability')
}

async function openSource(source) {
	const before = await page.evaluate(() => performance.timeOrigin)
	await action(link(source))
	await expect(page).toHaveURL(base + '/migrate/' + source)
	await expect(page.locator('.integral h1')).toBeVisible()
	assert.equal(await page.evaluate(() => performance.timeOrigin), before)
}

async function authorize(source) {
	await openSource(source)
	active = source
	await action(byName('前往授权', 'Authorize'))
	const review = byName('核对导入', 'Review import')
	await expect(review).toBeVisible()
	active = undefined
	assert.ok(page.url() === base + '/migrate/' + source)
	assert.equal(
		await page.evaluate(
			() =>
				document.body.innerText.includes('lab-code') ||
				[localStorage, sessionStorage].some((s) =>
					Object.keys(s).some((k) => (s.getItem(k) || '').includes('lab-code')),
				),
		),
		false,
	)
	await action(review)
	const dialog = page.getByRole('dialog')
	await expect(dialog).toBeVisible()
	assert.ok(!(await dialog.innerText()).includes('lab-code'))
	await layout(source + '-confirm')
	assert.equal(writes.length, visits.length - 1)
	await action(byName('开始导入', 'Start import'))
	const done = page.locator('strong[role=status]')
	await expect(done).toHaveText(english ? 'Import complete' : '导入已完成')
	assert.equal(writes.at(-1), '/api/v2/migration/' + source + '/migrate')
	assert.equal(writes.length, visits.length)
	await page.reload({ waitUntil: 'domcontentloaded' })
	await expect(done).toBeVisible()
	assert.equal(writes.length, visits.length)
	await expect(review).toHaveCount(0)
	await action(byName('选择其他来源', 'Other sources'))
	await expect(link('csv')).toBeVisible()
	console.log(
		'PASS',
		engine,
		source,
		'clean callback, one confirmation, persisted result and no replay after reload',
	)
}

try {
	await screen()
	if (variant === 'roundtrip') {
		for (const source of endpoints.keys()) await authorize(source)
		assert.deepEqual(visits, [...endpoints.keys()])
	} else if (!legacy) {
		await openSource('csv')
		await page.goBack()
		await expect(link('csv')).toBeVisible()
		if (!enabled) {
			await page.goto(base + '/migrate/trello', { waitUntil: 'domcontentloaded' })
			await expect(page.locator('.integral [role=alert]')).toBeVisible()
			await expect(byName('前往授权', 'Authorize')).toHaveCount(0)
		}
		assert.deepEqual(visits, [])
		assert.deepEqual(writes, [])
	}
	assert.deepEqual(errors, [])
} catch (e) {
	// Never log callback URLs or tokens from the browser.
	console.error(
		'FAIL',
		variant,
		engine,
		active ?? '',
		e.name,
		e.stack
			?.split('\n')
			.filter((line) => line.includes('import-availability.mjs:'))
			.join('\n'),
		errors,
	)
	console.error(
		'Counts',
		visits.length,
		writes.length,
		'headings',
		await page
			.locator('h1,h2')
			.allTextContents()
			.catch(() => []),
	)
	process.exitCode = 1
} finally {
	await context.close()
	await browser.close()
}
