import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { chromium, expect, firefox, webkit } from '@playwright/test'
import { silentWav } from './speech-provider-fixture.mjs'

const { base, password, output, engine, width, language } = JSON.parse(readFileSync(0, 'utf8'))
assert.match(base, /^http:\/\/127\.0\.0\.1:[0-9]+$/)
const zh = language === 'zh-CN'
const text = (chinese, english) => (zh ? chinese : english)
const beijing = 'wss://dashscope.aliyuncs.com/api-ws/v1/inference'
const singapore = 'wss://dashscope-intl.aliyuncs.com/api-ws/v1/inference'
const custom = 'wss://speech.example.invalid/synthetic-recognition'
const api = '/api/v2/ai/settings'
const pattern = 'qwen-audio-3.1-asr-flash-streaming'
const browser = await { chromium, firefox, webkit }[engine].launch({
	executablePath: process.env.BROWSER_PATH,
})
const context = await browser.newContext({
	viewport: { width, height: 900 },
	locale: language,
	serviceWorkers: 'block',
})
const errors = []
await context.route('**/*', (route) => {
	const url = new URL(route.request().url())
	if (url.protocol === 'blob:' && url.origin === base) return route.continue()
	if (url.origin === base && !/\/ai\/test\/?$/.test(url.pathname)) return route.continue()
	errors.push('outbound browser HTTP request')
	return route.abort()
})
await context.routeWebSocket('**/*', (socket) => {
	if (new URL(socket.url()).origin === base.replace(/^http/, 'ws')) socket.connectToServer()
	else {
		errors.push('outbound browser socket')
		void socket.close()
	}
})
const page = await context.newPage()
page.setDefaultTimeout(13_000)
page.on('pageerror', (err) => errors.push(err.name))
const settings = page.locator('.ar-settings')
const dialog = page.locator('dialog[open]')
const endpoint = dialog.locator('[name=endpoint]')
const secret = dialog.locator('[name=api_key]')
const region = dialog.locator('[data-aliyun-region]')
const save = dialog.locator('[data-connection-save]')
const preset = dialog.locator('[data-preset]')
const vocabulary = dialog.getByLabel(text(/词表 ID/, /Vocabulary ID/))
const workspace = dialog.getByLabel(text(/^工作空间 ID/, /^Workspace ID/))
const diagnostics = []

