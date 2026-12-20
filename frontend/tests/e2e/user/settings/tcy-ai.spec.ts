import type {Locator} from '@playwright/test'
import type {Connection, Settings} from '../../../../src/client/generated'
import {test, expect} from '../../../support/fixtures'
import {apiRootUrl} from '../../../support/apiUrl'

import {UserFactory} from '../../../factories/user'

const api = `${apiRootUrl(process.env.API_URL || 'http://localhost:3456')}/api/v2`

test.use({currentUser: async ({apiContext}, use) => {
	// Wait for the shared factory to be bound to this test's API before seeding.
	void apiContext
	const [user] = await UserFactory.create(1, {language: 'zh-CN'})
	await use(user)
}})

test.beforeEach(async ({apiContext, userToken}) => {
	const response = await apiContext.post(`${api}/ai/settings`, {headers: {Authorization: `Bearer ${userToken}`}, data: {connections: [], assistant: '', transcription: '', cleanup: ''}})
	expect(response.ok()).toBeTruthy()
})

test('saves model roles without disclosing keys and opens the branded assistant', async ({authenticatedPage: page}) => {
	await page.goto('/user/settings/ai')
	await expect(page.getByRole('heading', {name: 'AI 与语音'})).toBeVisible()
	await page.getByRole('button', {name: '添加模型连接'}).click()
	await page.getByLabel('连接名称').fill('我的任务助手')
	await page.getByLabel('API 基础地址', {exact: true}).fill('https://provider.example.com/v1')
	await page.getByLabel('模型 ID').fill('task-model')
	await page.getByLabel('API 密钥').fill('test-only-private-key')
	await page.getByLabel('使用非流式响应（默认开启流式）').check()
	await page.locator('summary').filter({hasText: '联网搜索'}).click()
	await page.getByLabel('搜索协议', {exact: true}).selectOption('openai-responses')
	await page.getByLabel('搜索 API 基础地址（可选）').fill('https://provider.example.com/v2')
	await page.getByLabel('搜索模型（可选）').fill('search-capable-model')
	await expect(page.locator('code').filter({hasText: 'https://provider.example.com/v2/responses'})).toBeVisible()
	let tested = false
	await page.route('**/api/v2/ai/test', async route => {
		const body = route.request().postDataJSON()
		expect(body.web_search).toBe(true)
		expect(body.connection.web_search_protocol).toBe('openai-responses')
		expect(body.connection.web_search_model).toBe('search-capable-model')
		tested = true
		await route.fulfill({json: {endpoint: 'https://provider.example.com/v2/responses', text: '', warning: '', search: {protocol: 'openai-responses', endpoint: 'https://provider.example.com/v2/responses', query: 'Vikunja official documentation', verified: false, sources: [], duration_ms: 12}}})
	})
	await page.getByRole('button', {name: '测试联网搜索', exact: true}).click()
	await expect.poll(() => tested).toBe(true)
	await expect(page.getByText('收到响应，但未验证到实际搜索', {exact: true})).toBeVisible()
	await page.getByLabel('搜索模型（可选）').fill('search-capable-model-2')
	await expect(page.getByText('配置已修改，请重新测试联网搜索。')).toBeVisible()
	const saved = page.waitForResponse(r => r.url().endsWith('/ai/settings') && r.request().method() === 'POST')
	await page.getByRole('button', {name: '保存此连接'}).click()
	const response = await saved
	expect(response.ok()).toBeTruthy()
	expect(await response.text()).not.toContain('test-only-private-key')
	await page.getByRole('button', {name: '功能分配', exact: true}).click()
	await page.getByLabel(/^阿罗娜(?!的)/).selectOption({label: '我的任务助手 · task-model'})
	await page.getByLabel('阿罗娜的说话风格', {exact: false}).selectOption('none')
	const rolesSaved = page.waitForResponse(r => r.url().endsWith('/ai/settings') && r.request().method() === 'POST')
	await page.getByRole('button', {name: '保存功能分配', exact: true}).click()
	expect((await (await rolesSaved).json()).persona).toBe('none')
	expect((await response.json()).connections[0].web_search_model).toBe('search-capable-model-2')
	await page.reload()
	await page.getByRole('button', {name: '功能分配', exact: true}).click()
	await expect(page.getByLabel('阿罗娜的说话风格', {exact: false})).toHaveValue('none')
	await page.getByRole('button', {name: /文字与多模态/}).click()
	await expect(page.getByLabel('API 密钥')).toHaveValue('')
	await page.locator('summary').filter({hasText: '联网搜索'}).click()
	await expect(page.getByLabel('搜索协议', {exact: true})).toHaveValue('openai-responses')
	await expect(page.getByLabel('搜索模型（可选）')).toHaveValue('search-capable-model-2')
	await expect(page.getByLabel('使用非流式响应（默认开启流式）')).toBeChecked()
	await expect(page.getByLabel('连接名称')).toHaveValue('我的任务助手')
	await page.getByRole('link', {name: '打开阿罗娜'}).click()
	await expect(page.getByRole('heading', {name: '阿罗娜'})).toBeVisible()
	await expect(page.getByRole('link', {name: 'Astering 开源仓库'})).toHaveAttribute('href', 'https://github.com/KanameMadoka520/Astering')
	await page.locator('.configuration-toggle:visible').click()
	const configuration = page.getByRole('dialog', {name: '对话配置', exact: true})
	await configuration.getByRole('button', {name: '权限与运行设置', exact: true}).click()
	const preferences = page.getByRole('dialog', {name: '场景与偏好'})
	await preferences.getByLabel('工作方式').selectOption('read')
	await expect(preferences.getByLabel('本次允许删除任务')).toBeDisabled()
	await preferences.getByRole('button', {name: '用于接下来的对话'}).click()
	await configuration.getByRole('button', {name: '返回对话', exact: true}).click()
	await page.getByRole('button', {name: '今天先做什么'}).click()
	await expect(page.getByLabel('你的指令')).toHaveValue(/列出我还未完成的任务/)
})

