import assert from 'node:assert/strict'
import { join } from 'node:path'
import { chromium, firefox, webkit, expect as baseExpect } from '@playwright/test'

const {
	LAB_ORIGIN: base,
	LAB_DATABASE: db,
	APP_EVIDENCE: folder,
	APP_VERSION: variant,
	SYNTHETIC_LAB_LOGIN: password,
	ENGINE: engine,
} = process.env
assert.ok(!process.env.DATABASE_URL && password && folder)
assert.match(db, /^rehearsal_[0-9a-f]{12}_b$/)
assert.match(base, /^http:\/\/127\.0\.0\.1:\d+$/)
const legacy = variant === 'legacy'
const expect = baseExpect.configure({ timeout: 12_000 })
const browser = await { chromium, webkit, firefox }[engine].launch({
	executablePath: process.env.BROWSER_PATH,
})

async function visit(width, name, locale) {
	const context = await browser.newContext({
		locale,
		viewport: { width, height: width === 320 ? 630 : 840 },
		isMobile: width <= 390 && engine !== 'firefox',
		hasTouch: width <= 390,
		serviceWorkers: 'block',
		colorScheme: width === 390 ? 'dark' : 'light',
		reducedMotion: width === 320 ? 'reduce' : 'no-preference',
	})
	const errors = []
	const login = await context.request.post(base + '/api/v2/login', { data: { username: name, password } })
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
	await context.route('**/*', (route) => {
		if (new URL(route.request().url()).origin === base) return route.continue()
		return route.abort()
	})
	const p = await context.newPage()
	p.setDefaultTimeout(13_000)
	p.on('pageerror', (e) => errors.push(e.name))
	p.on('requestfailed', (request) => {
		const type = request.resourceType()
		if (['document', 'script', 'stylesheet'].includes(type)) {
			console.log(
				'Resource load failure',
				variant,
				engine,
				width,
				type,
				request.failure()?.errorText?.slice(0, 80),
			)
		}
	})
	const stage = p.locator(legacy ? '.not-found' : '[data-missing]')
	const search = legacy ? stage.locator('.not-found__actions button') : stage.locator('[data-missing-search]')
	const home = stage.locator('a[href="/"]')
	const input = p.locator(legacy ? '.quick-actions input.input' : 'dialog[open] [role=combobox]')
	const snapshot = (label) =>
		p.screenshot({ path: join(folder, `${width}-${label}.png`), animations: 'disabled' })
	try {
		for (const [index, path] of ['/old-bookmark', '/old/notes/unknown'].entries()) {
			await p.goto(base + path + '?from=synthetic-copy#synthetic-anchor', { waitUntil: 'domcontentloaded' })
			await expect(stage).toBeVisible()
			const title = await stage.locator('h1').innerText()
			if (!legacy) {
				assert.equal(title, locale === 'en' ? 'Page not found' : '找不到这个页面')
				await expect(p).toHaveTitle(title + ' · Astering')
			}
			assert.ok(!(await stage.innerText()).includes('synthetic-'))
			await expect(search).toBeVisible()
			await expect(home).toBeVisible()
			await p.evaluate(() => document.fonts.ready)
			if (!legacy) {
				const overflow = await stage.evaluate((el) =>
					[document.documentElement, el, ...el.querySelectorAll('p, h1, .controls')].some(
						(item) => item.scrollWidth > item.clientWidth + 1,
					),
				)
				assert.equal(overflow, false)
				await expect(home).toBeInViewport({ ratio: 1 })
			}
			if (index === 0) await snapshot('page')
			const epoch = await p.evaluate(() => performance.timeOrigin)
			if (width > 390) {
				await search.focus()
				await p.keyboard.press('Enter')
			} else await search.tap()
			await expect(input).toBeFocused()
			await p.keyboard.press('Escape')
			await expect(input).not.toBeVisible()
			if (!legacy) await expect(search).toBeFocused()
			await home.click()
			await expect(p).toHaveURL(base + '/')
			await expect(stage).not.toBeVisible()
			assert.equal(await p.evaluate(() => performance.timeOrigin), epoch)
			if (!legacy) {
				await p.goBack()
				await expect(stage).toBeVisible()
				assert.equal(new URL(p.url()).pathname, path)
				assert.equal(await p.evaluate(() => performance.timeOrigin), epoch)
			}
		}
		assert.deepEqual(errors, [])
		console.log('PASS', variant, engine, width, 'single/nested paths, search, home, no full reload')
	} catch (e) {
		await snapshot('failure').catch(() => {})
		throw e
	} finally {
		await context.close()
	}
}
try {
	for (const width of [1366, 390, 320])
		await visit(width, width === 1366 ? 'reader' : 'mapper', width === 1366 ? 'en' : 'zh-CN')
} finally {
	await browser.close()
}
