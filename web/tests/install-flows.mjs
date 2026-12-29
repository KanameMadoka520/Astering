/** Isolation only. Two real web app sessions, registration and worker handoff. */
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { chromium, firefox, webkit, expect as baseExpect } from '@playwright/test'
import { viewOrigin } from './view-origin.mjs'
import { workerVersion } from './worker-version.mjs'
import { coldSameVersion, instrument, versionReplies, olderReplies, silentRefresh } from './update-fences.mjs'
const {
	LAB_ORIGIN: target,
	LAB_DATABASE: db,
	APP_EVIDENCE: folder,
	APP_VERSION: variant,
	SYNTHETIC_LAB_LOGIN: password, APP_INSTALL_CASE: suite,
	ENGINE: engine,
} = process.env
assert.ok(!process.env.DATABASE_URL && password && folder)
assert.match(db, /^rehearsal_[0-9a-f]{12}_b$/)
assert.match(target, /^http:\/\/127\.0\.0\.1:\d+$/)
assert.ok(['legacy', 'candidate'].includes(variant))
const legacy = variant === 'legacy'
delete process.env.SYNTHETIC_LAB_LOGIN
const expect = baseExpect.configure({ timeout: 18000 })
const browser = await { chromium, firefox, webkit }[engine].launch({
	executablePath: process.env.BROWSER_PATH,
})
const build = {}
const proxy = await viewOrigin(target, build)
const base = proxy.origin
const next = 'v99.0.0-aster.1'
const chip = legacy ? '.add-to-home-screen' : '[data-home-install=home]'
const update = legacy ? '.update-notification' : '.release'
async function start(width, allow = false) {
	const context = await browser.newContext({
		locale: 'en',
		viewport: { width, height: width < 700 ? 750 : 840 },
		hasTouch: width < 700,
		isMobile: width < 700 && engine !== 'firefox',
		serviceWorkers: allow ? 'allow' : 'block',
	})
	if (legacy)
		await context.addInitScript((base) => {
			if (location.origin === base) localStorage.setItem('API_URL', base)
		}, base)
	const page = await context.newPage()
	page.setDefaultTimeout(15500)
	const errors = [],
		external = []
	let documents = 0
	page.on('pageerror', (err) => {
		errors.push(err.name)
		console.log('page error', err.name)
	})
	page.on('request', (req) => {
		const url = new URL(req.url())
		if (req.resourceType() === 'document') documents++
		if (['https:', 'http:'].includes(url.protocol) && url.origin !== base) external.push(req.resourceType())
	})
	const shot = (name) => page.screenshot({ path: join(folder, name + '.png'), animations: 'disabled' })
	async function login() {
		await page.goto(base + '/login', { waitUntil: 'domcontentloaded' })
		await expect(page.locator(legacy ? '#username' : 'input[autocomplete=username]')).toBeVisible()
		await expect(page.locator(chip)).toHaveCount(0)
		await expect(page.locator(update)).toHaveCount(0)
	}
	async function enter() {
		await page.locator(legacy ? '#username' : 'input[autocomplete=username]').fill('navigator')
		const secret = page.locator('input[type=password]').first()
		await secret.fill(password)
		const [response] = await Promise.all([
			page.waitForResponse((response) =>
				new URL(response.url()).pathname === '/api/v2/login' && response.request().method() === 'POST',
			),
			page.locator(legacy ? '.login-submit' : 'button[type=submit].primary').first().click(),
		])
		if (!response.ok()) {
			await secret.fill('')
			throw Error('Synthetic login returned HTTP ' + response.status())
		}
		await expect(page).toHaveURL(base + '/')
		await expect(
			page.locator(legacy ? 'button.menu-show-button:visible' : '.identity:visible').first(),
		).toBeVisible()
	}
	async function finish(name, maxDocs = 1) {
		assert.deepEqual(errors, [])
		assert.deepEqual(external, [])
		assert.equal(documents, maxDocs)
		console.log('PASS', variant, engine, width, name)
		await context.close()
	}
	return { context, page, shot, login, enter, finish }
}
async function account() {
	const { page, login, enter, shot, finish } = await start(375)
	await login()
	if (legacy)
		await page.evaluate((version) => {
			const registration = {
				waiting: {
					postMessage(message, ports) {
						if (message === 'getVersion') ports?.[0].postMessage({ version })
					},
				},
			}
			Object.defineProperty(navigator.serviceWorker, 'getRegistration', {
				value: async () => registration,
				configurable: true,
			})
			document.dispatchEvent(new CustomEvent('swUpdated', { detail: registration }))
		}, next)
	await enter()
	await expect(page.locator(chip)).toBeVisible()
	if (legacy) {
		await expect(page.locator(update)).toContainText(next)
		await shot('signed-in')
		await olderReplies(page, expect, update, (await (await fetch(target + '/api/v2/info')).json()).version)
		await finish('old prompt + update delayed until login')
		return
	}
	await page.locator(chip + ' .action').click()
	await expect(page.locator(chip + ' [role=status]')).toContainText(/Share|browser menu/)
	await shot('home-screen')
	await page.locator(chip + ' .icon-key').click()
	await expect(page.locator(chip)).toHaveCount(0)
	await page.reload({ waitUntil: 'domcontentloaded' })
	await page.locator('.identity').click()
	const install = page.locator('[data-home-install=settings]')
	await expect(install).toBeVisible()
	await expect(page.locator(chip)).toHaveCount(0)
	await page.evaluate(() => {
		window.promptCount = 0
		function fire(outcome) {
			const event = new Event('beforeinstallprompt', { cancelable: true })
			event.prompt = async () => {
				window.promptCount++
			}
			event.userChoice = Promise.resolve({ outcome })
			window.dispatchEvent(event)
			return event.defaultPrevented
		}
		window.firePrompt = fire
	})
	assert.ok(await page.evaluate(() => window.firePrompt('dismissed')))
	await install.locator('button').click()
	await expect.poll(() => page.evaluate(() => window.promptCount)).toBe(1)
	await expect(install).toBeVisible()
	await install.locator('button').click()
	await expect(install.locator('p')).toBeVisible()
	assert.equal(await page.evaluate(() => window.promptCount), 1)
	await install.locator('button').click()
	assert.ok(await page.evaluate(() => window.firePrompt('accepted')))
	await install.locator('button').click()
	await expect(install).toHaveCount(0)
	assert.equal(await page.evaluate(() => window.promptCount), 2)
	await finish('home tip, browser fallback, dismissed preference, one-shot synthetic install prompt', 2)
}
async function silent() {
	const { page, login, enter, finish } = await start(320)
	await page.addInitScript(() => Object.defineProperty(navigator, 'standalone', { value: true }))
	await login()
	await enter()
	await expect(page.locator(chip)).toHaveCount(0)
	await page.locator('.identity').click()
	await expect(page.locator('[data-home-install]')).toHaveCount(0)
	await finish('standalone suppresses both installation prompts')
}
async function installWaiting(page, javascript, version) {
	build.worker = javascript
	await page.evaluate(async () => {
		const reg = await navigator.serviceWorker.getRegistration('/')
		window.prior = reg.waiting
		await reg.update()
	})
	await page.waitForFunction(
		async () => {
			const reg = await navigator.serviceWorker.getRegistration('/')
			return reg.waiting && reg.waiting !== window.prior && reg.waiting.state === 'installed'
		},
		undefined,
		{ timeout: 15000 },
	)
	assert.equal(await page.evaluate(workerVersion, 'waiting'), version)
}
async function oldColdSameVersion() {
	const { context, page, login, enter, shot, finish } = await start(375, true)
	await login()
	await enter()
	await page.waitForFunction(() => navigator.serviceWorker.controller?.state === 'activated')
	const version = await page.evaluate(workerVersion)
	assert.match(version, /2\.7\.1-aster\.81/)
	const second = await context.newPage()
	await second.goto(base + '/login')
	await expect.poll(() => second.evaluate(workerVersion).catch(() => undefined)).toBe(version)
	await page.bringToFront()
	const response = await fetch(target + '/sw.js')
	assert.equal(response.status, 200)
	const script = instrument(await response.text())
	await installWaiting(page, script, version)
	await coldSameVersion(page, expect, update, page.locator('main h1').first())
	assert.equal(await page.evaluate(workerVersion, 'active'), version)
	assert.equal(await second.evaluate(workerVersion), version)
	await shot('cold-same-version')
	await finish('same-version worker queried after two fresh documents without a prompt or activation', 3)
	build.worker = undefined
}
async function applications() {
	const { context, page, login, enter, shot, finish } = await start(390, true)
	await login()
	const script = instrument(await (await fetch(target + '/sw.js')).text())
	const marker = await (await fetch(target + '/web-version.json')).json()
	const version = marker.version
	assert.ok(typeof version === 'string' && version !== next && script.includes(JSON.stringify(version)))
	await page.waitForFunction(() => navigator.serviceWorker.controller?.state === 'activated')
	assert.equal(await page.evaluate(workerVersion), version)
	let revision = 0
	async function replace(value) {
		await installWaiting(page,
			script.replace(JSON.stringify(version), JSON.stringify(value)) + '\n// revision ' + ++revision, value)
	}
	// Acquire a second controller while there is no waiting worker. Firefox
	// may otherwise promote a worker naturally when the last tab unloads.
	const second = await context.newPage()
	await second.goto(base + '/login')
	await expect.poll(() => second.evaluate(workerVersion).catch(() => undefined)).toBe(version)
	await page.bringToFront()
	await replace(next)
	await expect(page.locator(update)).toHaveCount(0)
	await enter()
	await expect(page.locator(update)).toContainText(next)
	await expect(page.locator(chip)).toHaveCount(0)
	await shot('web-update')
	await replace(version)
	await expect(page.locator(update)).toHaveCount(0)
	await expect(page.locator(chip)).toBeVisible()
	assert.equal(await page.evaluate(workerVersion), version)
	await second.evaluate(() => {
		const draft = document.createElement('textarea')
		draft.id = 'peer-draft'
		draft.value = 'unsent on second page'
		document.body.append(draft)
	})
	await page.bringToFront()
	await versionReplies(page, expect, update)
	await coldSameVersion(page, expect, update, page.locator('.identity:visible').first())
	assert.equal(await page.evaluate(workerVersion, 'active'), version)
	assert.equal(await second.evaluate(workerVersion), version)
	await shot('cold-same-version')
	await expect(second.locator('#peer-draft')).toHaveValue('unsent on second page')
	await replace(next)
	await expect(page.locator(update)).toContainText(next)
	await silentRefresh(page, expect, update)
	await expect(page.locator(update)).toContainText(next)
	await Promise.all([page.waitForEvent('load'), page.locator('.release .action').click()])
	await expect.poll(async () => await second.evaluate(workerVersion).catch(() => undefined)).toBe(next)
	await expect(second.locator('#peer-draft')).toHaveValue('unsent on second page')
	await expect(page.locator('.identity')).toBeVisible()
	await expect(page.locator(update)).toHaveCount(0)
	await finish('real waiting worker, two same-version reloads, silent/late replies, guarded activation and peer document', 4)
	build.worker = undefined
}
async function mobileUpdate() {
	const { page, login, enter, shot, finish } = await start(360, !legacy)
	await page.setViewportSize({ width: 360, height: 800 })
	await login()
	await enter()
	await expect(page.locator(update)).toHaveCount(0)
	if (legacy) {
		await page.evaluate((version) => {
			window.updateRequests = 0
			const registration = { waiting: { postMessage(message, ports) {
				if (message === 'getVersion') ports?.[0].postMessage({ version })
				if (message === 'skipWaiting') window.updateRequests++
			} } }
			document.dispatchEvent(new CustomEvent('swUpdated', { detail: registration }))
		}, next)
	} else {
		await page.waitForFunction(() => navigator.serviceWorker.controller?.state === 'activated')
		const version = await page.evaluate(workerVersion)
		const response = await fetch(target + '/sw.js')
		assert.equal(response.status, 200)
		const script = await response.text()
		assert.ok(script.includes(JSON.stringify(version)))
		await installWaiting(page, script.replace(JSON.stringify(version), JSON.stringify(next)), next)
		assert.equal(await page.evaluate(workerVersion), version)
	}
	const banner = page.locator(update)
	await expect(banner).toContainText(next)
	const action = banner.locator('button').first()
	await expect(action).toBeVisible()
	const { x, y, width, height } = await action.boundingBox()
	assert.ok(x >= 0 && x + width <= 361 && y >= 0 && y + height <= 801)
	assert.ok(await page.evaluate(() => innerWidth === 360 && document.documentElement.scrollWidth <= 361))
	await shot('mobile-update-prompt')
	if (legacy) {
		await action.tap()
		await expect.poll(() => page.evaluate(() => window.updateRequests)).toBe(1)
	} else {
		await Promise.all([page.waitForEvent('load'), action.tap()])
		await expect.poll(() => page.evaluate(workerVersion).catch(() => undefined)).toBe(next)
	}
	await expect(banner).toHaveCount(0)
	assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1))
	await shot('mobile-update-dismissed')
	await finish('360px update prompt fits, a single explicit touch requests activation', legacy ? 1 : 2)
	build.worker = undefined
}
try {
	if (suite === 'mobile-update') await mobileUpdate()
	else {
		await account()
		if (legacy) await oldColdSameVersion()
		else {
			await silent()
			await applications()
		}
	}
} finally {
	await browser.close()
	proxy.close()
}