async function changePreset(id) {
	const option = preset.locator('option').filter({ hasText: new RegExp(` · ${id}$`) })
	await expect(option).toHaveCount(1)
	await preset.selectOption(await option.getAttribute('value'))
}
function saveResponse() {
	return page.waitForResponse(
		(response) => new URL(response.url()).pathname === api && response.request().method() === 'POST',
	)
}
try {
	await page.goto(base + '/user/settings/ai', { waitUntil: 'domcontentloaded' })
	await page.locator('input[autocomplete=username]').fill(zh ? 'mapper' : 'reader')
	await page.locator('#password').fill(password)
	await page.locator('button[type=submit]').click()
	await settings.locator('[data-tab=transcription]').click()
	await settings.locator('[data-connection-add]').click()
	const mimoModel = 'mimo-v2.5-asr'
	await changePreset(mimoModel)
	const streaming = dialog.getByRole('checkbox', {
		name: text('使用非流式回复', 'Disable streaming'),
		exact: true,
	})
	await expect(streaming).toBeVisible()
	await expect(streaming).not.toBeChecked()
	await streaming.check()
	await secret.fill(crypto.randomUUID())
	const savingMimo = saveResponse()
	await save.click()
	const mimoResponse = await savingMimo
	assert.equal(mimoResponse.status(), 200)
	const mimo = (await mimoResponse.json()).connections.find((row) => row.model === mimoModel)
	assert.ok(mimo?.id)
	assert.equal(mimo.non_streaming, true)
	await expect(dialog).toHaveCount(0)
	await page.reload({ waitUntil: 'domcontentloaded' })
	await settings.locator('[data-tab=transcription]').click()
	await settings.locator(`[data-arona-connection="${mimo.id}"] [data-edit]`).click()
	await expect(streaming).toBeChecked()
	await streaming.uncheck()
	const updatingMimo = saveResponse()
	await save.click()
	const updatedMimo = await updatingMimo
	assert.equal(updatedMimo.status(), 200)
	assert.equal(
		(await updatedMimo.json()).connections.find((row) => row.id === mimo.id).non_streaming ?? false,
		false,
	)
	await expect(dialog).toHaveCount(0)
	await settings.locator(`[data-arona-connection="${mimo.id}"] [data-edit]`).click()
	await expect(streaming).not.toBeChecked()
	await dialog.getByRole('button', { name: text('关闭', 'Close'), exact: true }).click()
	await expect(dialog).toHaveCount(0)

	await settings.locator('[data-connection-add]').click()
	await changePreset(pattern)
	await expect(streaming).toHaveCount(0)
	await expect(region).toHaveValue('beijing')
	await expect(endpoint).toHaveValue(beijing)
	await expect(workspace).not.toBeVisible()
	await dialog.getByText(text('热词与识别选项', 'Vocabulary & recognition options'), { exact: true }).click()
	assert.ok(!(await workspace.evaluate((input) => input.required)))
	assert.ok(!(await vocabulary.evaluate((input) => input.required)))
	await vocabulary.fill('synthetic-vocabulary')
	await secret.fill(crypto.randomUUID())
	const initial = saveResponse()
	await save.click()
	const saved = await initial
	assert.equal(saved.status(), 200)
	const authorization = await saved.request().headerValue('authorization')
	assert.ok(authorization)
	assert.ok(
		saved
			.request()
			.postDataJSON()
			.connections.some((row) => row.model === pattern && !!row.api_key),
	)
	const connection = (await saved.json()).connections.find((row) => row.model === pattern)
	assert.ok(connection?.id)
	assert.equal(connection.base_url, beijing)
	assert.equal(connection.speech.workspace_id ?? '', '')
	assert.equal(connection.speech.vocabulary_id, 'synthetic-vocabulary')
	assert.ok(connection.has_key)
	assert.equal(Object.hasOwn(connection, 'api_key'), false)
	await expect(dialog).toHaveCount(0)

	const role = settings.locator('[data-default-role=transcription]')
	const selecting = saveResponse()
	await role.selectOption(connection.id)
	assert.equal((await selecting).status(), 200)
	const card = settings.locator(`[data-arona-connection="${connection.id}"]`)
	await page.route(base + '/api/v2/ai/test', async (route) => {
		const payload = route.request().postDataJSON()
		assert.equal(payload.connection_id, connection.id)
		const file = !!payload.audio
		diagnostics.push(file ? 'WAV fixture' : 'handshake')
		if (file) {
			assert.equal(payload.filename, 'recording.wav')
			assert.ok(!JSON.stringify(payload).includes('private-test-sample'))
			assert.ok(Buffer.from(payload.audio, 'base64').equals(silentWav()))
		} else assert.equal(payload.filename ?? '', '')
		await route.fulfill({
			json: {
				endpoint: beijing,
				elapsed_ms: 20,
				...(file
					? { text: 'Synthetic recording accepted.', audio_duration_ms: 200 }
					: { warning: 'speech_probe_only' }),
			},
		})
	})
	await card.locator('[data-test-connection]').click()
	const audioTest = dialog.getByRole('button', { name: text('开始测试', 'Run test'), exact: true })
	await expect(audioTest).toHaveCount(0)
	await dialog.getByRole('button', { name: text('验证握手', 'Check handshake') }).click()
	const handshake = dialog.getByText(text('会话握手成功。', 'Session handshake successful.'))
	await expect(handshake).toBeVisible()
	await dialog
		.locator('[data-speech-file]')
		.setInputFiles({ name: 'private-test-sample.wav', mimeType: 'audio/wav', buffer: silentWav() })
	await expect(handshake).toHaveCount(0)
	const sample = dialog.locator('audio')
	await expect(sample).toBeVisible()
	await expect.poll(() => sample.evaluate((node) => node.duration)).toBeCloseTo(0.2, 2)
	await expect(audioTest).toBeEnabled()
	await audioTest.click()
	await expect(dialog.getByText('Synthetic recording accepted.')).toBeVisible()
	await expect(handshake).toHaveCount(0)
	assert.deepEqual(diagnostics, ['handshake', 'WAV fixture'])
	await dialog
		.getByRole('button', { name: text('关闭', 'Close'), exact: true })
		.last()
		.click()

	await card.locator('[data-edit]').click()
	await expect(region).toHaveValue('beijing')
	await secret.fill(crypto.randomUUID())
	await region.selectOption('singapore')
	await expect(endpoint).toHaveValue(singapore)
	await expect(secret).toBeEmpty()
	await expect(
		dialog.getByText(text('凭据目标已更改，必须重新填写密钥。', 'The destination changed. Enter a new key.')),
	).toBeVisible()
	await save.click()
	assert.ok(await secret.evaluate((input) => input.validity.valueMissing))

	const beforeMove = await context.request.get(base + api, { headers: { authorization } })
	assert.equal(beforeMove.status(), 200)
	const unchecked = await context.request.post(base + api, {
		headers: {
			authorization,
			'x-astering-settings-version': beforeMove.headers()['x-astering-settings-version'],
		},
		data: {
			connections: [
				{
					id: connection.id,
					name: connection.name,
					protocol: connection.protocol,
					model: pattern,
					kind: 'transcription',
					base_url: singapore,
					speech: { provider: 'aliyun' },
				},
			],
			transcription: connection.id,
		},
	})
	assert.ok([400, 422].includes(unchecked.status()), `credential boundary HTTP ${unchecked.status()}`)
	const unchanged = await context.request.get(base + api, { headers: { authorization } })
	assert.equal((await unchanged.json()).connections.find((row) => row.id === connection.id).base_url, beijing)

	await secret.fill(crypto.randomUUID())
	const move = saveResponse()
	await save.click()
	assert.equal((await move).status(), 200)
	await expect(dialog).toHaveCount(0)
	await card.locator('[data-edit]').click()
	const sameRegionKey = crypto.randomUUID()
	await secret.fill(sameRegionKey)
	await changePreset('fun-asr-realtime')
	await expect(endpoint).toHaveValue(singapore)
	await expect(region).toHaveValue('singapore')
	assert.ok(await secret.evaluate((input, expected) => input.value === expected, sameRegionKey))
	await secret.fill('')
	assert.ok(!(await secret.evaluate((input) => input.required)))
	await dialog.getByText(text('热词与识别选项', 'Vocabulary & recognition options'), { exact: true }).click()
	await expect(vocabulary).toHaveValue('synthetic-vocabulary')
	const model = saveResponse()
	await save.click()
	const switched = await model
	assert.equal(switched.status(), 200)
	const rows = await switched.json()
	const final = rows.connections.find((row) => row.id === connection.id)
	assert.equal(rows.transcription, connection.id)
	assert.equal(final.base_url, singapore)
	assert.equal(final.model, 'fun-asr-realtime')
	assert.ok(final.has_key)
	assert.ok(!Object.hasOwn(final, 'api_key'))
	await expect(dialog).toHaveCount(0)
	await page.reload({ waitUntil: 'domcontentloaded' })
	await settings.locator('[data-tab=transcription]').click()
	await expect(role).toHaveValue(connection.id)
	await card.locator('[data-edit]').click()
	await expect(region).toHaveValue('singapore')
	await expect(secret).toBeEmpty()
	await expect(dialog.locator('[name=model]')).toHaveValue('fun-asr-realtime')
	assert.ok(await dialog.evaluate((node) => node.scrollWidth <= node.clientWidth + 2))
	assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
	await page.screenshot({ path: `${output}/aliyun-saved-${width}.png`, animations: 'disabled' })

	await secret.fill(crypto.randomUUID())
	await endpoint.fill(custom)
	await expect(secret).toBeEmpty()
	await expect(region).toHaveValue('custom')
	await secret.fill(crypto.randomUUID())
	await changePreset(pattern)
	await expect(secret).toBeEmpty()
	await expect(endpoint).toHaveValue(beijing)
	await region.selectOption('singapore')
	await secret.fill(crypto.randomUUID())
	await changePreset('qwen3-asr-flash-realtime')
	await expect(secret).toBeEmpty()
	await expect(endpoint).toHaveValue('wss://dashscope-intl.aliyuncs.com/api-ws/v1/realtime')
	await dialog.getByText(text('热词与识别选项', 'Vocabulary & recognition options'), { exact: true }).click()
	await secret.fill(crypto.randomUUID())
	await workspace.fill('synthetic-workspace')
	await expect(secret).toBeEmpty()
	await secret.fill(crypto.randomUUID())
	await dialog.getByLabel(text('应用 ID', 'App ID'), { exact: true }).fill('synthetic-application')
	await expect(secret).toBeEmpty()

	await changePreset(pattern)
	const dedicated = dialog.getByText(text('专属工作空间地址', 'Dedicated workspace endpoint'), {
		exact: true,
	})
	await dedicated.click()
	const beijingWorkspace = dialog.getByRole('button', {
		name: text('使用北京专属工作空间地址', 'Use a Beijing workspace endpoint'),
		exact: true,
	})
	await beijingWorkspace.click()
	const workspaceTemplate = 'wss://{workspace_id}.cn-beijing.maas.aliyuncs.com/api-ws/v1/inference'
	const resolved = 'wss://fixture-workspace.cn-beijing.maas.aliyuncs.com/api-ws/v1/inference'
	const preview = dialog.locator('[data-request-endpoint]')
	await expect(endpoint).toHaveValue(workspaceTemplate)
	await expect(workspace).toBeVisible()
	assert.ok(await workspace.evaluate((input) => input.required))
	await expect(preview).toHaveCount(0)
	await workspace.fill('fixture-workspace')
	await expect(preview).toHaveText(resolved)
	await expect(secret).toBeEmpty()
	assert.ok(await secret.evaluate((input) => input.required))
	if (!(await vocabulary.isVisible()))
		await dialog
			.getByText(text('热词与识别选项', 'Vocabulary & recognition options'), { exact: true })
			.click()
	await dialog.getByLabel(text('语言提示', 'Language hint'), { exact: true }).fill('zh')
	await dialog.getByLabel(text('识别提示', 'Prompt'), { exact: true }).fill('Synthetic fixture meeting')
	await dialog
		.getByLabel(text('热词，每行一个', 'Hotwords, one per line'), { exact: true })
		.fill('Astering\nFixture')
	await secret.fill(crypto.randomUUID())
	const workspaceSave = saveResponse()
	await save.click()
	const savedWorkspace = await workspaceSave
	assert.equal(savedWorkspace.status(), 200)
	const currentWorkspace = await savedWorkspace.json()
	const selected = currentWorkspace.connections.find((row) => row.id === connection.id)
	assert.equal(currentWorkspace.transcription, connection.id)
	assert.equal(selected.base_url, workspaceTemplate)
	assert.equal(selected.model, pattern)
	assert.equal(selected.speech.workspace_id, 'fixture-workspace')
	assert.equal(selected.speech.language, 'zh')
	assert.equal(selected.speech.prompt, 'Synthetic fixture meeting')
	assert.deepEqual(selected.speech.hotwords, ['Astering', 'Fixture'])
	assert.ok(selected.has_key)
	assert.equal(Object.hasOwn(selected, 'api_key'), false)
	await expect(dialog).toHaveCount(0)

	await page.reload({ waitUntil: 'domcontentloaded' })
	await settings.locator('[data-tab=transcription]').click()
	await expect(role).toHaveValue(connection.id)
	await card.locator('[data-edit]').click()
	await expect(preview).toHaveText(resolved)
	await expect(region).toHaveValue('workspace')
	await expect(workspace).toHaveValue('fixture-workspace')
	await expect(secret).toBeEmpty()
	await page.screenshot({ path: `${output}/aliyun-workspace-${width}.png`, animations: 'disabled' })
	const sameWorkspaceKey = crypto.randomUUID()
	await secret.fill(sameWorkspaceKey)
	await changePreset('fun-asr-realtime')
	await expect(preview).toHaveText(resolved)
	assert.ok(await secret.evaluate((input, expected) => input.value === expected, sameWorkspaceKey))
	await dedicated.click()
	await dialog
		.getByRole('button', {
			name: text('使用新加坡专属工作空间地址', 'Use a Singapore workspace endpoint'),
			exact: true,
		})
		.click()
	await expect(preview).toHaveText(
		'wss://fixture-workspace.ap-southeast-1.maas.aliyuncs.com/api-ws/v1/inference',
	)
	await expect(secret).toBeEmpty()
	await changePreset('qwen3-asr-flash-realtime')
	await expect(preview).toHaveText(
		'wss://fixture-workspace.ap-southeast-1.maas.aliyuncs.com/api-ws/v1/realtime?model=qwen3-asr-flash-realtime',
	)
	assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
	assert.deepEqual(errors, [])
	console.log(
		'PASS MiMo streaming settings, Alibaba endpoints, scoped keys, retained recognition settings and diagnostics',
		engine,
		width,
		language,
	)
} finally {
	await browser.close()
}
