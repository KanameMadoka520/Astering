/** Visual and functional comparisons on disposable, seeded copies only. */
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { chromium, firefox, webkit, expect as baseExpect } from '@playwright/test'

const {
	LAB_ORIGIN: base,
	LAB_DATABASE: db,
	APP_EVIDENCE: folder,
	APP_VERSION: variant,
	APP_FLOW: mode,
	SYNTHETIC_LAB_LOGIN: password,
	ENGINE: engine,
} = process.env
assert.ok(!process.env.DATABASE_URL && password && folder)
assert.match(db, /^rehearsal_[0-9a-f]{12}_b$/)
assert.match(base, /^http:\/\/127\.0\.0\.1:\d+$/)
assert.ok(['legacy', 'candidate'].includes(variant))
delete process.env.SYNTHETIC_LAB_LOGIN
const legacy = variant === 'legacy'
const expect = baseExpect.configure({ timeout: 12500 })
const browser = await { chromium, firefox, webkit }[engine].launch({
	executablePath: process.env.BROWSER_PATH,
})
const repository = 'https://github.com/KanameMadoka520/Astering'
async function viewport(width, height, zh, options = {}) {
	const mobile = width < 840
	const context = await browser.newContext({
		locale: zh ? 'zh-CN' : 'en',
		viewport: { width, height },
		timezoneId: 'Asia/Shanghai',
		hasTouch: mobile,
		isMobile: mobile && engine !== 'firefox',
		colorScheme: 'light',
		reducedMotion: 'reduce',
		serviceWorkers: 'block',
		...options,
	})
	const username = zh ? 'arcadia' : 'meridian'
	if (legacy)
		await context.addInitScript((base) => {
			if (location.origin === base) localStorage.setItem('API_URL', base)
		}, base)
	const page = await context.newPage()
	page.setDefaultTimeout(15500)
	const errors = []
	page.on('pageerror', (err) => errors.push(err.name))
	page.on('response', (res) => {
		const path = new URL(res.url()).pathname
		if (res.status() >= 400 && path.startsWith('/api/')) console.log('server status', path, res.status())
	})
	page.on('request', (req) => {
		const url = new URL(req.url())
		if (['http:', 'https:'].includes(url.protocol) && url.origin !== base)
			errors.push('external ' + req.resourceType())
	})
	page.on('requestfailed', (req) => {
		if (['script', 'stylesheet'].includes(req.resourceType()))
			console.log('load failure', new URL(req.url()).pathname, req.failure()?.errorText)
	})
	const shot = (name) =>
		page.screenshot({
			path: join(folder, width + '-' + (zh ? 'zh' : 'en') + '-' + name + '.png'),
			animations: 'disabled',
		})
	const finish = async (label) => {
		assert.deepEqual(errors, [])
		console.log('PASS', variant, engine, width, zh ? 'zh' : 'en', label)
		await context.close()
	}
	return { context, username, page, shot, finish }
}
async function inside(locator, width, name) {
	await expect(locator).toBeVisible()
	const box = await locator.boundingBox()
	assert.ok(
		box.x >= -1 && box.x + box.width <= width + 1,
		name + ' outside ' + width + ' ' + JSON.stringify(box),
	)
	assert.equal(
		await locator.evaluate(
			(el) => el.scrollWidth <= el.clientWidth + 1 || getComputedStyle(el).display === 'inline',
		),
		true,
		name + ' clipped',
	)
}
async function brand(width, zh) {
	const { page, username, shot, finish } = await viewport(width, 844, zh)
	const subtitle = zh ? 'Aster的AI集成工业系统' : 'Aster’s AI-integrated industrial system'
	await page.goto(base + '/login', { waitUntil: 'domcontentloaded' })
	const login = legacy ? page.locator('.noauth-logo .logo') : page.locator('main.entry header .brand')
	await inside(login, width, 'login mark')
	await expect(page).toHaveTitle(/Astering/)
	await inside(page.getByText(subtitle, { exact: true }).first(), width, 'login subtitle')
	const repo = page.getByRole('link', { name: zh ? 'Astering 开源仓库' : 'Astering on GitHub', exact: true })
	await expect(repo).toHaveAttribute('href', repository)
	if (!legacy) {
		await expect(repo).toHaveAttribute('target', '_blank')
		await expect(repo).toHaveAttribute('rel', /noopener/)
	}
	const href = await page.locator('link[rel=manifest]').getAttribute('href')
	assert.ok(href)
	const url = new URL(href, base)
	assert.equal(url.origin, base)
	const manifest = await page.request.get(url.href)
	assert.equal(manifest.status(), 200)
	const names = await manifest.json()
	assert.equal(names.name, 'Astering')
	assert.equal(names.short_name, 'Astering')
	await shot('login')
	await page.locator(legacy ? '#username' : 'input[autocomplete=username]').fill(username)
	await page.locator('#password').fill(password)
	const signed = page.waitForResponse(
		(r) => new URL(r.url()).pathname === '/api/v2/login' && r.request().method() === 'POST',
	)
	await page
		.locator(legacy ? '.login-submit' : 'button[type=submit].primary')
		.first()
		.click()
	assert.equal((await signed).status(), 200)
	await expect(page).toHaveURL(base + '/')
	let root = page.locator(legacy ? '.navbar' : '.mast')
	if (width < 840) {
		await page
			.locator(legacy ? 'button.menu-show-button:visible' : 'button[data-open-navigation]:visible')
			.first()
			.click()
		root = page.locator(legacy ? '#app-sidebar.is-active' : '#mobile-menu[open]')
		await expect(root).toBeVisible()
		await expect.poll(() => root.evaluate((el) => Math.round(el.getBoundingClientRect().left))).toBe(0)
	}
	await inside(root.locator(legacy ? '.brand-logo .logo' : '.brand').first(), width, 'main mark')
	await inside(root.getByText(subtitle, { exact: true }).first(), width, 'main subtitle')
	assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), true)
	await shot('navigation')
	await finish('login, manifest, repository and navigation')
}

try {
	if (mode === 'brand') {
		for (const width of [1440, 320]) {
			// A new browser profile also reads the unauthenticated discovery
			// routes. Give .81 its full per-minute allowance between pairs.
			if (width === 320 && legacy) await new Promise((resolve) => setTimeout(resolve, 61000))
			for (const zh of [false, true]) await brand(width, zh)
		}
	} else throw new Error('Unknown appearance journey')
} catch (error) {
	for (const context of browser.contexts())
		for (const page of context.pages()) {
			console.log('interrupted', new URL(page.url()).pathname)
			await page.screenshot({ path: join(folder, 'interrupted.png') }).catch(() => {})
		}
	throw error
} finally {
	await browser.close()
}
