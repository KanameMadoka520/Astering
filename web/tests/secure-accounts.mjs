import { chromium, webkit, firefox, expect as baseExpect } from '@playwright/test'
import assert from 'node:assert/strict'
const { LAB_ORIGIN: home, LAB_LOGIN, ENGINE = 'chromium', BROWSER_PATH } = process.env
assert.ok(/^https:\/\/127\.0\.0\.1:\d+$/.test(home) && LAB_LOGIN)
const width = Number(process.env.WIDTH || 1366)
const mobile = width < 600
const browser = await { chromium, webkit, firefox }[ENGINE].launch({ executablePath: BROWSER_PATH })
const expect = baseExpect.configure({ timeout: 9500 })
const calls = []
const errors = []
const pages = new WeakMap()
async function device() {
	const context = await browser.newContext({
		ignoreHTTPSErrors: true,
		locale: 'zh-CN',
		timezoneId: 'Asia/Shanghai',
		viewport: { width, height: mobile ? 844 : 820 },
		hasTouch: mobile,
		isMobile: mobile && ENGINE !== 'firefox',
	})
	context.setDefaultTimeout(10500)
	if (process.env.NO_SIGNAL_ANY === '1') {
		await context.addInitScript(() => {
			Reflect.deleteProperty(AbortSignal, 'any')
		})
	}
	context.on('weberror', (e) => {
		const err = e.error()
		const frames = err.stack?.match(/\/assets\/[A-Za-z0-9_-]+\.js:\d+:\d+/g)?.slice(0, 5)
		const kind = err.message.match(
			/Failed to fetch dynamically imported module|Importing a module script failed|undefined is not|Cannot read properties|Load failed|Failed to fetch/,
		)?.[0]
		const endpoint = [err.name, err.message, err.stack]
			.join(' ')
			.match(
				/\/api\/v2\/(avatar|user|tasks|projects|notifications|system|info|labels|filters|ai|calendar)\b/,
			)?.[1]
		errors.push([pages.get(e.page()), kind, endpoint, calls.length, frames])
	})
	context.on('requestfailed', (req) => {
		const path = new URL(req.url()).pathname
		if (/^\/assets\/[A-Za-z0-9_-]+\.js$/.test(path))
			console.log('Asset unavailable', path, req.failure()?.errorText?.slice(0, 45))
	})
	context.on('response', (r) => {
		const url = new URL(r.url())
		if (url.origin === home && /\/(?:login|logout|token\/refresh|user)$/.test(url.pathname))
			calls.push([url.pathname.split('/').pop(), r.status()])
		if (url.origin === home && /\/user\/account-sessions/.test(url.pathname))
			calls.push([url.pathname.split('/').pop(), r.status()])
	})
	return context
}
async function click(locator) {
	if (mobile) await locator.tap()
	else await locator.click()
}
async function login(page, username) {
	await page.locator('input[autocomplete=username]').fill(username)
	await page.locator('#password').fill(LAB_LOGIN)
	await click(page.locator('button[type=submit]'))
	await page.locator('.identity').waitFor()
}
async function remember(page) {
	await click(page.locator('.identity'))
	await click(page.getByText('记住此账号并切换'))
	await page.locator('#password').waitFor()
}
async function board(page) {
	await page.goto(home + '/projects/9/64')
	const replies = []
	const note = (r) => {
		const u = new URL(r.url())
		if (u.origin !== home) return
		if (u.pathname.startsWith('/api/v2/')) replies.push([u.pathname.split('/')[3], r.status()])
		else if (!r.ok() && r.status() !== 304) replies.push(['asset', r.status()])
	}
	page.on('response', note)
	try {
		await page.locator('[data-card]').first().waitFor()
	} catch (e) {
		const view = await page.evaluate(() => ({
			board: location.pathname === '/projects/9/64',
			hidden: document.hidden,
			nodes: document.querySelectorAll('*').length,
			components: [
				'.identity',
				'#password',
				'[data-lane]',
				'[data-card]',
				'[role=alert]',
				'[role=status]',
			].map((q) => document.querySelectorAll(q).length),
			notices: [
				'加载',
				'错误',
				'失败',
				'权限',
				'登录',
				'不存在',
				'无法',
				'重试',
				'过于频繁',
				'已切换',
				'等待',
			].filter((m) => document.body.innerText.includes(m)),
		}))
		console.log('Unready workspace', view, replies)
		throw e
	} finally {
		page.off('response', note)
	}
}
const choose = (p, name) => p.locator('.remember .action').filter({ hasText: name })
async function verifyCookies(context) {
	const cookies = await context.cookies()
	const refresh = cookies.filter((c) => c.name === 'vikunja_refresh_token')
	assert.equal(refresh.length, 2)
	assert.deepEqual(refresh.map((c) => c.path).sort(), [
		'/api/v1/user/token/refresh',
		'/api/v2/user/token/refresh',
	])
	assert.ok(refresh[0].value && refresh[0].value === refresh[1].value)
	assert.ok(refresh.every((c) => c.httpOnly && c.secure && c.sameSite === 'Lax'))
}
try {
	const primary = await device()
	if (process.env.NO_CHANNEL === '1') {
		await primary.addInitScript(() => Object.defineProperty(window, 'BroadcastChannel', { value: undefined }))
		console.log('Storage-only account notifications')
	}
	const second = await device()
	const first = await primary.newPage(),
		tab = await primary.newPage()
	const other = await second.newPage()
	pages.set(first, 'first')
	pages.set(tab, 'tab')
	pages.set(other, 'other')
	await first.goto(home)
	await login(first, 'mapper')
	await board(tab)
	await verifyCookies(primary)
	await other.goto(home)
	await login(other, 'mapper')
	console.log('PASS', ENGINE, width, 'two browser profiles, shared login, dual Secure HttpOnly cookies')
	await remember(first)
	await expect(choose(first, 'mapper')).toBeVisible()
	const deviceCookie = (await primary.cookies()).find((c) => c.name === '__Host-aster_device_accounts')
	assert.ok(
		deviceCookie?.httpOnly &&
			deviceCookie.secure &&
			deviceCookie.path === '/' &&
			deviceCookie.sameSite === 'Lax',
	)
	await expect(tab.locator('#password')).toBeVisible()
	assert.equal(await tab.locator('[data-card]').count(), 0)
	assert.ok(!(await tab.locator('body').innerText()).includes('海岸测绘计划'))
	await login(first, 'visitor')
	await first.goto(home + '/projects/9/64')
	await expect(first.getByText(/页面不存在或/)).toBeVisible()
	assert.equal(await first.locator('[data-card]').count(), 0)
	console.log('PASS account change discarded existing view and denied direct project link')
	await remember(first)
	await expect(choose(first, 'visitor')).toBeVisible()
	await click(first.getByRole('button', { name: '从此设备移除 visitor', exact: true }))
	await expect(choose(first, 'visitor')).toHaveCount(0)
	const cancelLeave = process.env.PROFILE_ON_EXIT === 'stay'
	const profileOnExit = cancelLeave || process.env.PROFILE_ON_EXIT === '1'
	if (profileOnExit) {
		if (cancelLeave) {
			await tab.bringToFront()
			await click(tab.locator('#password'))
		}
		await tab.evaluate((stay) => {
			// A second tab hears the account switch and begins restoring the
			// new session. Its real profile response arrives as we leave it.
			const read = window.fetch
			let leaving = false
			const exit = new Promise((resolve) => {
				window.addEventListener(
					'beforeunload',
					(event) => {
						if (stay) {
							event.preventDefault()
							event.returnValue = true
						}
						sessionStorage.setItem('test-profile-on-exit', '0')
						leaving = true
						resolve()
					},
					{ once: true },
				)
			})
			window.fetch = async function (request, ...args) {
				const path = new URL(request.url || request, location.href).pathname
				if (leaving && path === '/api/v2/info') sessionStorage.setItem('test-profile-on-exit', '1')
				const response = await read.call(this, request, ...args)
				if (path === '/api/v2/user' && response.ok) {
					await response.clone().arrayBuffer()
					window.profileReceived = true
					await exit
				}
				return response
			}
		}, cancelLeave)
	}
	await click(choose(first, 'mapper'))
	await first.locator('.identity').waitFor()
	if (profileOnExit) await tab.waitForFunction(() => window.profileReceived)
	if (cancelLeave) {
		await tab.bringToFront()
		const dialog = tab.waitForEvent('dialog', { timeout: 5000 })
		const navigate = tab.goto(home + '/about').catch(() => undefined)
		const prompt = await dialog
		assert.equal(prompt.type(), 'beforeunload')
		await prompt.dismiss()
		await navigate
		await expect(tab.locator('.identity')).toContainText('mapper')
		assert.notEqual(tab.url(), home + '/about')
		console.log('PASS dismissed real leave dialog, resumed the new profile in the same tab')
	}
	await board(tab)
	if (profileOnExit && !cancelLeave) {
		assert.equal(
			await tab.evaluate(() => sessionStorage.getItem('test-profile-on-exit')),
			'0',
			'old page fetched site configuration after leaving',
		)
		console.log('PASS profile resolved at exit without reloading site options in the previous tab')
	}
	await verifyCookies(primary)
	await click(first.locator('.identity'))
	await click(first.getByText('退出此浏览器全部账号', { exact: true }).first())
	await click(first.getByText('确认全部退出', { exact: true }))
	await expect(first.locator('#password')).toBeVisible()
	await expect(tab.locator('#password')).toBeVisible()
	await expect(tab.locator('[data-card]')).toHaveCount(0)
	await tab.reload()
	await expect(tab.locator('#password')).toBeVisible()
	await expect(tab.locator('.remember')).toHaveCount(0)
	assert.ok(
		(await primary.cookies()).every(
			(c) => !['__Host-aster_device_accounts', 'vikunja_refresh_token'].includes(c.name),
		),
	)
	await board(other)
	await verifyCookies(second)
	for (const name of ['account-sessions', 'remember', 'forget', 'switch', 'clear'])
		assert.ok(
			calls.some(([type, status]) => type === name && status >= 200 && status < 300),
			name,
		)
	assert.deepEqual(errors, [])
	console.log('PASS forget, switch back, clear, forced reload and other device isolation', ENGINE, width)
} catch (error) {
	console.log('Account API statuses only', calls, errors)
	throw error
} finally {
	await browser.close()
}