for (const width of [1440, 390]) {
	test(`fetched model picker shows all models and supports manual IDs at ${width}px`, async ({authenticatedPage: page}, testInfo) => {
		await page.setViewportSize({width, height: 900})
		await page.route('**/api/v2/ai/models', route => route.fulfill({json: {models: ['current-model', 'other-model', 'vision-model'], details: []}}))
		await page.goto('/user/settings/ai')
		await page.getByRole('button', {name: '添加模型连接'}).click()
		await page.getByLabel('API 基础地址', {exact: true}).fill('https://provider.example/v1')
		const model = page.getByRole('combobox', {name: '模型 ID', exact: true})
		await model.fill('current-model')
		await page.keyboard.press('Escape')
		await page.getByRole('button', {name: '获取模型列表'}).click()
		await page.getByRole('button', {name: '展开模型列表'}).click()
		await expect(page.getByRole('option', {name: 'other-model', exact: true})).toBeVisible()
		await page.getByRole('option', {name: 'other-model', exact: true}).click()
		await expect(model).toHaveValue('other-model')
		await model.click()
		await expect(page.getByRole('option', {name: 'current-model', exact: true})).toBeVisible()
		await model.fill('vision')
		await model.press('ArrowDown')
		await model.press('Enter')
		await expect(model).toHaveValue('vision-model')
		await model.fill('my-custom-model')
		await expect(page.getByText('没有匹配的模型，可以保留手动填写的模型 ID。')).toBeVisible()
		await model.press('Escape')
		await expect(model).toHaveValue('my-custom-model')
		await page.getByRole('button', {name: '展开模型列表'}).click()
		const offset = await page.getByRole('button', {name: '展开模型列表'}).evaluate(button => {
			const b = button.getBoundingClientRect(), icon = button.querySelector('svg')!.getBoundingClientRect()
			return {x: Math.abs(icon.x + icon.width / 2 - b.x - b.width / 2), y: Math.abs(icon.y + icon.height / 2 - b.y - b.height / 2)}
		})
		expect(offset.x).toBeLessThan(.75)
		expect(offset.y).toBeLessThan(.75)
		const popup = page.locator('.picker-popup')
		await expect(popup).toBeVisible()
		const box = (await popup.boundingBox())!
		expect(box.x).toBeGreaterThanOrEqual(0)
		expect(box.x + box.width).toBeLessThanOrEqual(width)
		expect(box.y + box.height).toBeLessThanOrEqual(900)
		await page.screenshot({path: testInfo.outputPath(`model-picker-${width}.png`), animations: 'disabled'})
		await page.getByLabel('API 基础地址', {exact: true}).fill('https://changed.example/v1')
		await model.click()
		await expect(page.getByText('请先获取模型列表，也可以直接填写模型 ID。')).toBeVisible()
	})
}

