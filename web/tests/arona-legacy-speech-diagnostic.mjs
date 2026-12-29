import assert from 'node:assert/strict'
import { join } from 'node:path'
import { expect as baseExpect } from '@playwright/test'
import { silentWav } from './speech-provider-fixture.mjs'
import { api, base, browser, evidence, login, sameOrigin, users } from './arona-flow-lab.mjs'

const expect = baseExpect.configure({ timeout: 14_000 })
const settings = `${api}/ai/settings`
const diagnostic = `${api}/ai/test`
const sample = '这是一段测试语音。'
const button = (parent, name) => parent.getByRole('button', { name, exact: true })

async function journey(width, user) {
	const context = await browser.newContext({
		baseURL: base,
		locale: 'zh-CN',
		viewport: { width, height: 900 },
		serviceWorkers: 'block',
	})
	const page = await context.newPage()
	const issues = []
	try {
		await sameOrigin(context, issues)
		await context.routeWebSocket(
			(address) => address.host !== new URL(base).host,
			(socket) => {
				issues.push('external WebSocket')
				void socket.close()
			},
		)
		const headers = await login(context, user)
		await page.addInitScript(
			({ origin, token }) => {
				localStorage.setItem('API_URL', origin)
				localStorage.setItem('token', token)
				window.API_URL = origin
			},
			{ origin: base, token: headers.Authorization.slice(7) },
		)
		page.on('pageerror', (error) => issues.push(error.name))
		const catalog = await context.request.get(api + '/ai/speech/providers', { headers })
		assert.equal(catalog.status(), 200)
		const source = (await catalog.json()).find((provider) => provider.id === 'openai').models[0]
		await page.goto(base + '/user/settings/ai')
		const provider = button(page, '配置OpenAI')
		async function open() {
			await page.getByRole('button', { name: /^语音识别/ }).click()
			await provider.click()
		}
		await open()
		const dialog = page.getByRole('dialog', { name: 'OpenAI设置', exact: true })
		const key = dialog.getByLabel('API 密钥', { exact: true })
		const card = dialog
			.locator('.speech-model')
			.filter({ hasText: source.name || source.id })
			.first()
		const saved = () =>
			page.waitForResponse(
				(response) => new URL(response.url()).pathname === settings && response.request().method() === 'POST',
			)
		await expect(dialog.getByRole('link', { name: '获取 API 密钥', exact: true })).toHaveAttribute(
			'target',
			'_blank',
		)
		await key.fill(crypto.randomUUID())
		const registering = saved()
		await button(card, '保存为默认识别模型').click()
		const registered = await registering
		assert.equal(registered.status(), 200)
		const state = await registered.json()
		const id = state.transcription
		const connection = state.connections.find((item) => item.id === id)
		assert.equal(connection.model, source.id)
		assert.equal(connection.protocol, source.protocol)
		assert.equal(connection.speech.provider, 'openai')
		assert.equal(Object.hasOwn(connection, 'api_key'), false)
		await expect(button(card, '当前使用')).toBeVisible()
		await expect(key).toBeEmpty()

		let tests = 0
		await page.route(base + diagnostic, async (route) => {
			const request = route.request()
			assert.equal(request.method(), 'POST')
			const payload = request.postDataJSON()
			assert.equal(payload.connection_id, id)
			assert.equal(payload.filename, 'recording.wav')
			const actual = Buffer.from(payload.audio, 'base64')
			assert.equal(actual.toString('ascii', 0, 4), 'RIFF')
			assert.equal(actual.readUInt16LE(22), 1)
			assert.equal(actual.readUInt32LE(24), 24_000)
			assert.equal(actual.readUInt32LE(40), 9600)
			tests++
			await route.fulfill({
				json: {
					endpoint: 'wss://provider.example.invalid/v1/realtime?intent=transcription',
					text: sample,
					elapsed_ms: 123,
					first_text_ms: 12,
					audio_duration_ms: 200,
				},
			})
		})
		const file = dialog.locator('input[type=file]')
		const run = button(dialog, '运行识别测试')
		await expect(run).toHaveAttribute('aria-disabled', 'true')
		await file.setInputFiles({ name: 'first.wav', mimeType: 'audio/wav', buffer: silentWav() })
		await expect(dialog.locator('audio')).toBeVisible()
		await run.click()
		await expect(dialog.getByText(sample, { exact: true })).toBeVisible()
		await expect(dialog.getByText('处理耗时：0.12 秒', { exact: true })).toBeVisible()
		assert.equal(tests, 1)
		await page.screenshot({ path: join(evidence, `legacy-openai-diagnostic-${width}.png`) })
		await file.setInputFiles({ name: 'second.wav', mimeType: 'audio/wav', buffer: silentWav() })
		await expect(dialog.getByText(sample, { exact: true })).toHaveCount(0)
		assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), true)
		const bounds = await dialog.locator('.speech-provider-form').boundingBox()
		assert.ok(bounds && bounds.x >= 0 && bounds.x + bounds.width <= width + 1)
		const enabled = dialog.getByRole('switch', { name: '启用此语音连接', exact: true })
		await enabled.uncheck()
		const disabling = saved()
		await button(dialog, '保存此连接').click()
		const disabled = await disabling
		assert.equal(disabled.status(), 200)
		assert.equal((await disabled.json()).transcription, '')
		await button(dialog, '关闭对话框').click()
		await page.reload()
		await open()
		await expect(enabled).not.toBeChecked()
		const stored = await context.request.get(settings, { headers })
		assert.equal(stored.status(), 200)
		const final = await stored.json()
		assert.equal(final.transcription, '')
		assert.equal(final.connections.find((item) => item.id === id).speech.disabled, true)
		assert.deepEqual(issues, [])
		console.log('PASS .81 OpenAI default, audio preview, same-origin WAV diagnostic and disable', width)
	} catch (error) {
		await page.screenshot({ path: join(evidence, `legacy-openai-failure-${width}.png`) }).catch(() => {})
		throw error
	} finally {
		await context.close()
	}
}

try {
	await journey(1440, users[0])
	await journey(320, users[1])
} finally {
	await browser.close()
}
