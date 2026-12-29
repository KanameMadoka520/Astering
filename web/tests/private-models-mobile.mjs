import assert from 'node:assert/strict'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { expect as baseExpect } from '@playwright/test'
import { api, base, browser, engine, english, evidence, login, sameOrigin, users } from './arona-flow-lab.mjs'

const expect = baseExpect.configure({ timeout: 12_000 })
const width = Number(process.env.MODEL_MOBILE_WIDTH)
const mode = process.env.MODEL_MOBILE_MODE
assert.ok([320, 360, 390].includes(width) && mode?.endsWith('/peer/mode'))
const context = await browser.newContext({
	baseURL: base,
	locale: 'en',
	viewport: { width, height: 730 },
	serviceWorkers: 'block',
	hasTouch: true,
	isMobile: engine !== 'firefox',
})
const issues = []
await sameOrigin(context, issues)
await context.routeWebSocket(
	(url) => url.host !== new URL(base).host,
	(socket) => {
		issues.push('external socket')
		void socket.close()
	},
)
const page = await context.newPage()
page.setDefaultTimeout(12_000)
page.on('pageerror', (err) => issues.push(err.name))
const confirmations = []
page.on('dialog', (event) => {
	confirmations.push(
		event.type() === 'confirm' && event.message() === 'Discard the unsaved connection settings?',
	)
	void event.dismiss()
})
await english(page, users[0].uid)
const dialog = page.locator('dialog[open]')
const btn = (loc, name) => loc.getByRole('button', { name, exact: true })
const form = 'input[autocomplete=username]'
const role = (role) => page.locator(`[data-default-role=${role}]`)
const edit = (name) => page.locator(`[data-arona-connection=${name}] [data-edit]`)
const tab = (tab) => page.locator(`[data-ai-tab] button[data-tab=${tab}]`)
const search = dialog.getByRole('searchbox', { name: 'Search models', exact: true })
const fetch = dialog.locator('[data-list-models]')
const model = dialog.locator('input[name=model]')
const password = dialog.locator('input[name=api_key]')
const listed = dialog.locator('[data-listed-model]')
const settings = `${api}/ai/settings`

const request = (name) =>
	page.waitForResponse(
		(response) => response.request().method() === 'POST' && new URL(response.url()).pathname === name,
	)
async function catalog(target, keyboard, status) {
	await writeFile(mode, target)
	const expected = request(`${api}/ai/models`)
	if (keyboard) await fetch.press('Enter')
	else await fetch.tap()
	const response = await expected
	assert.equal(response.status(), status)
	return response.json()
}
async function save() {
	const expected = request(settings)
	await dialog.locator('[data-connection-save]').tap()
	const response = await expected
	assert.equal(response.status(), 200)
	const data = await response.json()
	assert.ok(data.connections.every((connection) => !Object.hasOwn(connection, 'api_key')))
	await expect(dialog).toHaveCount(0)
}
async function fits() {
	assert.ok(
		await page.evaluate(() => {
			const panels = Array.from(document.querySelectorAll('dialog[open], .ar-dialog-body, .ar-candidates'))
			return (
				document.documentElement.scrollWidth <= innerWidth + 1 &&
				panels.every((node) => !node.clientWidth || node.scrollWidth <= node.clientWidth + 1)
			)
		}),
	)
}