test('connection saves are isolated across tabs and retain other unfinished drafts', async ({authenticatedPage: page}) => {
	await page.goto('/user/settings/ai')
	await page.getByRole('button', {name: '添加模型连接'}).click()
	const first = page.locator('form.connection').first()
	await first.getByLabel('连接名称').fill('Saved LLM')
	await first.getByLabel('API 基础地址', {exact: true}).fill('https://provider.example/v1')
	await first.getByLabel('模型 ID').fill('chat-model')
	await page.keyboard.press('Escape')
	await first.getByLabel('API 密钥').fill('test-only-key')
	await first.getByRole('button', {name: '保存此连接'}).click()
	await expect(first.getByText('已保存', {exact: true})).toBeVisible()
	await page.getByRole('button', {name: '添加模型连接'}).click()
	await page.locator('form.connection').nth(1).getByLabel('连接名称').fill('Unfinished LLM draft')
	await first.getByLabel('连接名称').fill('Updated LLM')
	const onlyFirst = page.waitForResponse(r => r.url().endsWith('/ai/settings') && r.request().method() === 'POST')
	await first.getByRole('button', {name: '保存此连接'}).click()
	const one = await (await onlyFirst).json()
	expect(one.connections).toHaveLength(1)
	expect(one.connections[0].name).toBe('Updated LLM')
	await expect(page.locator('form.connection').nth(1).getByLabel('连接名称')).toHaveValue('Unfinished LLM draft')
	await page.getByRole('button', {name: /^语音识别/}).click()
	await page.getByRole('button', {name: '添加模型连接'}).click()
	const speech = page.locator('form.connection')
	await expect(speech.getByLabel('请求协议')).toHaveValue('openai-transcription')
	await speech.getByLabel('连接名称').fill('Saved speech')
	await speech.getByLabel('API 基础地址', {exact: true}).fill('https://speech.example/v1')
	await speech.getByLabel('模型 ID').fill('whisper-model')
	await page.keyboard.press('Escape')
	await speech.getByLabel('API 密钥').fill('test-only-speech-key')
	const savedSpeech = page.waitForResponse(r => r.url().endsWith('/ai/settings') && r.request().method() === 'POST')
	await speech.getByRole('button', {name: '保存此连接'}).click()
	const two = await (await savedSpeech).json()
	expect(two.connections.map((c: Connection) => c.name)).toEqual(['Updated LLM', 'Saved speech'])
	await page.getByRole('dialog', {name: '自定义 / 兼容服务设置', exact: true}).getByRole('button', {name: '关闭对话框', exact: true}).click()
	await page.getByRole('button', {name: '功能分配', exact: true}).click()
	await page.getByLabel(/^阿罗娜(?!的)/).selectOption({label: 'Updated LLM · chat-model'})
	await page.getByLabel('语音识别', {exact: false}).selectOption({label: 'Saved speech · whisper-model'})
	const savedRoles = page.waitForResponse(r => r.url().endsWith('/ai/settings') && r.request().method() === 'POST')
	await page.getByRole('button', {name: '保存功能分配'}).click()
	expect((await (await savedRoles).json()).connections).toHaveLength(2)
	await page.getByRole('button', {name: /文字与多模态/}).click()
	await expect(page.locator('form.connection').nth(1).getByLabel('连接名称')).toHaveValue('Unfinished LLM draft')
	await first.getByLabel('连接名称').fill('Retain after failure')
	await page.route('**/api/v2/ai/settings', route => route.request().method() === 'POST' ? route.fulfill({status: 503, json: {message: 'Fixture save failure'}}) : route.fallback())
	await first.getByRole('button', {name: '保存此连接'}).click()
	await expect(first.getByRole('alert')).toBeVisible()
	await expect(first.getByLabel('连接名称')).toHaveValue('Retain after failure')
	await expect(page.locator('form.connection').nth(1).getByLabel('连接名称')).toHaveValue('Unfinished LLM draft')
	await page.unroute('**/api/v2/ai/settings')
	const removed = page.waitForResponse(r => r.url().endsWith('/ai/settings') && r.request().method() === 'POST')
	await first.getByRole('button', {name: '移除连接'}).click()
	await page.locator('dialog[open] [data-cy="modalPrimary"]').click()
	const afterRemoval = await (await removed).json()
	expect(afterRemoval.connections.map((c: Connection) => c.name)).toEqual(['Saved speech'])
	expect(afterRemoval.assistant || '').toBe('')
	await expect(page.locator('form.connection')).toHaveCount(1)
	await expect(page.locator('form.connection').getByLabel('连接名称')).toHaveValue('Unfinished LLM draft')

})

