import assert from 'node:assert/strict'
import { join } from 'node:path'
import { expect as baseExpect } from '@playwright/test'
import { silentWav } from './speech-provider-fixture.mjs'
import { api, base, browser, engine, evidence, login, sameOrigin, users } from './arona-flow-lab.mjs'

const expect = baseExpect.configure({ timeout: 14_000 })
const settings = `${api}/ai/settings`
const diagnostic = `${api}/ai/test`
const sample = '星图 meeting'
const baseline = process.env.ARONA_SPEECH_DIAGNOSTIC_BASELINE === '1'
const firstFile = { name: 'first.wav', mimeType: 'audio/wav', buffer: silentWav() }
const replacement = { ...firstFile, name: 'second.wav', buffer: Buffer.from(firstFile.buffer) }
replacement.buffer.writeInt16LE(1000, 44)

async function journey(width, user, id) {
	const context = await browser.newContext({
		baseURL: base,
		locale: 'zh-CN',
		viewport: { width, height: 900 },
		isMobile: width < 500 && engine !== 'firefox',
		hasTouch: width < 500,
		serviceWorkers: 'block',
	})
	const page = await context.newPage()
	const errors = []
	try {
		await sameOrigin(context, errors)
		await page.addInitScript((uid) => {
			for (const suffix of ['auto', 'zh-CN', 'en'])
				localStorage.setItem(`astering.ui.person.${uid}.lang.${suffix}`, 'zh-CN')
			window.previewUrls = { created: [], revoked: [] }
			const create = URL.createObjectURL
			URL.createObjectURL = (blob) => {
				const url = create(blob)
				if (blob instanceof File && blob.type === 'audio/wav') window.previewUrls.created.push(url)
				return url
			}
			const revoke = URL.revokeObjectURL
			URL.revokeObjectURL = (url) => {
				if (window.previewUrls.created.includes(url)) window.previewUrls.revoked.push(url)
				revoke(url)
			}
		}, user.uid)
		page.on('pageerror', (error) => errors.push(error.name))
		const headers = await login(context, user)
		let tests = 0
		page.on('request', (request) => {
			if (request.method() === 'POST' && new URL(request.url()).pathname === diagnostic) tests++
		})
		function posted(path) {
			return page.waitForResponse(
				(response) => new URL(response.url()).pathname === path && response.request().method() === 'POST',
			)
		}
		await page.goto(base + '/user/settings/ai?tab=transcription', { waitUntil: 'domcontentloaded' })
		const role = page.locator('[data-default-role=transcription]')
		const form = page.locator('input[autocomplete=username]')
		await form.or(role).first().waitFor()
		if (await form.isVisible()) {
			await form.fill(user.username)
			await page.locator('#password').fill(user.password)
			await page.locator('button[type=submit]').click()
		}
		const card = page.locator(`[data-arona-connection="${id}"]`)
		const testConnection = card.locator('[data-test-connection]')
		await expect(role).toHaveValue('')
		const settingSave = posted(settings)
		await role.selectOption(id)
		const saved = await settingSave
		assert.equal(saved.status(), 200)
		const current = await saved.json()
		assert.equal(current.transcription, id)
		const selected = current.connections.find((item) => item.id === id)
		assert.equal(selected.model, 'gpt-live-transcribe')
		assert.equal(selected.protocol, 'openai-realtime')
		assert.equal(selected.has_key, true)
		assert.equal(Object.hasOwn(selected, 'api_key'), false)

		await testConnection.click()
		const dialog = page.getByRole('dialog', { name: '测试连接', exact: true })
		const file = dialog.locator('[data-speech-file]')
		const preview = dialog.locator('audio')
		const run = dialog.getByRole('button', { name: '开始测试', exact: true })
		await expect(run).toBeDisabled()
		await expect(preview).toHaveCount(0)
		await file.setInputFiles(firstFile)
		if (baseline) {
			await expect(preview).toHaveCount(0)
			const checking = posted(diagnostic)
			await run.click()
			const response = await checking
			assert.equal(response.status(), 422)
			const body = response.request().postDataJSON()
			assert.equal(body.filename, firstFile.name)
			assert.ok(Buffer.from(body.audio, 'base64').equals(firstFile.buffer))
			await expect(dialog.getByRole('alert')).toBeVisible()
			await page.screenshot({ path: join(evidence, `incompatible-wav-before-fix-${width}.png`) })
			console.log('REPRO 16 kHz WAV reached Rust unchanged, 422, diagnostic preview absent', width)
			return
		}
		await expect(preview).toBeVisible()
		await expect(preview).toHaveAttribute('aria-label', '预览测试音频')
		assert.ok(await preview.evaluate((audio) => audio.controls && audio.paused && !audio.autoplay))
		await expect.poll(() => preview.evaluate((audio) => audio.duration)).toBeCloseTo(0.2, 2)
		assert.equal(
			await preview.evaluate(async (audio) => {
				audio.muted = true
				await audio.play()
				const started = !audio.paused
				audio.pause()
				audio.muted = false
				return started
			}),
			true,
		)
		const firstURL = await preview.getAttribute('src')
		assert.ok(firstURL.startsWith('blob:'))
		await expect(run).toBeEnabled()
		assert.equal(tests, 0)
		const checking = posted(diagnostic)
		await run.click()
		const response = await checking
		assert.equal(response.status(), 200)
		const sent = response.request().postDataJSON()
		assert.equal(sent.connection_id, id)
		assert.equal(sent.filename, 'recording.wav')
		const actual = Buffer.from(sent.audio, 'base64')
		assert.equal(actual.toString('ascii', 0, 4), 'RIFF')
		assert.equal(actual.readUInt16LE(22), 1)
		assert.equal(actual.readUInt32LE(24), 24_000)
		assert.equal(actual.readUInt32LE(40), 9600)
		const result = await response.json()
		assert.equal(result.text, sample)
		assert.equal(result.audio_duration_ms, 200)
		await expect(dialog.getByText(sample, { exact: true })).toBeVisible()
		await expect(dialog.getByText('音频时长 · 200 ms')).toBeVisible()
		assert.ok(result.elapsed_ms > 0)
		await expect(
			dialog.getByRole('heading', { name: `收到响应 · ${result.elapsed_ms} ms`, exact: true }),
		).toBeVisible()
		assert.equal(tests, 1)
		await page.screenshot({ path: join(evidence, `openai-audio-diagnostic-${width}.png`) })
		await file.setInputFiles(replacement)
		await expect(preview).not.toHaveAttribute('src', firstURL)
		const secondURL = await preview.getAttribute('src')
		assert.ok(secondURL.startsWith('blob:'))
		await expect(dialog.getByText(sample, { exact: true })).toHaveCount(0)
		await expect.poll(() => page.evaluate(() => window.previewUrls.revoked)).toEqual([firstURL])
		const bounds = await dialog.boundingBox()
		assert.ok(bounds && bounds.x >= 0 && bounds.x + bounds.width <= width + 1)
		assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), true)
		await file.setInputFiles({ name: 'invalid.wav', mimeType: 'audio/wav', buffer: Buffer.from('not audio') })
		await expect(preview).not.toHaveAttribute('src', secondURL)
		const invalidURL = await preview.getAttribute('src')
		await run.click()
		await expect(dialog.getByRole('alert')).toContainText('无法转换音频')
		assert.equal(tests, 1)
		await dialog.locator('header').getByRole('button', { name: '关闭', exact: true }).click()
		await expect(dialog).toHaveCount(0)
		await expect
			.poll(() => page.evaluate(() => window.previewUrls.revoked))
			.toEqual([firstURL, secondURL, invalidURL])

		await card.locator('[data-edit]').click()
		const editor = page.locator('dialog[open]')
		const disabled = editor.getByLabel('禁用此连接并解除其默认设置', { exact: true })
		await expect(editor.locator('[name=api_key]')).toBeEmpty()
		await disabled.check()
		const saving = posted(settings)
		await editor.locator('[data-connection-save]').click()
		const changed = await saving
		assert.equal(changed.status(), 200)
		assert.equal((await changed.json()).transcription, '')
		await expect(role).toHaveValue('')
		await expect(testConnection).toBeDisabled()
		const denied = await context.request.post(diagnostic, {
			headers,
			data: { connection_id: id, audio: firstFile.buffer.toString('base64') },
		})
		assert.equal(denied.status(), 404)
		await page.reload({ waitUntil: 'domcontentloaded' })
		await expect(role).toHaveValue('')
		await expect(testConnection).toBeDisabled()
		await card.locator('[data-edit]').click()
		await expect(disabled).toBeChecked()
		const consoleLink = editor.getByRole('link', { name: '获取 API 密钥', exact: true })
		const closeEditor = editor.locator('header').getByRole('button', { name: '关闭', exact: true })
		await expect(consoleLink).toHaveCount(0)
		await closeEditor.click()
		const add = page.locator('[data-connection-add]')
		const preset = editor.locator('[data-preset]')
		const endpoint = editor.locator('[name=endpoint]')
		const label = 'OpenAI · gpt-live-transcribe'
		await add.click()
		await expect(consoleLink).toHaveCount(0)
		await preset.selectOption({ label })
		const officialAPI = await endpoint.inputValue()
		await expect(consoleLink).toHaveAttribute('href', 'https://platform.openai.com/api-keys')
		await expect(consoleLink).toHaveAttribute('target', '_blank')
		await expect(consoleLink).toHaveAttribute('rel', 'noopener noreferrer')
		await expect(consoleLink).toHaveAttribute('referrerpolicy', 'no-referrer')
		await endpoint.fill('wss://api.openai.com.example.invalid/v1')
		await expect(consoleLink).toHaveCount(0)
		await endpoint.fill(officialAPI)
		await expect(consoleLink).toBeVisible()
		await editor.screenshot({ path: join(evidence, `provider-console-${width}.png`) })
		page.once('dialog', (confirmation) => confirmation.accept())
		await closeEditor.click()
		await expect(editor).toHaveCount(0)
		const catalogPath = base + api + '/ai/speech/providers'
		const forged = width === 320
			? 'https://platform.openai.com.example.invalid/api-keys'
			: 'http://platform.openai.com/api-keys'
		await page.route(catalogPath, async (route) => {
			const actual = await route.fetch()
			assert.equal(actual.status(), 200)
			const catalog = await actual.json()
			catalog.find((entry) => entry.id === 'openai').key_url = forged
			await route.fulfill({ response: actual, json: catalog })
		})
		await add.click()
		await preset.selectOption({ label })
		await expect(endpoint).toHaveValue(officialAPI)
		await expect(consoleLink).toHaveCount(0)
		await page.unroute(catalogPath)
		console.log('PASS official HTTPS key link, referrer isolation and forged or custom endpoints rejected', width, engine)
		assert.equal(tests, 1)
		assert.deepEqual(errors, [])
		console.log(
			'PASS saved OpenAI default, local audio preview, real WAV response, release and persisted disable',
			width,
			engine,
		)
	} catch (error) {
		await page.screenshot({ path: join(evidence, `openai-diagnostic-failure-${width}.png`) }).catch(() => {})
		throw error
	} finally {
		await context.close()
	}
}

try {
	await journey(1440, users[0], 'arona-live-primary')
	await journey(320, users[1], 'arona-live-secondary')
} finally {
	await browser.close()
}