try {
	const headers = await login(context, users[0])
	await page.goto('/user/settings/ai')
	await page.locator(form).or(role('assistant')).waitFor()
	if (await page.locator(form).isVisible()) {
		await page.locator(form).fill(users[0].username)
		await page.locator('#password').fill(users[0].password)
		await page.locator('button[type=submit]').click()
	}
	await expect(role('assistant')).toHaveValue('')
	await edit('catalog-text').tap()
	await expect(password).toHaveValue('')
	const protocol = dialog.locator('select:not([data-search-protocol])').filter({
		has: page.locator('option[value=openai-chat], option[value=openai-transcription]'),
	})
	const baseField = dialog.locator('[name=endpoint]')
	const source = await baseField.inputValue()
	const preview = dialog.locator('[data-request-endpoint]')
	const proxy = source.replace(/\/v1$/, '/a-long-custom-proxy-path/v1')
	await baseField.fill(proxy)
	for (const [value, ending] of [
		['openai-chat', '/chat/completions'],
		['openai-responses', '/responses'],
		['gemini', '/models/given-text:streamGenerateContent?alt=sse'],
		['anthropic', '/messages'],
	]) {
		await protocol.selectOption(value)
		await expect(model).toHaveValue('given-text')
		await expect(preview).toHaveText(proxy + ending)
		await fits()
	}
	await protocol.selectOption('gemini')
	const streaming = dialog.getByRole('checkbox', { name: 'Disable streaming', exact: true })
	await streaming.check()
	await expect(preview).toHaveText(proxy + '/models/given-text:generateContent')
	await model.fill('models/example-name')
	await expect(preview).toHaveText(proxy + '/models/example-name:generateContent')
	await model.fill('models/path/unsafe')
	await expect(preview).toHaveCount(0)
	await model.fill('given-text')
	await baseField.fill(proxy + '?fixture-value=should-never-be-shown')
	await expect(preview).toHaveCount(0)
	await baseField.fill(proxy.replace('https://', 'https://user:fixture-password@'))
	await expect(preview).toHaveCount(0)
	await baseField.fill(source)
	await streaming.uncheck()
	await protocol.selectOption('anthropic')
	const rejection = await catalog('reject', true, 502)
	assert.ok(JSON.stringify(rejection).includes('provider_credentials_rejected'))
	await expect(dialog.getByRole('alert')).toContainText(
		'Provider rejected authentication. Check your key and model access.',
	)
	await expect(fetch).toBeFocused()
	await expect(model).toHaveValue('given-text')
	await expect(password).toHaveValue('')
	const { models } = await catalog('normal', true, 200)
	assert.equal(models.length, 65)
	await expect(search).toBeFocused()
	await expect(listed).toHaveCount(30)
	const next = btn(dialog, 'Next')
	await next.press('Enter')
	await expect(listed.first()).toHaveAttribute('data-listed-model', 'catalog-031')
	await expect(listed.first()).toBeFocused()
	await next.press('Enter')
	await expect(listed).toHaveCount(5)
	await expect(listed.first()).toBeFocused()
	await expect(next).toBeDisabled()
	await search.fill('fictional-no-matching-model')
	await expect(listed).toHaveCount(0)
	await expect(dialog.getByText('No matching models.', { exact: false })).toBeVisible()
	await search.fill('series 005')
	await expect(listed).toHaveCount(1)
	await page.keyboard.press('ArrowDown')
	await expect(listed.first()).toBeFocused()
	await page.keyboard.press('ArrowUp')
	await expect(search).toBeFocused()
	await page.keyboard.press('ArrowDown')
	await page.keyboard.press('Enter')
	await expect(model).toHaveValue('catalog-005')
	await expect(fetch).toBeFocused()
	await model.fill('manual-text')
	await save()
	await role('assistant').selectOption('catalog-text')
	await expect(role('assistant')).toHaveValue('catalog-text')

	await tab('transcription').tap()
	await expect(page).toHaveURL(/tab=transcription/)
	await edit('catalog-speech').tap()
	await expect(protocol).toHaveValue('openai-transcription')
	const limited = await catalog('throttle', false, 429)
	assert.ok(JSON.stringify(limited).includes('provider_busy'))
	await expect(dialog.getByRole('alert')).toContainText('Rate limited by the provider. Retry later.')
	await expect(model).toHaveValue('given-speech')
	await catalog('normal', false, 200)
	await expect(search).not.toBeFocused()
	await search.fill('extended')
	await expect(listed).toHaveCount(1)
	await expect(listed).toHaveAttribute('data-listed-model', 'catalog-065')
	await fits()
	await page.screenshot({
		path: join(evidence, `model-catalog-speech-${width}.png`),
		mask: [password, dialog.locator('[name=endpoint]')],
	})
	await listed.tap()
	await expect(model).toHaveValue('catalog-065')
	await expect(fetch).toBeFocused()
	await catalog('normal', true, 200)
	await expect(search).toBeFocused()
	await search.press('Escape')
	await expect(search).toHaveCount(0)
	await expect(dialog).toBeVisible()
	await expect(fetch).toBeFocused()
	const received = Promise.withResolvers()
	const release = Promise.withResolvers()
	const delivered = Promise.withResolvers()
	await page.route(
		base + '/api/v2/ai/models',
		async (route) => {
			const upstream = await route.fetch({ maxRedirects: 0 })
			received.resolve(upstream.status())
			await release.promise
			try {
				await route.fulfill({ response: upstream })
			} finally {
				delivered.resolve()
			}
		},
		{ times: 1 },
	)
	try {
		await fetch.tap()
		assert.equal(await received.promise, 200)
		await expect(fetch).toHaveAttribute('aria-disabled', 'true')
		await baseField.fill(source + '/alternate')
		await expect(fetch).toHaveAttribute('aria-disabled', 'false')
	} finally {
		release.resolve()
	}
	await delivered.promise
	await expect(search).toHaveCount(0)
	await expect(listed).toHaveCount(0)
	await expect(model).toHaveValue('catalog-065')
	await baseField.fill(source)
	await model.fill('manual-speech')
	await save()
	await role('transcription').selectOption('catalog-speech')
	await expect(role('transcription')).toHaveValue('catalog-speech')
	await page.reload()
	await expect(page).toHaveURL(/tab=transcription/)
	await expect(role('transcription')).toHaveValue('catalog-speech')
	await edit('catalog-speech').tap()
	await expect(model).toHaveValue('manual-speech')
	await expect(password).toHaveValue('')
	await btn(dialog, 'Close').tap()
	await expect.poll(() => confirmations).toEqual([])
	await expect(dialog).toHaveCount(0)
	await edit('catalog-speech').tap()
	const language = dialog.getByLabel('Language hint', { exact: true })
	await expect(language).toHaveValue('en')
	await language.fill('')
	await btn(dialog, 'Close').tap()
	await expect.poll(() => confirmations).toEqual([true])
	await expect(language).toHaveValue('')
	await language.fill('en')
	await btn(dialog, 'Close').tap()
	await expect(dialog).toHaveCount(0)
	await tab('chat').tap()
	await expect(role('assistant')).toHaveValue('catalog-text')
	await edit('catalog-text').tap()
	await expect(protocol).toHaveValue('anthropic')
	await expect(model).toHaveValue('manual-text')
	await fits()
	await password.fill('unsent-test-value')
	await btn(dialog, 'Close').tap()
	await expect.poll(() => confirmations).toEqual([true, true])
	await expect(dialog).toBeVisible()
	await password.clear()
	await btn(dialog, 'Close').tap()
	await expect(dialog).toHaveCount(0)
	await edit('catalog-gemini').tap()
	await expect(protocol).toHaveValue('gemini')
	// Like .81, exercise this provider's browser flow with a same-origin fixture.
	// The operator's private TLS allowlist does not include Gemini.
	let geminiCatalogs = 0
	await page.route(`${base}${api}/ai/models`, async (route) => {
		const req = route.request()
		if (req.method() !== 'POST' || req.postDataJSON().protocol !== 'gemini') return route.continue()
		assert.equal(await req.headerValue('accept-language'), 'en')
		geminiCatalogs++
		await route.fulfill({ json: {
			models: ['upstream-model', 'another-model'],
			endpoint: 'https://models.example.invalid:8443/v1/models',
			truncated: false,
		} })
	})
	await fetch.tap()
	await expect(listed).toHaveCount(2)
	await dialog.locator('[data-listed-model=upstream-model]').tap()
	await expect(model).toHaveValue('upstream-model')
	await model.fill('manual-gemini')
	await save()
	await role('assistant').selectOption('catalog-gemini')
	await expect(role('assistant')).toHaveValue('catalog-gemini')
	await page.reload()
	await edit('catalog-gemini').tap()
	await expect(protocol).toHaveValue('gemini')
	await expect(model).toHaveValue('manual-gemini')
	await expect(password).toHaveValue('')
	await btn(dialog, 'Close').tap()
	await expect(dialog).toHaveCount(0)
	assert.equal(geminiCatalogs, 1)
	const configured = await context.request.get(settings, { headers })
	assert.equal(configured.status(), 200)
	const info = await configured.json()
	assert.equal(info.assistant, 'catalog-gemini')
	assert.equal(info.transcription, 'catalog-speech')

	await page.goto('/ai')
	const composer = page.getByRole('textbox', { name: 'Message Arona', exact: true })
	await expect(composer).toBeVisible()
	await expect(btn(page, 'Choose profile and model')).toContainText('Workshop Gemini')
	await fits()

	await page.goto('/user/settings/showcase')
	await expect(page.getByRole('heading', { name: 'Public page', exact: true })).toBeVisible()
	const slug = `mobile-public-${width}`
	const title = 'Mobile public schedule'
	await page.getByLabel('Page address', { exact: true }).fill(slug)
	await page.getByLabel('Page title', { exact: true }).fill(title)
	const previewing = request(`${api}/showcase/preview`)
	await btn(page, 'Preview').tap()
	assert.equal((await previewing).status(), 200)
	await expect(page.locator('.visitor').getByRole('heading', { name: title, exact: true })).toBeVisible()
	await fits()
	const publishing = request(`${api}/showcase/publish`)
	await btn(page, 'Publish').tap()
	await btn(dialog, 'Publish schedule').tap()
	assert.equal((await publishing).status(), 200)
	const visit = page.getByRole('link', { name: 'Visit', exact: true })
	await expect(visit).toHaveAttribute('href', `${base}/p/${slug}`)
	await page.goto(`/p/${slug}`)
	await expect(page.getByRole('heading', { name: title, exact: true })).toBeVisible()
	await page.getByRole('button', { name: /^Availability/ }).tap()
	await expect(page.getByRole('heading', { name: 'Available hours', exact: true })).toBeVisible()
	await fits()
	await page.screenshot({ path: join(evidence, `model-to-public-${width}.png`), animations: 'disabled' })
	assert.deepEqual(issues, [])
	console.log(
		'PASS mobile catalog refusals and pagination, model defaults, Arona composer, preview and publication',
		engine,
		width,
	)
} catch (error) {
	await page
		.screenshot({
			path: join(evidence, 'mobile-catalog-failure.png'),
			mask: [password, dialog.locator('[name=endpoint]')],
		})
		.catch(() => {})
	throw error
} finally {
	await browser.close()
}
