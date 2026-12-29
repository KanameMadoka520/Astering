/** Menu, catalog failure, locale fallback and an IME kept open through a touch selection. */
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
const legacy = variant === 'legacy'
const expect = baseExpect.configure({ timeout: 18000 })
delete process.env.SYNTHETIC_LAB_LOGIN
const browser = await { chromium, firefox, webkit }[engine].launch({
	executablePath: process.env.BROWSER_PATH,
})
const list = new Map()
const languageLimits = []
const catalog = 'Lunar test track'
let project
let legacySession
async function start(width, height, privacy = false, accountLanguage) {
	const mobile = width < 840
	const context = await browser.newContext({
		locale: 'en',
		viewport: { width, height },
		hasTouch: mobile,
		isMobile: mobile && engine !== 'firefox',
		serviceWorkers: 'block',
	})
	let token = legacySession
	if (!token) {
		const login = await context.request.post(base + '/api/v2/login', {
			data: { username: 'navigator', password },
		})
		assert.equal(login.status(), 200)
		token = (await login.json()).token
		if (legacy) legacySession = token
	}
	assert.ok(token)
	if (accountLanguage) {
		const settings = await context.request.patch(base + '/api/v2/user/settings/general', {
			headers: { Authorization: 'Bearer ' + token },
			data: { language: accountLanguage },
		})
		assert.ok([200, 204, 304].includes(settings.status()), 'save language ' + settings.status())
	}
	if (!project) {
		async function create(path, title) {
			const res = await context.request.post(base + '/api/v2/' + path, {
				headers: { Authorization: 'Bearer ' + token },
				data: { title },
			})
			assert.ok(res.ok(), 'fixture status ' + res.status())
			const { id } = await res.json()
			assert.ok(Number.isSafeInteger(id) && id > 0)
			return id
		}
		project = await create('projects', catalog)
		for (let i = 1; i <= 8; i++) {
			const title = (i <= 4 ? 'Other' : 'Milk') + ' task ' + i
			list.set(title, await create('projects/' + project + '/tasks', title))
		}
	}
	if (legacy)
		await context.addInitScript(
			({ token, base }) => {
				if (location.origin === base) {
					localStorage.setItem('API_URL', base)
					localStorage.setItem('token', token)
				}
			},
			{ token, base },
		)
	if (privacy)
		await context.addInitScript((privacy) => {
			if (privacy === 'blocked') {
				for (const key of ['language', 'languages'])
					Object.defineProperty(navigator, key, {
						get() {
							throw new DOMException('Not allowed', 'SecurityError')
						},
					})
			} else {
				Object.defineProperty(navigator, 'language', {
					value: privacy === 'missing' ? undefined : 'zh-Hans-CN',
				})
				Object.defineProperty(navigator, 'languages', { value: ['zh-CN'] })
			}
		}, privacy)
	const page = await context.newPage()
	page.setDefaultTimeout(10500)
	const errors = [],
		external = [],
		writes = []
	let documents = 0
	page.on('pageerror', (err) => {
		errors.push(err.name)
		console.log('page error', err.name)
	})
	page.on('request', (req) => {
		const url = new URL(req.url())
		if (req.resourceType() === 'document') documents++
		if (['https:', 'http:'].includes(url.protocol) && url.origin !== base) external.push(req.resourceType())
		if (
			!['GET', 'HEAD', 'OPTIONS'].includes(req.method()) &&
			/^\/api\/v2\/(tasks|projects)(\/|$)/.test(url.pathname)
		)
			writes.push(req.method())
	})
	const shot = (name) => page.screenshot({ path: join(folder, name + '.png'), animations: 'disabled' })
	const finish = async (name, count = 1) => {
		assert.equal(documents, count)
		assert.deepEqual(errors, [])
		assert.deepEqual(external, [])
		assert.deepEqual(writes, [])
		console.log('PASS', variant, engine, name, width)
		await context.close()
	}
	const home = () => page.goto(base + '/', { waitUntil: 'domcontentloaded' })
	return { page, context, shot, finish, home }
}
async function desktop() {
	const { page, shot, finish, home } = await start(1366, 800)
	const toggle = page
		.locator(legacy ? 'button.menu-show-button:visible' : 'button[aria-controls="rail"]:visible')
		.first()
	const rail = page.locator(legacy ? '.menu-container' : '#rail').first()
	await home()
	await expect(toggle).toBeVisible()
	const wide = () =>
		rail.evaluate((el) => el.classList.contains('expanded') || el.classList.contains('is-active'))
	await expect.poll(wide).toBe(legacy)
	if (legacy) {
		await expect(rail.getByText(catalog).first()).toBeVisible()
		// In a populated workspace the body centre can be a task link.
		await toggle.focus()
	}
	const apple = await page.evaluate(() => navigator.userAgent.includes('Mac'))
	const keys = () => page.locator('body').press(apple ? 'Meta+e' : 'Control+e')
	await keys()
	await expect.poll(wide).toBe(!legacy)
	await keys()
	await expect.poll(wide).toBe(legacy)
	// Pointer and keyboard must both work even though the default width differs.
	await toggle.click()
	await expect.poll(wide).toBe(!legacy)
	if (legacy) {
		await toggle.click()
		await expect.poll(wide).toBe(true)
	}
	const link = legacy ? rail.getByText(catalog) : rail.locator('[data-rail-row="' + project + '"]')
	await expect(link.first()).toBeVisible()
	if (!legacy) {
		await page.reload({ waitUntil: 'domcontentloaded' })
		await expect(link.first()).toBeVisible()
		await expect(toggle).toHaveAttribute('aria-expanded', 'true')
	}
	let fault = true
	await page.route(/\/api\/v2\/projects(\?.*)?$/, (r) =>
		fault && r.request().method() === 'GET'
			? r.fulfill({ status: 500, json: { message: 'SHOULD_NEVER_PRINT' } })
			: r.continue(),
	)
	await page.reload({ waitUntil: 'domcontentloaded' })
	const error = rail.locator(legacy ? '.menu-load-error' : '[data-rail-error]')
	await expect(error).toContainText(/projects couldn.t be loaded/i)
	await expect(link).toHaveCount(0)
	if (!legacy) {
		await expect(page.locator('body')).not.toContainText('SHOULD_NEVER_PRINT')
		await shot('catalog-error')
		fault = false
		await error.getByRole('button').click()
		await expect(link.first()).toBeVisible()
		await expect(error).toHaveCount(0)
	}
	await finish('desktop keys, project read error' + (legacy ? '' : ' and retry'), legacy ? 2 : 3)
}
async function mobile() {
	const { page, finish, home, shot } = await start(375, 667)
	const toggle = page
		.locator(legacy ? 'button.menu-show-button:visible' : 'button[data-open-navigation]:visible')
		.first()
	const drawer = page.locator(legacy ? '.menu-container.is-active' : '#mobile-menu[open]')
	await home()
	await expect(toggle).toBeVisible()
	await expect(drawer).toHaveCount(0)
	await expect(toggle).toBeVisible()
	await expect(drawer).toHaveCount(0)
	await toggle.tap()
	await expect(drawer).toBeVisible()
	if (!legacy) {
		await expect(toggle).toHaveAttribute('aria-expanded', 'true')
		await page.keyboard.press('Escape')
		await expect(drawer).toHaveCount(0)
		await expect(toggle).toHaveAttribute('aria-expanded', 'false')
		await toggle.tap()
	}
	const link = drawer.locator('a[href="/tasks/by/upcoming"]').first()
	await expect(link).toBeVisible()
	await shot('navigation')
	await link.press('Enter')
	await expect(page).toHaveURL(/\/tasks\/by\/upcoming/)
	await expect(drawer).toHaveCount(0)
	await expect(page.locator('#main-content')).toBeFocused()
	await finish('drawer, keyboard link and focus')
}
async function resize() {
	const { page, finish, home, shot } = await start(375, 667)
	await page.emulateMedia({ reducedMotion: 'reduce' })
	const mobileToggle = page.locator(legacy ? 'button.menu-show-button:visible' : '[data-open-navigation]:visible')
	const drawer = page.locator(legacy ? '.menu-container' : '#mobile-menu')
	const upcoming = drawer.locator('a[href="/tasks/by/upcoming"]')
	await home()
	await mobileToggle.tap()
	await expect(upcoming).toBeVisible()
	await upcoming.focus()
	await page.setViewportSize({ width: 1024, height: 768 })
	await shot('widened-while-open')
	const desktopToggle = page.locator(legacy ? 'button.menu-show-button:visible' : 'button[aria-controls="rail"]')
	await expect(desktopToggle).toBeVisible()
	if (!legacy) {
		await expect(drawer).not.toHaveAttribute('open', '')
		await expect(desktopToggle).toBeFocused()
	}
	const rail = page.locator(legacy ? '.menu-container' : '#rail')
	const opening = async () => rail.evaluate((node) => node.matches('.expanded, .is-active'))
	const before = await opening()
	await desktopToggle.click()
	await expect.poll(opening).toBe(!before)
	await desktopToggle.click()
	await expect.poll(opening).toBe(before)

	await page.setViewportSize({ width: 375, height: 667 })
	await expect(mobileToggle).toBeVisible()
	if (legacy && (await mobileToggle.getAttribute('aria-expanded')) === 'true') await mobileToggle.tap()
	await expect(upcoming).toBeHidden()
	await mobileToggle.tap()
	await expect(upcoming).toBeVisible()
	await upcoming.press('Enter')
	await expect(page).toHaveURL(base + '/tasks/by/upcoming')
	await expect(upcoming).toBeHidden()
	await expect(page.locator('#main-content')).toBeFocused()
	if (!legacy) {
		await mobileToggle.tap()
		await drawer.locator('a[href="/ai"]').tap()
		await expect(page).toHaveURL(base + '/ai')
		await mobileToggle.tap()
		await drawer.locator('[data-global-search]').tap()
		const search = page.locator('dialog[open] input[role=combobox]')
		await expect(search).toBeFocused()
		await search.fill('lunar')
		await page.setViewportSize({ width: 1024, height: 768 })
		await expect(drawer).not.toHaveAttribute('open', '')
		await expect(search).toBeFocused()
		await expect(search).toHaveValue('lunar')
		await shot('widened-with-search')
		await page.keyboard.press('Escape')
		await expect(search).toHaveCount(0)
		await expect(page).toHaveURL(base + '/ai')
	}
	await finish('mobile drawer to desktop rail and back, focus and navigation')
}
async function ime() {
	const { page, home, context, shot, finish } = await start(412, 915)
	await home()
	if (!legacy && !(await page.locator('[data-global-search]:visible').count())) {
		await page.locator('[data-open-navigation]:visible').first().tap()
	}
	await page
		.locator(
			legacy ? '[aria-label="Open the search/quick action bar"]:visible' : '[data-global-search]:visible',
		)
		.first()
		.tap()
	const input = page.locator(legacy ? '.quick-actions .action-input input' : 'dialog input[role=combobox]')
	await expect(input).toBeFocused()
	const cdp = await context.newCDPSession(page)
	const word = 'Milk'
	for (let i = 1; i <= word.length; i++) {
		await cdp.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', windowsVirtualKeyCode: 229 })
		await cdp.send('Input.imeSetComposition', { text: word.slice(0, i), selectionStart: i, selectionEnd: i })
		await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', windowsVirtualKeyCode: 229 })
	}
	const rows = page
		.locator(legacy ? '.quick-actions .result-item-button' : 'dialog button[role=option]')
		.filter({ hasText: 'Milk task' })
	await expect(rows).toHaveCount(4)
	await expect(input).toBeFocused()
	if (!legacy) {
		await input.dispatchEvent('keydown', { key: 'Enter', isComposing: true, keyCode: 229, bubbles: true })
		await expect(rows).toHaveCount(4)
		await expect(input).toBeFocused()
	}
	const target = rows.nth(1)
	const title = (await target.innerText()).match(/Milk task [5-8]/)?.[0]
	const id = list.get(title)
	assert.ok(id)
	await shot('ime')
	const box = await target.boundingBox()
	await page.touchscreen.tap(box.x + box.width / 2, box.y + box.height / 2)
	await expect
		.poll(() => {
			const url = new URL(page.url())
			return legacy ? url.pathname === '/tasks/' + id : url.searchParams.get('task') === String(id)
		})
		.toBe(true)
	await expect(input).toHaveCount(0)
	await expect(page.locator('body')).toContainText(title)
	await finish('touch result while IME composing')
}
async function locale(mode) {
	const { page, home, finish } = await start(390, 844, mode)
	await home()
	await expect(
		page.locator(legacy ? 'button.menu-show-button:visible' : '[data-open-navigation]:visible').first(),
	).toBeVisible()
	if (!legacy)
		await expect(page.locator('[data-open-navigation]:visible').first()).toHaveAttribute(
			'aria-label',
			'Open navigation',
		)
	await finish('language ' + mode)
}

