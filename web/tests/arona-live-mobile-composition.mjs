import assert from 'node:assert/strict'
import { join } from 'node:path'
import { expect as baseExpect } from '@playwright/test'
import { base, browser, chats, engine, english, evidence, login, sameOrigin, users } from './arona-flow-lab.mjs'

const expect = baseExpect.configure({ timeout: 12_000 })
const context = await browser.newContext({
	baseURL: base, locale: 'en', viewport: { width: 320, height: 844 },
	isMobile: engine !== 'firefox', hasTouch: true, serviceWorkers: 'block', colorScheme: 'dark',
})
const page = await context.newPage()
const phases = []
const issues = []
const assetFailures = []
const creates = []
const sends = []
const button = (parent, name) => parent.getByRole('button', { name, exact: true })
const input = page.locator('#main-content .ar-composer textarea')
const landing = page.locator('#main-content .ar-landing')
const welcome = page.locator('.ar-welcome')
const cues = page.getByRole('group', { name: 'Suggested prompts', exact: true })
const config = page.getByRole('dialog', { name: 'Profile and model', exact: true })
const scenarios = page.getByRole('dialog', { name: 'Scenarios and preferences', exact: true })
const html = page.locator('html')
const loginField = page.locator('input[autocomplete=username]')
const draft = Array.from({ length: 16 }, (_, index) =>
	'Line ' + String(index + 1).padStart(2, '0') + ' keeps the mobile reader draft.').join('\n')
const shade = (locator) => locator.evaluate((node) => {
	// Resolve CSS colors through the browser so transparent field backgrounds
	// are measured against the visible parent instead of opaque black.
	const canvas = document.createElement('canvas')
	canvas.width = canvas.height = 1
	const draw = canvas.getContext('2d')
	const pixel = (color) => {
		draw.clearRect(0, 0, 1, 1)
		draw.fillStyle = color
		draw.fillRect(0, 0, 1, 1)
		return Array.from(draw.getImageData(0, 0, 1, 1).data)
	}
	let background
	for (let element = node; element; element = element.parentElement) {
		const value = pixel(getComputedStyle(element).backgroundColor)
		if (value[3] >= 220) {
			background = value
			break
		}
	}
	const text = pixel(getComputedStyle(node).color)
	const luminance = (values) => values.slice(0, 3).map((value) => {
		const c = value / 255
		return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4
	}).reduce((sum, c, i) => sum + c * [0.2126, 0.7152, 0.0722][i], 0)
	if (!background) throw new Error('No opaque background measured')
	const levels = [luminance(background), luminance(text)].sort((a, b) => a - b)
	return { sum: background[0] + background[1] + background[2], contrast: (levels[1] + 0.05) / (levels[0] + 0.05) }
})
page.setDefaultTimeout(13_000)
page.on('pageerror', (err) => issues.push(err.name))
// Keep diagnostics limited to static paths, never query fields, headers or message content.
function failedAsset(request, reason) {
	const url = new URL(request.url())
	if (url.origin !== base || !/^\/assets\/[\w./-]+\.(?:css|m?js)$/.test(url.pathname)) return
	assetFailures.push([url.pathname, reason])
}
page.on('requestfailed', (request) => {
	const code = request.failure()?.errorText?.match(/^(?:net::)?ERR_[A-Z_]+/)?.[0]
	failedAsset(request, code ?? 'network')
})
page.on('response', (response) => {
	const request = response.request()
	const path = new URL(request.url()).pathname
	const mime = (response.headers()['content-type'] ?? '').split(';')[0]
	const allowed = path.endsWith('.css') ? ['text/css'] : ['application/javascript', 'text/javascript']
	if (response.status() >= 300 || !allowed.includes(mime))
		failedAsset(request, { status: response.status(), mime: /^[\w.+-]+\/[\w.+-]+$/.test(mime) ? mime : 'other' })
})
page.on('request', (request) => {
	if (request.method() !== 'POST') return
	const path = new URL(request.url()).pathname
	if (path === chats) creates.push(request.postDataJSON())
	if (path.startsWith(chats + '/') && path.endsWith('/messages')) sends.push(request.postDataJSON())
})

