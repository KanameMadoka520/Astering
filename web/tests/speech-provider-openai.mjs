import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { chromium, expect, firefox, webkit } from '@playwright/test'

const { base, password, output, engine, width, language } = JSON.parse(readFileSync(0, 'utf8'))
assert.match(base, /^http:\/\/127\.0\.0\.1:[0-9]+$/)
const zh = language === 'zh-CN'
const text = (chinese, english) => (zh ? chinese : english)
const live = 'gpt-live-transcribe'
const whisper = 'gpt-realtime-whisper'
const endpoint = 'wss://api.openai.com/v1/realtime?intent=transcription'
const mistakes = []
const browser = await { chromium, firefox, webkit }[engine].launch({
	executablePath: process.env.BROWSER_PATH,
})
const context = await browser.newContext({
	viewport: { width, height: 844 },
	locale: language,
	serviceWorkers: 'block',
})
await context.route('**/*', (route) => {
	const url = new URL(route.request().url())
	if (url.origin === base && !/\/ai\/(?:test|transcribe)\/?$/.test(url.pathname)) return route.continue()
	mistakes.push('unexpected provider or browser request')
	return route.abort()
})
await context.routeWebSocket(
	(url) => url.host !== new URL(base).host,
	(socket) => {
		mistakes.push('external socket')
		void socket.close()
	},
)
const page = await context.newPage()
page.setDefaultTimeout(13_000)
const dialog = page.locator('dialog[open]')
const preset = dialog.locator('[data-preset]')
const delay = dialog.getByLabel(text(/^转录延迟/, /^Transcript delay/))
const advanced = dialog.getByText(text('热词与识别选项', 'Vocabulary & recognition options'), { exact: true })
const preview = dialog.locator('[data-request-endpoint]')
const role = page.locator('[data-default-role=transcription]')
const secret = dialog.locator('[name=api_key]')
const status = () =>
	page.waitForResponse(
		(res) => res.url().endsWith('/api/v2/ai/settings') && res.request().method() === 'POST',
	)
page.on('pageerror', (err) => mistakes.push(err.name))

async function choose(model) {
	const option = preset.locator('option').filter({ hasText: new RegExp(` · ${model}$`) })
	await expect(option).toHaveCount(1)
	await preset.selectOption(await option.getAttribute('value'))
	await expect(preview).toHaveText(endpoint)
}
async function checkOptions(authorization, id, model) {
	const options = await context.request.get(base + '/api/v2/ai/navigation/options', {
		headers: { Authorization: authorization },
		maxRedirects: 0,
	})
	assert.equal(options.status(), 200)
	assert.match(options.headers()['cache-control'] ?? '', /no-store/)
	const raw = await options.text()
	assert.ok(!/api_key|api\.openai\.com|synthetic prompt|synthetic hotword/.test(raw))
	const available = JSON.parse(raw)
	assert.equal(available.default_speech, id)
	const [option] = available.speech
	assert.deepEqual(
		{ id: option.id, model: option.model, sample_rate: option.sample_rate, streaming: option.streaming },
		{ id, model, sample_rate: 24000, streaming: true },
	)
}
async function save() {
	const response = status()
	await dialog.locator('[data-connection-save]').click()
	const result = await response
	assert.equal(result.status(), 200)
	const state = await result.json()
	const [connection] = state.connections
	assert.ok(connection.has_key && !Object.hasOwn(connection, 'api_key'))
	await expect(dialog).toHaveCount(0)
	return { state, connection, authorization: await result.request().headerValue('authorization') }
}
try {
	await page.goto(base + '/user/settings/ai?tab=transcription', { waitUntil: 'domcontentloaded' })
	await page.locator('input[autocomplete=username]').fill(zh ? 'mapper' : 'reader')
	await page.locator('#password').fill(password)
	await page.locator('button[type=submit]').click()
	await expect(role).toBeVisible()
	await page.locator('[data-connection-add]').click()
	await choose(live)
	await advanced.click()
	await expect(dialog.locator('textarea:visible')).toHaveCount(2)
	await dialog.getByLabel(text('识别提示', 'Prompt'), { exact: true }).fill('synthetic prompt')
	await dialog
		.getByLabel(text('热词，每行一个', 'Hotwords, one per line'), { exact: true })
		.fill('synthetic hotword')
	await delay.selectOption('low')
	await secret.fill(crypto.randomUUID())
	const initial = await save()
	const { id } = initial.connection
	assert.equal(initial.connection.speech.delay, 'low')
	const choosing = status()
	await role.selectOption(id)
	assert.equal((await choosing).status(), 200)
	await checkOptions(initial.authorization, id, live)

	const card = page.locator(`[data-arona-connection="${id}"]`)
	await card.locator('[data-edit]').click()
	await expect(secret).toBeEmpty()
	await choose(whisper)
	await expect(advanced).toHaveCount(0)
	await expect(dialog.locator('textarea')).toHaveCount(0)
	await expect(delay).toHaveValue('low')
	const updated = await save()
	assert.equal(updated.connection.id, id)
	assert.equal(updated.connection.model, whisper)
	assert.equal(updated.connection.speech.delay, 'low')
	assert.equal(updated.state.transcription, id)
	await checkOptions(updated.authorization, id, whisper)

	await page.reload({ waitUntil: 'domcontentloaded' })
	await expect(role).toHaveValue(id)
	await card.locator('[data-edit]').click()
	await expect(preview).toHaveText(endpoint)
	await expect(delay).toHaveValue('low')
	await expect(secret).toBeEmpty()
	await expect(advanced).toHaveCount(0)
	assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
	await page.screenshot({ path: `${output}/openai-whisper-${width}.png`, animations: 'disabled' })
	await choose(live)
	await advanced.click()
	await expect(dialog.getByLabel(text('识别提示', 'Prompt'), { exact: true })).toHaveValue('synthetic prompt')
	await expect(
		dialog.getByLabel(text('热词，每行一个', 'Hotwords, one per line'), { exact: true }),
	).toHaveValue('synthetic hotword')
	assert.deepEqual(mistakes, [])
	console.log(
		'PASS OpenAI model option visibility, sealed key, two real 24 kHz options and retained delay',
		engine,
		width,
	)
} finally {
	await browser.close()
}