function testAudioFile(name: string) {
	const frames = 3200
	const data = Buffer.alloc(44 + frames * 2)
	data.write('RIFF', 0)
	data.writeUInt32LE(data.length - 8, 4)
	data.write('WAVEfmt ', 8)
	data.writeUInt32LE(16, 16)
	data.writeUInt16LE(1, 20)
	data.writeUInt16LE(1, 22)
	data.writeUInt32LE(16000, 24)
	data.writeUInt32LE(32000, 28)
	data.writeUInt16LE(2, 32)
	data.writeUInt16LE(16, 34)
	data.write('data', 36)
	data.writeUInt32LE(frames * 2, 40)
	return {
		name,
		mimeType: 'audio/wav',
		buffer: data,
	}
}

for (const model of ['gpt-live-transcribe', 'gpt-realtime-whisper']) {
	test(`${model} keeps its delay and exposes a 24 kHz voice connection without its secret`, async ({
		authenticatedPage: page, apiContext, userToken,
	}) => {
		await page.setViewportSize({width: 390, height: 844})
		await page.goto('/user/settings/ai')
		const openAI = page.getByRole('button', {name: '配置OpenAI', exact: true})
		const speech = page.getByRole('button', {name: /^语音识别/})
		await speech.click()
		await openAI.click()
		const dialog = page.getByRole('dialog', {name: 'OpenAI设置', exact: true})
		const card = dialog.locator('.speech-model').filter({hasText: model})
		await card.locator('.speech-model__choose').click()
		await expect(dialog.locator('.speech-endpoints')).toContainText('wss://api.openai.com/v1/realtime?intent=transcription')
		await expect(dialog.locator('.speech-options textarea')).toHaveCount(model === 'gpt-live-transcribe' ? 2 : 0)
		const delay = dialog.getByLabel(/^字幕等待时间/)
		await delay.selectOption('low')
		await dialog.getByLabel('API 密钥', {exact: true}).fill('fixture-only-secret')
		const saved = page.waitForResponse(r => r.url().endsWith('/ai/settings') && r.request().method() === 'POST')
		await card.getByRole('button', {name: '保存为默认识别模型', exact: true}).click()
		expect((await saved).ok()).toBe(true)
		await page.reload()
		await speech.click()
		await openAI.click()
		await expect(delay).toHaveValue('low')
		await expect(card.locator('.speech-model__choose')).toHaveAttribute('aria-pressed', 'true')

		const options = await apiContext.get(`${api}/ai/navigation/options`, {headers: {Authorization: `Bearer ${userToken}`}})
		expect(options.ok()).toBe(true)
		expect(options.headers()['cache-control']).toContain('no-store')
		const found = await options.json()
		expect(found.speech).toEqual([expect.objectContaining({
			model,
			id: found.default_speech,
			streaming: true,
			sample_rate: 24000,
		})])
		expect(JSON.stringify(found)).not.toMatch(/fixture-only-secret|api\.openai\.com|api_key/)
	})
}