const visibleAboveKeyboard = (target) => target.evaluate((node) => {
	const bounds = node.getBoundingClientRect()
	const viewport = window.visualViewport
	return bounds.y >= viewport.offsetTop - 1 && bounds.bottom <= viewport.offsetTop + viewport.height + 1
		&& bounds.x >= -1 && bounds.right <= innerWidth + 1
})

const configure = button(page, 'Choose profile and model')

async function configOpen() {
	await configure.click()
	await expect(config).toBeVisible()
}

async function configClose() {
	await button(config, 'Close').click()
	await expect(config).toBeHidden()
	await expect(configure).toBeFocused()
}

async function accountMenu(width) {
	if (width <= 760) {
		await button(page, 'Conversation history').click()
		await button(page.getByRole('dialog', { name: 'History', exact: true }), 'Open Astering menu').click()
		await button(page.getByRole('dialog', { name: 'Navigation', exact: true }), 'Account and display').click()
	} else {
		await button(page, 'Account and display').click()
	}
	return page.getByRole('dialog', { name: 'Account and display', exact: true })
}

async function theme(value, width) {
	const account = await accountMenu(width)
	await account.getByRole('combobox', { name: 'Theme', exact: true }).selectOption(value)
	await expect(html).toHaveAttribute('data-tone', value)
	await page.keyboard.press('Escape')
	await expect(account).toBeHidden()
	if (width <= 760) await page.keyboard.press('Escape')
}

