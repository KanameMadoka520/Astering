import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { chromium, expect, firefox, webkit } from '@playwright/test'
import { silentWav } from './speech-provider-fixture.mjs'

const { base, password, output, engine, width } = JSON.parse(readFileSync(0, 'utf8'))
assert.match(base, /^http:\/\/127\.0\.0\.1:[0-9]+$/)
const browser = await { chromium, firefox, webkit }[engine].launch({
	executablePath: process.env.BROWSER_PATH,
})
const context = await browser.newContext({
	viewport: { width, height: 900 },
	locale: 'zh-CN',
	serviceWorkers: 'block',
})
const incidents = []
const api = base + '/api/v2'
const settings = api + '/ai/settings'
const beijing = 'wss://dashscope.aliyuncs.com/api-ws/v1/inference'
const singapore = 'wss://dashscope-intl.aliyuncs.com/api-ws/v1/inference'
await context.route('**/*', (route) => {
	const url = new URL(route.request().url())
	if (url.origin === base && !/\/ai\/test\/?$/.test(url.pathname)) return route.continue()
	incidents.push('unexpected provider or diagnostic traffic')
	return route.abort()
})
await context.routeWebSocket('**/*', (socket) => {
	if (new URL(socket.url()).origin === base.replace(/^http/, 'ws')) socket.connectToServer()
	else {
		incidents.push('unexpected provider socket')
		void socket.close()
	}
})

try {
	const signed = await context.request.post(api + '/login', { data: { username: 'mapper', password } })
	assert.equal(signed.status(), 200)
	const { token } = await signed.json()
	assert.ok(token)
	const authorization = `Bearer ${token}`
	const page = await context.newPage()
	page.setDefaultTimeout(13_000)
	page.on('pageerror', (err) => incidents.push(err.name))
	await page.addInitScript(
		({ origin, token }) => {
			localStorage.setItem('API_URL', origin)
			localStorage.setItem('token', token)
			Object.assign(window, { API_URL: origin })
		},
		{ origin: base, token },
	)
	await page.goto(base + '/user/settings/ai')
	const button = (parent, name) => parent.getByRole('button', { name, exact: true })
	await page.getByRole('button', { name: /^语音识别/ }).click()
	await button(page, '配置阿里云').click()
	const dialog = page.getByRole('dialog', { name: '阿里云设置' })
	const region = dialog.getByRole('combobox', { name: '阿里云服务地域', exact: true })
	const secret = dialog.getByLabel('API 密钥', { exact: true })
	const saved = () =>
		page.waitForResponse((response) => response.url() === settings && response.request().method() === 'POST')
	await expect(region).toHaveValue('beijing')
	await expect(dialog.getByLabel('工作空间 ID', { exact: true })).not.toBeVisible()
	await expect(dialog.getByLabel('工作空间 ID', { exact: true })).not.toHaveAttribute('required')
	await expect(dialog.getByLabel('词表 ID（可选）', { exact: true })).not.toHaveAttribute('required')
	await secret.fill(crypto.randomUUID())
	const initial = saved()
	await button(
		dialog.locator('.speech-model').filter({ hasText: 'qwen-audio-3.1-asr-flash-streaming' }),
		'保存为默认识别模型',
	).click()
	const initialReply = await initial
	assert.equal(initialReply.status(), 200)
	const first = await initialReply.json()
	const id = first.transcription
	const owned = (result) => result.connections.find((row) => row.id === id)
	assert.equal(owned(first).base_url, beijing)
	assert.equal(owned(first).speech?.workspace_id ?? '', '')
	assert.ok(!Object.hasOwn(owned(first), 'api_key'))
	const diagnostics = []
	const handshakeWarning = '此测试仅验证连接握手，不代表识别质量。'
	const fileText = '这是一段实际文件测试的夹具转写。'
	await page.route(api + '/ai/test', async (route) => {
		const request = route.request()
		assert.equal(request.method(), 'POST')
		const body = request.postDataJSON()
		assert.equal(body.connection_id, id)
		if (body.audio) {
			assert.equal(body.filename, 'recording.wav')
			assert.equal(Buffer.from(body.audio, 'base64').toString('ascii', 0, 4), 'RIFF')
			diagnostics.push('file')
			await route.fulfill({ json: { endpoint: beijing, text: fileText, elapsed_ms: 80, audio_duration_ms: 200 } })
		} else {
			assert.equal(body.filename, '')
			diagnostics.push('handshake')
			await route.fulfill({ json: { endpoint: beijing, text: '', warning: handshakeWarning, elapsed_ms: 25 } })
		}
	})
	const handshake = dialog.getByText('连接握手已通过', { exact: true })
	const runTest = button(dialog, '运行识别测试')
	await expect(runTest).toHaveAttribute('aria-disabled', 'true')
	await button(dialog, '无音频测试连接').click()
	await expect(handshake).toBeVisible()
	await expect(dialog.getByText(handshakeWarning, { exact: true })).toBeVisible()
	await expect(runTest).toHaveAttribute('aria-disabled', 'true')
	assert.deepEqual(diagnostics, ['handshake'])
	await dialog.locator('input[type="file"]').setInputFiles({
		name: 'silence.wav', mimeType: 'audio/wav', buffer: silentWav(),
	})
	await runTest.click()
	await expect(dialog.getByText(fileText, { exact: true })).toBeVisible()
	await expect(handshake).toHaveCount(0)
	assert.deepEqual(diagnostics, ['handshake', 'file'])
	await page.screenshot({ path: `${output}/aliyun-legacy-audio-${width}.png`, animations: 'disabled' })

	await region.selectOption('singapore')
	const refused = saved()
	await button(dialog, '保存此连接').click()
	assert.ok(!(await refused).ok())
	await expect(dialog.getByRole('alert')).toBeVisible()
	const reread = await context.request.get(settings, { headers: { authorization } })
	assert.equal(owned(await reread.json()).base_url, beijing)
	await secret.fill(crypto.randomUUID())
	const moved = saved()
	await button(dialog, '保存此连接').click()
	assert.equal((await moved).status(), 200)
	const second = dialog.locator('.speech-model').filter({ hasText: 'fun-asr-realtime' }).first()
	await second.locator('.speech-model__choose').click()
	const selected = saved()
	await button(dialog, '保存此连接').click()
	const reply = await selected
	assert.equal(reply.status(), 200)
	const final = owned(await reply.json())
	assert.equal(final.base_url, singapore)
	assert.equal(final.model, 'fun-asr-realtime')
	await button(dialog, '关闭对话框').click()
	await page.reload()
	await page.getByRole('button', { name: /^语音识别/ }).click()
	await button(page, '配置阿里云').click()
	await expect(region).toHaveValue('singapore')
	await expect(secret).toBeEmpty()
	await expect(button(second, '当前使用')).toBeVisible()
	assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
	await page.screenshot({ path: `${output}/aliyun-legacy-${width}.png`, animations: 'disabled' })
	assert.deepEqual(incidents, [])
	console.log(
		'PASS isolated .81 regional settings, scoped keys, retained protocol and distinct synthetic diagnostics',
		engine,
		width,
	)
} finally {
	await browser.close()
}