for (const width of [1440, 320]) {
	test(`speech provider modal saves a default, tests a file and disables it at ${width}px`, async ({authenticatedPage: page, apiContext, userToken}, testInfo) => {
		await page.setViewportSize({width, height: 900})
		const headers = {Authorization: `Bearer ${userToken}`}
		const catalog = await apiContext.get(`${api}/ai/speech/providers`, {headers})
		expect(catalog.ok()).toBeTruthy()
		const providers = await catalog.json() as Array<{
			id: string
			models: Array<{
				id: string
				name: string
				protocol: string
			}>
		}>
		const model = providers.find(provider => provider.id === 'openai')!.models[0]
		await page.goto('/user/settings/ai')
		await page.getByRole('button', {name: /^语音识别/}).click()
		const providerCard = page.getByRole('button', {name: '配置OpenAI', exact: true})
		await expect(providerCard).toBeVisible()
		await page.screenshot({path: testInfo.outputPath(`speech-providers-${width}.png`), animations: 'disabled'})
		await providerCard.click()
		const dialog = page.getByRole('dialog', {name: 'OpenAI设置', exact: true})
		await expect(dialog).toBeVisible()
		await expect(dialog.getByRole('link', {name: '获取 API 密钥', exact: true})).toHaveAttribute('target', '_blank')
		await dialog.getByLabel('API 密钥', {exact: true}).fill('fixture-speech-only-key')
		const card = dialog.locator('.speech-model').filter({hasText: model.name || model.id}).first()
		const saved = page.waitForResponse(response => response.url().endsWith('/ai/settings') && response.request().method() === 'POST')
		await card.getByRole('button', {name: '保存为默认识别模型', exact: true}).click()
		const response = await saved
		expect(response.ok()).toBeTruthy()
		const settings = await response.json()
		const connection = settings.connections.find((item: {id: string}) => item.id === settings.transcription)
		expect(connection).toMatchObject({model: model.id, protocol: model.protocol, speech: {provider: 'openai'}})
		expect(connection.api_key).toBeUndefined()
		await expect(card.getByRole('button', {name: '当前使用', exact: true})).toBeVisible()
		await expect(dialog.getByLabel('API 密钥', {exact: true})).toHaveValue('')
		let tests = 0
		await page.route('**/api/v2/ai/test', async route => {
			const body = route.request().postDataJSON()
			expect(body.connection_id).toBe(connection.id)
			expect(Buffer.from(body.audio, 'base64').subarray(0, 4).toString()).toBe('RIFF')
			tests++
			await route.fulfill({json: {
				endpoint: 'wss://provider.example/v1/realtime?intent=transcription',
				text: '这是一段测试语音。',
				elapsed_ms: 123,
				first_text_ms: 12,
				audio_duration_ms: 200,
			}})
		})
		await dialog.locator('input[type="file"]').setInputFiles(testAudioFile('first.wav'))
		await expect(dialog.locator('audio')).toBeVisible()
		await dialog.getByRole('button', {name: '运行识别测试', exact: true}).click()
		await expect(dialog.getByText('这是一段测试语音。', {exact: true})).toBeVisible()
		await expect(dialog.getByText('处理耗时：0.12 秒', {exact: true})).toBeVisible()
		await page.screenshot({path: testInfo.outputPath(`speech-dialog-${width}.png`), animations: 'disabled'})
		expect(tests).toBe(1)
		await dialog.locator('input[type="file"]').setInputFiles(testAudioFile('second.wav'))
		await expect(dialog.getByText('这是一段测试语音。', {exact: true})).toHaveCount(0)
		const sizes = await page.evaluate(() => ({
			page: document.documentElement.scrollWidth,
			viewport: innerWidth,
		}))
		expect(sizes.page).toBeLessThanOrEqual(sizes.viewport + 1)
		const bounds = (await dialog.locator('.speech-provider-form').boundingBox())!
		expect(bounds.x).toBeGreaterThanOrEqual(0)
		expect(bounds.x + bounds.width).toBeLessThanOrEqual(width + 1)
		await dialog.getByRole('switch', {name: '启用此语音连接', exact: true}).uncheck()
		const disabled = page.waitForResponse(result => result.url().endsWith('/ai/settings') && result.request().method() === 'POST')
		await dialog.getByRole('button', {name: '保存此连接', exact: true}).click()
		const disabledResponse = await disabled
		expect(disabledResponse.ok()).toBeTruthy()
		expect((await disabledResponse.json()).transcription).toBe('')
		await dialog.getByRole('button', {name: '关闭对话框', exact: true}).click()
		await page.reload()
		await page.getByRole('button', {name: /^语音识别/}).click()
		await providerCard.click()
		await expect(dialog.getByRole('switch', {name: '启用此语音连接', exact: true})).not.toBeChecked()
		const stored = await (await apiContext.get(`${api}/ai/settings`, {headers})).json()
		expect(stored.transcription).toBe('')
		expect(stored.connections.find((item: {id: string}) => item.id === connection.id).speech.disabled).toBe(true)
	})
}