async function languageBundle(mode) {
	// In .81 a pending or failed Chinese translation chunk must not strand
	// the account. The candidate ships both languages with each view.
	const language = mode === 'changed' ? 'en' : 'zh-CN'
	const { page, home, finish, shot } = await start(390, 844, mode, language)
	let attempts = 0
	let unblock
	const released = new Promise((resolve) => (unblock = resolve))
	const missing = mode === 'missing-file'
	await page.route('**/assets/virtual_intlify-*.js', async (route) => {
		const response = await route.fetch()
		if (!(await response.text()).includes('语音控制')) return route.fulfill({ response })
		attempts++
		if (missing) return route.abort('internetdisconnected')
		await released
		await route.fulfill({ response })
	})
	const label = (name) => page.getByRole('button', { name, exact: true })
	const trigger = page.locator('[data-navigation-trigger="home"]')
	try {
		await home()
		if (legacy) {
			await expect.poll(() => attempts).toBeGreaterThan(0)
			await expect(page.locator('.workspace-capture')).toBeVisible()
			await expect(trigger).toHaveText('Voice control')
		} else {
			await expect(label(language === 'en' ? 'Voice control' : '语音控制')).toBeVisible()
			await expect(page.locator('html')).toHaveAttribute('lang', language)
		}
	} finally {
		unblock()
	}
	const chinese = language === 'zh-CN' && (!legacy || !missing)
	const name = chinese ? '语音控制' : 'Voice control'
	await expect(page.locator('html')).toHaveAttribute('lang', chinese ? 'zh-CN' : 'en')
	if (legacy) await expect(trigger).toHaveText(name)
	await (legacy ? trigger : label(name)).tap()
	if (legacy) await expect(page.locator('#nav-title')).toHaveText(name)
	else await expect(page.getByRole('dialog', { name, exact: true })).toBeVisible()
	await shot('language-' + mode)
	if (legacy && attempts > 2) {
		languageLimits.push({ mode, attempts })
		console.error('legacy exceeded the two-request limit', mode, attempts)
	} else assert.ok(legacy ? attempts >= 1 : attempts === 0)
	await finish('translation ' + mode + ', language requests ' + attempts + ', control ' + name)
}
try {
	for (const step of mode === 'shell-resize' ? [resize] : [
		desktop,
		mobile,
		...(engine === 'chromium' ? [ime] : []),
		() => locale('changed'),
		...(legacy ? [] : [() => locale('missing'), () => locale('blocked')]),
		...['missing-file', 'slow', 'changed'].map((mode) => () => languageBundle(mode)),
	]) {
		try {
			await step()
		} catch (error) {
			for (const context of browser.contexts())
				for (const page of context.pages()) {
					console.log(
						'failed path',
						new URL(page.url()).pathname,
						await page.title(),
						await page.evaluate(() => [document.activeElement?.tagName, document.activeElement?.className]),
					)
					await page.screenshot({ path: join(folder, 'interrupted.png') }).catch(() => {})
				}
			throw error
		}
	}
} finally {
	await browser.close()
}
assert.deepEqual(languageLimits, [], 'language request budget')