try {
	await sameOrigin(context, issues)
	await english(page, users[0].uid)
	const headers = await login(context, users[0])
	// A browser can keep its keyboard open while navigating to the reader.
	// Simulate the smaller visual viewport before any application code runs.
	await page.addInitScript(() => {
		const events = []
		window.asteringLoadSignals = events
		addEventListener('securitypolicyviolation', () => events.push('blocked by policy'))
		addEventListener('vite:preloadError', (event) => {
			events.push(/preload CSS/i.test(event.payload?.message ?? '') ? 'CSS preload' : 'module import')
		})
		addEventListener('error', (event) => {
			if (event.target instanceof HTMLLinkElement) events.push('link')
			if (event.target instanceof HTMLScriptElement) events.push('script')
		}, true)
		Object.defineProperties(visualViewport, {
			height: { configurable: true, value: 430 },
			offsetTop: { configurable: true, value: 18 },
		})
	})
	await page.goto(base + '/ai', { waitUntil: 'domcontentloaded' })
	const moduleIssue = page.locator('[data-module-issue]')
	await loginField.or(input).or(moduleIssue).first().waitFor()
	assert.equal(await moduleIssue.isVisible(), false, 'Reader module failed to open')
	if (await loginField.isVisible()) {
		await loginField.fill(users[0].username)
		await page.locator('#password').fill(users[0].password)
		await page.locator('button[type=submit]').click()
	}
	await expect(html).toHaveAttribute('data-tone', 'dark')
	await expect(welcome).toBeVisible()
	await expect.poll(() => visibleAboveKeyboard(input)).toBe(true)
	await expect.poll(() => visibleAboveKeyboard(configure)).toBe(true)
	await page.screenshot({ path: join(evidence, 'mobile-existing-keyboard-320.png') })
	await page.evaluate(() => {
		delete visualViewport.height
		delete visualViewport.offsetTop
		visualViewport.dispatchEvent(new Event('resize'))
	})
	await expect.poll(() => input.evaluate((node) => node.getBoundingClientRect().bottom > 470)).toBe(true)
	phases.push('already open keyboard on entry and fully restored viewport after dismissal')
	await expect(cues.getByRole('button')).toHaveCount(4)
	await page.screenshot({ path: join(evidence, 'mobile-dark-welcome-320.png') })
	await button(cues, 'Break down a goal').tap()
	await expect(input).toHaveValue(/^Break this goal into concrete tasks/)
	await expect(input).toBeFocused()
	await configOpen()
	const profile = config.getByRole('combobox', { name: 'Profile', exact: true })
	await expect(profile).toHaveValue('full')
	await expect(config.locator('[data-delegate]')).toBeChecked()
	await profile.selectOption('ask')
	await configClose()
	await input.fill('')
	await button(cues, 'Plan today').tap()
	await expect(input).toHaveValue('List my unfinished tasks and suggest a plan for today based on their priority.')
	await expect(input).toBeFocused()
	assert.equal(await input.evaluate((node) => node.selectionStart), (await input.inputValue()).length)
	await configOpen()
	await expect(config.getByText('Read and propose changes only.', { exact: true })).toBeVisible()
	await expect(profile).toHaveValue('ask')
	await configClose()
	await input.fill('')
	await expect(input).toHaveValue('')
	const cue = cues.getByRole('button', { name: /Create a task/ })
	await expect(cue).not.toContainText('Review each')
	await cue.tap()
	await expect(input).toBeFocused()
	await expect(input).toHaveValue(/^Create a task to write/)
	await configOpen()
	await expect(profile).toHaveValue('ask')
	await expect(config.getByText('Read and propose changes only.', { exact: true })).toBeVisible()
	await expect(config.locator('[data-delegate]')).not.toBeChecked()
	await profile.selectOption('plan')
	await expect(config.getByText('Review each proposed change.', { exact: true })).toBeVisible()
	await expect(profile).toHaveValue('plan')
	await profile.selectOption('ask')
	await configClose()
	assert.deepEqual(creates, [])
	assert.deepEqual(sends, [])
	assert.equal(new URL(page.url()).search, '')
	phases.push('dark 320px welcome, cues retain full and Ask, explicit review mode, no conversation created')

	await page.setViewportSize({ width: 390, height: 844 })
	await input.fill(draft)
	await input.focus()
	const original = await input.elementHandle()
	assert.ok(original)
	await page.evaluate(() => {
		Object.defineProperties(visualViewport, {
			height: { configurable: true, value: 420 },
			offsetTop: { configurable: true, value: 18 },
		})
		visualViewport.dispatchEvent(new Event('resize'))
	})
	await expect.poll(() => visibleAboveKeyboard(input)).toBe(true)
	assert.ok(await input.evaluate((node) => node.scrollHeight > node.clientHeight))
	assert.ok(await landing.evaluate((node) => node.clientHeight > 140))
	await page.screenshot({ path: join(evidence, 'mobile-long-draft-keyboard-390.png') })
	await configOpen()
	await expect.poll(() => visibleAboveKeyboard(config)).toBe(true)
	await config.getByRole('combobox', { name: 'Model', exact: true }).selectOption('arona-mobile-alternate')
	await configClose()
	await expect(input).toHaveValue(draft)
	assert.ok(await input.evaluate((node, before) => node === before, original))
	await original.dispose()
	const send = button(page, 'Send')
	await expect.poll(() => visibleAboveKeyboard(send)).toBe(true)
	await send.tap()
	await expect(page.getByText('The complete mobile draft arrived at the alternate model.', { exact: true })).toBeVisible()
	assert.equal(creates.length, 1)
	assert.equal(sends.length, 1)
	assert.equal(sends[0].message, draft)
	assert.equal(sends[0].mode, 'read')
	assert.equal(sends[0].connection_id, 'arona-mobile-alternate')
	const id = new URL(page.url()).searchParams.get('chat')
	assert.ok(id)
	await expect.poll(async () => {
		const result = await context.request.get(chats + '/' + id, { headers })
		assert.equal(result.status(), 200)
		const { turns } = await result.json()
		return turns.map(({ prompt, status }) => [prompt, status])
	}).toEqual([[draft, 'completed']])
	await expect(input).toHaveValue('')
	await page.evaluate(() => {
		delete visualViewport.height
		delete visualViewport.offsetTop
		visualViewport.dispatchEvent(new Event('resize'))
	})
	phases.push('390px panned keyboard viewport kept long draft, alternate model and true submission reachable')

	for (const width of [320, 390, 1440]) {
		await page.setViewportSize({ width, height: 900 })
		for (const tone of ['dark', 'stars']) {
			await theme(tone, width)
			await expect(page.getByText('The complete mobile draft arrived at the alternate model.', { exact: true })).toBeVisible()
			await configOpen()
			const settings = button(config, 'Scenarios, permissions and preferences…')
			await settings.click()
			await expect(scenarios).toBeVisible()
			const permission = button(scenarios.getByRole('group', { name: 'Permission', exact: true }), 'Read only')
			await expect(permission).toBeVisible()
			const field = scenarios.getByRole('combobox', { name: 'Model', exact: true }).first()
			await expect(field).toHaveValue('arona-mobile-alternate')
			await expect(scenarios.getByText('Changes have not been saved.', { exact: true })).toHaveCount(0)
			assert.ok((await shade(scenarios)).sum < 300, 'preference panel needs a dark background')
			const colors = await shade(field)
			assert.ok(colors.sum < 300 && colors.contrast >= 4.5, 'preference field needs a readable dark contrast')
			await page.screenshot({ path: join(evidence, 'mobile-theme-' + tone + '-' + width + '.png') })
			await page.keyboard.press('Escape')
			await expect(scenarios).toBeHidden()
			await expect(config).toBeVisible()
			await expect(settings).toBeFocused()
			if (width === 320 && tone === 'dark') {
				await settings.click()
				await field.selectOption('arona-fixture')
				await expect(scenarios.getByText('Changes have not been saved.', { exact: true })).toBeVisible()
				const dismiss = page.waitForEvent('dialog').then((warning) => {
					assert.equal(warning.type(), 'confirm')
					assert.equal(warning.message(), 'Discard unapplied changes?')
					return warning.dismiss()
				})
				await Promise.all([dismiss, page.keyboard.press('Escape')])
				await expect(field).toHaveValue('arona-fixture')
				const discard = page.waitForEvent('dialog').then((warning) => {
					assert.equal(warning.message(), 'Discard unapplied changes?')
					return warning.accept()
				})
				await Promise.all([discard, page.keyboard.press('Escape')])
				await expect(scenarios).toBeHidden()
			}
			await expect(config.getByRole('combobox', { name: 'Model', exact: true })).toHaveValue('arona-mobile-alternate')
			await configClose()
			const body = page.getByText('The complete mobile draft arrived at the alternate model.', { exact: true })
			const textColors = await shade(body)
			assert.ok(textColors.sum < 300 && textColors.contrast >= 4.5, 'saved reply needs a readable dark contrast')
			assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
		}
	}
	phases.push('dark and Starlight controls readable at all three widths, only actual preference edits prompt')

	await page.setViewportSize({ width: 390, height: 844 })
	await page.goto(base + '/ai', { waitUntil: 'domcontentloaded' })
	await expect(welcome).toBeVisible()
	const account = await accountMenu(390)
	await account.getByRole('combobox', { name: 'Theme', exact: true }).selectOption('dark')
	await button(account, '简体中文').tap()
	await expect(html).toHaveAttribute('lang', 'zh-CN')
	await expect(html).toHaveAttribute('data-tone', 'dark')
	await page.keyboard.press('Escape')
	await page.keyboard.press('Escape')
	await expect(page.locator('dialog[open]')).toHaveCount(0)
	await expect(welcome.getByRole('heading', { name: '今天想从哪儿开始？', exact: true })).toBeVisible()
	const chinese = Array.from({ length: 16 }, (_, index) => '第' + (index + 1) + '行：保留这份未发送的草稿。').join('\n')
	await input.fill(chinese)
	await page.setViewportSize({ width: 390, height: 420 })
	await expect(input).toHaveValue(chinese)
	await expect.poll(() => visibleAboveKeyboard(input)).toBe(true)
	assert.ok(await input.evaluate((node) => node.scrollHeight > node.clientHeight))
	assert.ok(await landing.evaluate((node) => node.clientHeight > 140))
	assert.ok(await input.evaluate((node) => node.closest('.ar-draft').getBoundingClientRect().height <= 210))
	assert.deepEqual([creates.length, sends.length], [1, 1])
	await page.screenshot({ path: join(evidence, 'mobile-dark-chinese-long-draft-390.png') })
	assert.deepEqual(issues, [])
	console.log('PASS dark welcome and scrolling Chinese draft, full English draft sent with the selected model, readable dark/Starlight controls and confirmed preference edits', engine)
} catch (error) {
	console.error('Completed mobile composition stages:', phases)
	console.error('Failed static requests:', assetFailures.slice(0, 12), 'Page errors:', issues)
	console.error('Load signals:', await page.evaluate(() => window.asteringLoadSignals?.slice(0, 12)).catch(() => []))
	await page.screenshot({ path: join(evidence, 'mobile-composition-failure.png') }).catch(() => {})
	throw error
} finally {
	await browser.close()
}