// Real settings API with fake hosts: nothing here fetches models or calls a provider.
test('Alibaba streaming preset persists workspace and displays the resolved endpoint', async ({authenticatedPage: page, apiContext, userToken}, testInfo) => {
	await page.setViewportSize({width: 390, height: 844})
	await page.goto('/user/settings/ai')
	await page.getByRole('button', {name: /^语音识别/}).click()
	const provider = page.getByRole('button', {name: '配置阿里云', exact: true})
	await provider.click()
	const dialog = page.getByRole('dialog', {name: '阿里云设置', exact: true})
	await dialog.getByText('专属工作空间地址（高级，可选）', {exact: true}).click()
	await dialog.getByRole('button', {name: '使用北京专属工作空间地址', exact: true}).click()
	await dialog.getByLabel('API 密钥', {exact: true}).fill('fixture-bailian-only-key')
	await dialog.getByLabel(/^工作空间 ID/).fill('fixture-workspace')
	await dialog.getByLabel(/^识别语言/).fill('zh')
	await dialog.getByLabel(/^识别上下文/).fill('项目管理与日程安排')
	await dialog.getByLabel(/^热词/).fill('阿罗娜\nvikunja')
	const model = dialog.locator('.speech-model').filter({hasText: 'qwen-audio-3.1-asr-flash-streaming'})
	const saved = page.waitForResponse(response => response.url().endsWith('/ai/settings') && response.request().method() === 'POST')
	await model.getByRole('button', {name: '保存为默认识别模型', exact: true}).click()
	const response = await saved
	expect(response.ok()).toBe(true)
	const settings = await response.json() as Settings
	const connection = settings.connections!.find(item => item.id === settings.transcription)!
	expect(connection).toMatchObject({
		model: 'qwen-audio-3.1-asr-flash-streaming',
		protocol: 'dashscope-asr',
		speech: {
			workspace_id: 'fixture-workspace',
			language: 'zh',
			prompt: '项目管理与日程安排',
			hotwords: ['阿罗娜', 'vikunja'],
		},
	})
	expect(connection.api_key).toBeUndefined()
	await dialog.getByRole('button', {name: '关闭对话框', exact: true}).click()
	await page.reload()
	await page.getByRole('button', {name: /^语音识别/}).click()
	await provider.click()
	await expect(dialog.getByLabel(/^工作空间 ID/)).toHaveValue('fixture-workspace')
	await expect(dialog.getByLabel('API 密钥', {exact: true})).toHaveValue('')
	await expect(model.getByRole('button', {name: '当前使用', exact: true})).toBeVisible()
	await expect(dialog.locator('code').filter({hasText: 'wss://fixture-workspace.cn-beijing.maas.aliyuncs.com/api-ws/v1/inference'})).toBeVisible()
	expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
	await page.screenshot({path: testInfo.outputPath('bailian-streaming-390.png'), animations: 'disabled'})
	const stored = await apiContext.get(`${api}/ai/settings`, {headers: {Authorization: `Bearer ${userToken}`}})
	expect((await stored.json()).transcription).toBe(connection.id)
})

