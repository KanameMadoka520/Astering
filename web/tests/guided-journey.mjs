/** Isolated replay with disposable .81 and candidate accounts. No provider requests. */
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
assert.ok(['legacy', 'candidate'].includes(variant))
const legacy = variant === 'legacy'
const width = { chromium: 1366, firefox: 320, webkit: 390 }[engine]
const mobile = width < 500
const expect = baseExpect.configure({ timeout: 9500 })
const browser = await { chromium, firefox, webkit }[engine].launch({
	executablePath: process.env.BROWSER_PATH,
})
const context = await browser.newContext({
	locale: 'en',
	viewport: { width, height: width === 320 ? 568 : 844 },
	hasTouch: mobile,
	isMobile: engine === 'webkit',
	serviceWorkers: 'block',
})
const page = await context.newPage()
const writes = [],
	errors = [],
	external = []
const dialog = page.locator(legacy ? 'dialog.guided-tour[open]' : 'dialog[data-guide-overlay][open]')
const opener = page
	.locator(legacy ? '[data-tour="guide-help"]:visible' : '[data-global-guide]:visible')
	.first()
const menu = page.getByRole('button', { name: 'Open navigation', exact: true })
const welcome = page.locator(legacy ? '.guide-welcome' : '.welcome')
const index = dialog.locator(legacy ? '.guide-choice' : '.topic')
const panel = dialog.locator(legacy ? '.guide-panel' : 'section')
const spot = dialog.locator(legacy ? '.guide-shade > rect[stroke="white"]' : '.spot')
const click = async (button) => (mobile ? button.tap() : button.click())
const press = (key) => page.keyboard.press(key)
const topics = ['basics', 'ai', 'showcase']
const targets = [
	[
		'nav a[href="/"]',
		'nav a[href="/projects"]',
		'[data-global-search]',
		'nav a[href="/tasks/by/upcoming"]',
		'nav a[href="/teams"]',
		'[data-global-search]',
		'nav a[href="/ai"]',
		'.mast .identity',
		'[data-global-guide]',
	],
	[
		'[data-ai-tab]',
		'[data-connection-add]',
		'.ar-settings .ar-ui-fields select',
		'[data-mcp-tab]',
		'.ar-desk [data-scenarios],.ar-desk .ar-profile',
		'.ar-desk .ar-composer .dictation-control',
		'.ar-desk .ar-composer',
	],
	[
		'.showcase-editor .summary',
		'.showcase-editor nav button:first-child',
		'.showcase-editor nav button:nth-child(2)',
		'.showcase-editor nav button:nth-child(4)',
		'.showcase-editor footer .action.solid',
		'.showcase-editor footer .action.primary',
	],
]
let stage = 'startup'
const shot = (name) => page.screenshot({ path: join(folder, name + '-' + width + '.png') })
async function signIn(username) {
	const response = await context.request.post(base + '/api/v2/login', { data: { username, password } })
	assert.equal(response.status(), 200)
	const { token } = await response.json()
	assert.ok(token)
	if (legacy) {
		if (username === 'reader')
			await context.addInitScript(
				({ token, base }) => {
					if (localStorage.getItem('token') !== null) return
					localStorage.setItem('API_URL', base)
					localStorage.setItem('token', token)
				},
				{ token, base },
			)
		else await page.evaluate((token) => localStorage.setItem('token', token), token)
	}
	await page.goto(base + '/', { waitUntil: 'domcontentloaded' })
	await expect(welcome).toBeVisible()
}
async function open() {
	if (!legacy && mobile) await click(menu)
	await click(opener)
	await expect(dialog).toBeVisible()
	await expect(index).toHaveCount(3)
}
async function close(check = true) {
	await press('Escape')
	await expect(dialog).toHaveCount(0)
	if (check && (!legacy || !mobile)) await expect(!legacy && mobile ? menu : opener).toBeFocused()
	if (mobile)
		await expect(page.locator(legacy ? '.menu-container.is-active' : 'dialog.side[open]')).toHaveCount(0)
}
async function geometry(selector) {
	return page.evaluate(
		({ selector, legacy }) => {
			const root = document.querySelector(
				legacy ? 'dialog.guided-tour[open]' : 'dialog[data-guide-overlay][open]',
			)
			const p = root?.querySelector(legacy ? '.guide-panel' : 'section')?.getBoundingClientRect()
			const b = root
				?.querySelector(legacy ? '.guide-shade > rect[stroke="white"]' : '.spot')
				?.getBoundingClientRect()
			if (!p || !b) return 'missing'
			if (p.x < -1 || p.y < -1 || p.right > innerWidth + 1 || p.bottom > innerHeight + 1)
				return 'panel-clipped'
			if (
				Math.min(p.right, b.right) - Math.max(p.x, b.x) > 2 &&
				Math.min(p.bottom, b.bottom) - Math.max(p.y, b.y) > 2
			)
				return 'overlap'
			if (!legacy) {
				const boxes = Array.from(document.querySelectorAll(selector), (el) =>
					el.getBoundingClientRect(),
				).filter((r) => r.height > 0 && r.width > 0)
				if (
					!boxes.some(
						(r) =>
							r.x < innerWidth &&
							r.y < innerHeight &&
							r.right > 0 &&
							r.bottom > 0 &&
							Math.abs(Math.max(3, r.left - 4) - b.x) < 2 &&
							Math.abs(Math.max(3, r.top - 4) - b.y) < 2 &&
							Math.abs(Math.min(innerWidth - 3, r.right + 4) - b.right) < 2 &&
							Math.abs(Math.min(innerHeight - 3, r.bottom + 4) - b.bottom) < 2,
					)
				)
					return 'wrong-target'
			}
			return 'ready'
		},
		{ selector, legacy },
	)
}
async function step(t, i) {
	const n = targets[t].length
	stage = topics[t] + '-' + (i + 1)
	await expect(dialog.locator(legacy ? '.guide-progress' : '.digits')).toHaveText(
		legacy ? 'Step ' + (i + 1) + ' of ' + n : i + 1 + ' / ' + n,
	)
	await expect(spot).toBeVisible()
	await expect.poll(() => geometry(targets[t][i]), { timeout: 4800 }).toBe('ready')
	if (!legacy) {
		await expect(dialog.locator('progress')).toHaveAttribute('value', String(i + 1))
		await expect(dialog.locator('progress')).toHaveAttribute('max', String(n))
	}
}
async function complete(t) {
	await click(index.nth(t))
	for (let i = 0; i < targets[t].length; i++) {
		await step(t, i)
		if (!legacy && (i === 0 || (t === 1 && i >= 4))) await shot(stage)
		const next = dialog.getByRole('button', {
			name: i + 1 === targets[t].length ? 'Finish' : 'Next',
			exact: true,
		})
		await click(next)
	}
	await expect(index).toHaveCount(3)
	await expect(
		legacy ? index.nth(t).locator('.guide-completed') : index.nth(t).getByText('Replay', { exact: true }),
	).toBeVisible()
	await click(index.nth(t))
	await step(t, 0)
	await close()
	console.log('PASS', variant, engine, width, topics[t], targets[t].length, 'steps and replay')
}
async function keyboard() {
	await open()
	await click(index.nth(1))
	for (let i = 0; i < 5; i++) {
		await step(1, i)
		if (i < 4) await press('ArrowRight')
	}
	assert.equal(new URL(page.url()).pathname, '/ai')
	await press('ArrowLeft')
	await step(1, 3)
	assert.equal(new URL(page.url()).pathname, '/user/settings/ai')
	stage = 'key-control'
	await press('ControlOrMeta+k')
	await expect(
		page.locator(legacy ? '.quick-actions' : 'dialog[open]:not(.side):not([data-guide-overlay])'),
	).toHaveCount(0)
	for (const key of ['Tab', 'Shift+Tab'])
		for (let i = 0; i < 8; i++) {
			await press(key)
			assert.ok(await dialog.evaluate((el) => el.contains(document.activeElement)))
		}
	await close()
	console.log('PASS forward/backward by key, modal focus and shortcut isolation')
}
async function unavailable() {
	stage = 'missing-target'
	await page.goto(base + '/', { waitUntil: 'domcontentloaded' })
	await open()
	const attribute = legacy ? 'data-tour' : 'href'
	const links = page.locator(legacy ? '[data-tour="nav-overview"]' : 'nav a[href="/"]')
	assert.ok(await links.count())
	await links.evaluateAll(
		(elements, attribute) =>
			elements.forEach((element) => {
				element.dataset.delayedAnchor = 'true'
				element.removeAttribute(attribute)
			}),
		attribute,
	)
	await click(index.nth(0))
	await expect(
		dialog.getByText(legacy ? /This area is unavailable/ : /This control is not available/),
	).toBeVisible()
	if (!legacy) {
		stage = 'late-arrival'
		await page.locator('[data-delayed-anchor]').evaluateAll((els) =>
			els.forEach((el) => {
				el.setAttribute('href', '/')
				delete el.dataset.delayedAnchor
				el.parentElement.insertBefore(el, el.nextSibling)
			}),
		)
		await step(0, 0)
		await expect(dialog.getByText(/This control is not available/)).toHaveCount(0)
	}
	await click(dialog.getByRole('button', { name: 'Next', exact: true }))
	await step(0, 1)
	await close()
	stage = 'abort'
	await page.route('**/api/v2/ai/settings', (r) => r.fulfill({ status: 503, json: {} }))
	await open()
	await click(index.nth(1))
	await press('Escape')
	await expect(dialog).toHaveCount(0)
	await expect(page.locator('dialog[open]')).toHaveCount(0)
	console.log('PASS absent target, next, escape on unavailable settings')
}
try {
	page.setDefaultTimeout(13_000)
	await context.route('**/*', (route) => {
		const r = route.request(),
			u = new URL(r.url())
		if (u.origin !== base) {
			external.push(r.resourceType())
			return route.abort()
		}
		if (
			u.pathname.startsWith('/api/') &&
			!['GET', 'HEAD', 'OPTIONS'].includes(r.method()) &&
			!['/api/v2/user/token/refresh'].includes(u.pathname)
		)
			writes.push([r.method(), u.pathname.split('/').slice(0, 4).join('/')])
		return route.continue()
	})
	page.on('pageerror', (e) => errors.push(e.name))
	await signIn('reader')
	stage = 'welcome'
	await click(
		page.getByRole('button', {
			name: legacy ? 'Dismiss this welcome message' : 'Dismiss tour tip',
			exact: true,
		}),
	)
	await page.reload({ waitUntil: 'domcontentloaded' })
	await open()
	await expect(welcome).toHaveCount(0)
	if (!legacy) await shot('guide')
	await close()
	for (let t = 0; t < 3; t++) {
		await open()
		await complete(t)
	}
	await page.reload({ waitUntil: 'domcontentloaded' })
	await open()
	await expect(
		legacy ? index.locator('.guide-completed') : dialog.getByText('Replay', { exact: true }),
	).toHaveCount(3)
	await close()
	await keyboard()
	if (!mobile) await unavailable()
	stage = 'switch-account'
	await signIn('mapper')
	await expect(welcome).toContainText(legacy ? '花几分钟' : '指南')
	if (!legacy) {
		await click(welcome.locator('.learn'))
		await expect(dialog).toHaveAccessibleName('使用指南')
		await expect(dialog.getByText('重播', { exact: true })).toHaveCount(0)
		await shot('guide-zh')
		await close(false)
		await expect(mobile ? page.getByRole('button', { name: '打开导航', exact: true }) : opener).toBeFocused()
	}
	stage = 'isolation'
	assert.deepEqual(errors, [])
	assert.deepEqual(external, [])
	assert.deepEqual(writes, [])
	console.log('PASS welcome and replay saved only for the first account, no writes or external calls')
} catch (err) {
	await shot('failure').catch(() => undefined)
	console.log(
		'FAIL',
		stage,
		err.name,
		err.stack
			?.split('\n')
			.filter((line) => line.includes('guided-journey.mjs'))
			.slice(-3),
		errors,
		external,
		writes,
	)
	if (await panel.count())
		console.log(
			'Position check',
			await geometry(targets[0][0]),
			await panel.boundingBox(),
			(await spot.count()) ? await spot.boundingBox() : null,
		)
	process.exitCode = 1
} finally {
	await browser.close()
}