test('automatic compaction settings persist per connection and leave its capacity untouched', async ({authenticatedPage: page, apiContext, userToken}) => {
	const headers = {Authorization: `Bearer ${userToken}`}
	const seeded: Connection[] = [
		{id: 'compact-threshold', name: 'Threshold LLM', kind: 'chat', protocol: 'openai-chat', base_url: 'https://threshold.example/v1', model: 'threshold-model', context_window: 256_000, max_output_tokens: 16_000},
		{id: 'compact-off', name: 'Quiet LLM', kind: 'chat', protocol: 'anthropic', base_url: 'https://quiet.example/v1', model: 'quiet-model', context_window: 200_000, max_output_tokens: 32_000},
	]
	expect((await apiContext.post(`${api}/ai/settings`, {headers, data: {connections: seeded, assistant: '', transcription: '', cleanup: ''}})).ok()).toBeTruthy()
	await page.goto('/user/settings/ai')
	// Each connection card is a form named by its heading.
	const thresholdCard = page.getByRole('form', {name: 'Threshold LLM', exact: true})
	const quietCard = page.getByRole('form', {name: 'Quiet LLM', exact: true})
	const threshold = (card: Locator) => card.getByLabel('压缩阈值（tokens，0 表示自动）', {exact: true})
	const compactionOff = (card: Locator) => card.getByRole('checkbox', {name: '关闭自动压缩', exact: true})
	// Two chat connections start collapsed; the compaction policy sits in the capacity section.
	async function openCapacity(card: Locator) {
		await card.getByRole('button', {name: '编辑', exact: true}).click()
		await card.locator('summary').filter({hasText: '模型能力与容量'}).click()
	}
	async function saveCard(card: Locator) {
		const saved = page.waitForResponse(r => r.url().endsWith('/ai/settings') && r.request().method() === 'POST')
		await card.getByRole('button', {name: '保存此连接', exact: true}).click()
		expect((await saved).ok()).toBeTruthy()
		await expect(card.getByText('已保存', {exact: true})).toBeVisible()
	}

	await openCapacity(thresholdCard)
	await threshold(thresholdCard).fill('90000')
	await saveCard(thresholdCard)
	await openCapacity(quietCard)
	await compactionOff(quietCard).check()
	await expect(threshold(quietCard)).toBeDisabled()
	await saveCard(quietCard)

	await page.reload()
	await expect(quietCard.locator('.connection__chips')).toContainText('自动压缩已关闭')
	await expect(thresholdCard.locator('.connection__chips')).not.toContainText('自动压缩已关闭')
	await openCapacity(thresholdCard)
	await expect(threshold(thresholdCard)).toHaveValue('90000')
	await expect(compactionOff(thresholdCard)).not.toBeChecked()
	await expect(thresholdCard.getByLabel('上下文窗口（tokens）', {exact: true})).toHaveValue('256000')
	await expect(thresholdCard.getByLabel('最大输出（tokens）', {exact: true})).toHaveValue('16000')
	await openCapacity(quietCard)
	await expect(compactionOff(quietCard)).toBeChecked()
	await expect(threshold(quietCard)).toBeDisabled()
	await expect(quietCard.getByLabel('上下文窗口（tokens）', {exact: true})).toHaveValue('200000')
	await expect(quietCard.getByLabel('最大输出（tokens）', {exact: true})).toHaveValue('32000')

	// The second save started from the stored first one, so neither change overwrote the other.
	const stored = (await (await apiContext.get(`${api}/ai/settings`, {headers})).json()) as Settings
	const connection = (id: string) => stored.connections?.find(c => c.id === id)
	expect(connection('compact-threshold')).toMatchObject({auto_compact_tokens: 90_000, context_window: 256_000, max_output_tokens: 16_000, model: 'threshold-model', base_url: 'https://threshold.example/v1', protocol: 'openai-chat'})
	expect(connection('compact-threshold')?.disable_auto_compact ?? false).toBe(false)
	expect(connection('compact-off')).toMatchObject({disable_auto_compact: true, context_window: 200_000, max_output_tokens: 32_000, model: 'quiet-model', base_url: 'https://quiet.example/v1', protocol: 'anthropic'})
	expect(connection('compact-off')?.auto_compact_tokens ?? 0).toBe(0)
})
