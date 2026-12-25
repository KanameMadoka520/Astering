import {join} from 'node:path'
import type {Page} from '@playwright/test'
import {test, expect} from '../../support/fixtures'
import {deviceSpeech} from '../../support/deviceSpeech'
import {updateUserSettings} from '../../support/updateUserSettings'

const input = '[data-navigation-input]'
const record = '[data-navigation-record]'
const settings = '[data-navigation-options] > summary'
const panel = '[data-navigation-panel]'
const receipt = '[data-navigation-receipt]'

async function shot(page: Page, name: string) {
	if (process.env.ASTERING_NAV_LAB) await page.screenshot({
		path: join(process.env.ASTERING_NAV_LAB, name + '.png'),
		animations: 'disabled',
	})
}

async function open(page: Page) {
	await page.locator('[data-navigation-trigger]:visible').first().click()
	await expect(page.locator(input)).toBeVisible()
}

async function send(page: Page, value: string) {
	await page.locator(input).fill(value)
	await page.locator(input).press('Enter')
}

async function fixture(page: Page) {
	const profiles = [
		{id: '', name: '', model: 'Standard', connection_id: 'normal', streaming: false},
		{id: 'fast', name: 'Short commands', model: 'Quick', connection_id: 'speed', streaming: true},
	]
	const speech = [{
		id: 'external',
		name: 'Personal transcription',
		model: 'gpt-live-transcribe',
		connection_id: 'external',
		sample_rate: 24000,
		streaming: true,
	}]
	await page.route('**/api/v2/ai/navigation', route => route.fulfill({json: {
		local: true,
		assistant: true,
		streaming: true,
		options: true,
		alternate: true,
		personal: true,
	}}))
	await page.route('**/api/v2/ai/navigation/options', route => route.fulfill({json: {
		profiles,
		speech,
		default_speech: 'external',
	}}))
	return profiles
}

test('opening checks availability during a slow panel download without starting the mic or fetching model choices', async ({
	authenticatedPage: page,
}) => {
	let resume!: () => void
	const delayed = new Promise<void>(resolve => { resume = resolve })
	let downloading = false
	let checks = 0
	let modelLists = 0
	await page.route(/\/assets\/NavigationPanel-[\w-]+\.js(?:\?.*)?$/u, async route => {
		downloading = true
		await delayed
		await route.continue()
	})
	await page.route('**/api/v2/ai/navigation/options', async route => {
		modelLists++
		await route.abort()
	})
	await page.route('**/api/v2/ai/navigation', async route => {
		checks++
		await route.fulfill({json: {
			local: true,
			personal: true,
			assistant: true,
			options: true,
		}})
	})
	await page.goto('/')
	const start = page.locator('[data-navigation-trigger]:visible').first()
	await expect(start).toBeVisible()
	expect(checks).toBe(0)
	try {
		await start.click()
		await expect.poll(() => downloading && checks === 1).toBe(true)
		await expect(page.locator(input)).toHaveCount(0)
	} finally {
		resume()
	}
	await expect(page.locator(input)).toBeVisible()
	await expect(page.locator(record)).toBeEnabled()
	await expect(page.locator('.nav-prompt')).toContainText('Where to?')
	expect(checks).toBe(1)
	expect(modelLists).toBe(0)
})

test('an independent model handles references only, forgets history and refuses reassignment', async ({authenticatedPage: page}) => {
	const profiles = await fixture(page)
	const spoken = await deviceSpeech(page)
	const calls: unknown[] = []
	await page.route('**/api/v2/ai/navigation/intent', async route => {
		calls.push(route.request().postDataJSON())
		await route.fulfill({json: {intent: {page: 'calendar'}}})
	})
	await page.goto('/')
	await open(page)
	await page.locator('[data-navigation-mode="continuous"]').click()
	await page.locator(settings).click()
	await expect(page.locator('[data-navigation-assistant]')).not.toBeChecked()
	await expect(page.locator('[data-navigation-replies]')).not.toBeChecked()
	await expect(page.locator('[data-navigation-announce]')).not.toBeChecked()
	await page.locator('[data-navigation-assistant]').check()
	await page.locator('[data-navigation-profile]').selectOption('fast')
	await page.locator('[data-navigation-announce]').check()
	await page.locator('[data-navigation-done]').click()
	const baseline = await page.evaluate(() => performance.timeOrigin)
	for (const [command, path] of [['Open notes', '/notes'], ['Open drive', '/drive'], ['Open notes', '/notes'],
		['Open automations', '/automations'], ['Open notes', '/notes']]) {
		await send(page, command)
		await expect(page).toHaveURL(url => url.pathname === path)
		await expect(page.locator(receipt)).toContainText(command)
	}
	expect(calls).toHaveLength(0)
	await send(page, 'Where did I put that thing?')
	await expect(page).toHaveURL(url => url.pathname === '/calendar')
	await expect(page.locator(receipt)).toContainText('Calendar')
	await expect.poll(() => spoken.length).toBe(6)
	expect(calls).toEqual([{
		method: 'assistant',
		text: 'Where did I put that thing?',
		profile_id: 'fast',
		connection_id: 'speed',
		surface: 'notes',
		recent: [
			{text: 'Open drive', page: 'drive'},
			{text: 'Open notes', page: 'notes'},
			{text: 'Open automations', page: 'automations'},
			{text: 'Open notes', page: 'notes'},
		],
	}])
	expect(await page.evaluate(() => performance.timeOrigin)).toBe(baseline)
	await page.keyboard.press('Escape')
	await expect(page.locator(panel)).toHaveCount(0)
	await open(page)
	await send(page, 'Where did I put that thing?')
	await expect(page.locator(receipt)).toContainText('already here')
	expect(calls[1]).toEqual({
		method: 'assistant',
		text: 'Where did I put that thing?',
		profile_id: 'fast',
		connection_id: 'speed',
		surface: 'calendar',
	})
	await page.keyboard.press('Escape')
	profiles[1].connection_id = 'replacement'
	await open(page)
	await send(page, 'Where did I put that thing?')
	await expect(page.locator('.nav-problem')).toContainText('profile')
	await expect(page.locator('[data-navigation-profile]')).toHaveValue('__missing__')
	await page.locator('[data-navigation-assistant]').uncheck()
	await send(page, 'Open notes')
	await expect(page).toHaveURL(url => url.pathname === '/notes')
	expect(calls.length).toBe(2)
	expect(await page.evaluate(() => Object.entries(localStorage).filter(([key]) => key.includes('voice-control'))))
		.not.toContainEqual(expect.arrayContaining([expect.stringContaining('that thing')]))
})

test('finds an exact article, steps through a real notebook and respects filtered order', async ({
	authenticatedPage: page, apiContext, userToken,
}) => {
	const headers = {Authorization: `Bearer ${userToken}`}
	for (const title of ['研究计划', '研究记录', '会议记录']) {
		const response = await apiContext.post('/api/v2/notes', {
			headers,
			data: {title, content: 'Private text', pinned: title === '研究计划'},
		})
		expect(response.ok()).toBe(true)
	}
	await page.goto('/')
	await open(page)
	await send(page, '进入笔记然后打开《研究计划》')
	await expect(page).toHaveURL(/\/notes\/\d+$/u)
	await expect(page.locator('.note-row.is-selected')).toContainText('研究计划')
	await page.locator('#notes-search').fill('研究')
	await expect(page.locator('.note-row')).toHaveCount(2)
	await open(page)
	await send(page, '下一篇')
	await expect(page.locator('.note-row.is-selected')).toContainText('研究记录')
	await open(page)
	await send(page, '第一篇')
	await expect(page.locator('.note-row.is-selected')).toContainText('研究计划')
	await open(page)
	await send(page, '笔记的第八页')
	await expect(page.locator('.nav-problem')).toContainText('list')
	await expect(page.locator('.note-row.is-selected')).toContainText('研究计划')
})

for (const width of [320, 390, 1440]) {
	test(`captions keep the next action accessible and leave no gap after close at ${width}px`, async ({
		authenticatedPage: page,
	}) => {
		await page.setViewportSize({width, height: width === 320 ? 610 : 820})
		await page.goto('/notes')
		const top = page.locator('.notes-page__header')
		await expect(top).toBeVisible()
		await page.evaluate(() => document.fonts.ready)
		// Compare layout positions, independent of the title entrance animation.
		const position = () => top.evaluate(el => (el as HTMLElement).offsetTop)
		const before = await position()
		await open(page)
		await page.locator('[data-navigation-mode="continuous"]').click()
		await send(page, 'Open drive')
		await expect(page).toHaveURL(url => url.pathname === '/drive')
		await send(page, 'Open notes')
		await expect(page.locator(receipt)).toContainText('Open notes')
		await expect(page.locator(input)).toHaveAttribute('placeholder', 'Type the next command')
		await expect(top).toBeVisible()
		await expect.poll(() => page.evaluate(() => {
			const header = document.querySelector('.notes-page__header')!
			const dock = document.querySelector('[data-navigation-panel] .nav-window')!
			return header.getBoundingClientRect().top - dock.getBoundingClientRect().bottom
		})).toBeGreaterThanOrEqual(0)
		await top.getByRole('button', {name: 'New note'}).click({trial: true})
		await shot(page, 'voice-clearance-' + width)
		await page.locator('[data-navigation-close]').click()
		await expect.poll(position).toBe(before)
	})
}

for (const width of [390, 1440]) {
	test(`read through a long note, preview and switch to transcripts locally at ${width}px`, async ({
		authenticatedPage: page, apiContext, userToken,
	}) => {
		const content = '## Reading\n\n' + 'Long article with a private draft.\n\n'.repeat(100)
		const response = await apiContext.post('/api/v2/notes', {
			headers: {Authorization: `Bearer ${userToken}`},
			data: {title: 'Reading', content, pinned: false},
		})
		expect(response.ok()).toBe(true)
		const {id} = await response.json()
		await page.setViewportSize({width, height: 820})
		const posts: string[] = []
		page.on('request', request => {
			if (request.method() !== 'GET' && request.url().match(/\/api\/v2\/(?:ai\/navigation|notes)/u)) posts.push(request.url())
		})
		await page.goto(`/notes/${id}`)
		const article = page.locator('.note-editor__body')
		await expect(article).toHaveValue(content)
		await open(page)
		await expect(page.locator('[data-navigation-example="eye"]')).toContainText('Preview note')
		await expect(page.locator('[data-navigation-example] svg')).toHaveCount(4)
		await page.locator('[data-navigation-mode="continuous"]').click()
		await send(page, '下一屏')
		await expect.poll(() => article.evaluate(el => el.scrollTop)).toBeGreaterThan(30)
		await send(page, '预览正文')
		await expect(page.locator('.note-editor__preview')).toContainText('Reading')
		await send(page, '查看转录记录')
		await expect(page.locator('#note-transcript-panel')).toBeInViewport()
		if (width === 390) await expect(page.locator('#note-article-panel')).toBeHidden()
		await send(page, '回到正文')
		await expect(article).toBeVisible()
		await expect(article).toHaveValue(content)
		expect(posts).toEqual([])
	})
}

for (const assistant of [false, true]) {
	test('a reference returns to the actual note without exporting its ID, assistant ' + assistant, async ({
		authenticatedPage: page, apiContext, userToken,
	}) => {
		await fixture(page)
		const calls: unknown[] = []
		await page.route('**/api/v2/ai/navigation/intent', async route => {
			calls.push(route.request().postDataJSON())
			await route.fulfill({json: {intent: {page: 'note', reference: 1}}})
		})
		const headers = {Authorization: 'Bearer ' + userToken}
		for (const title of ['Private first', 'Private second']) {
			const response = await apiContext.post('/api/v2/notes', {
				headers,
				data: {title, content: 'Private text', pinned: title === 'Private first'},
			})
			expect(response.ok()).toBe(true)
		}
		await page.goto('/')
		await open(page)
		await page.locator('[data-navigation-mode="continuous"]').click()
		if (assistant) {
			await page.locator(settings).click()
			await page.locator('[data-navigation-assistant]').check()
			await page.locator('[data-navigation-done]').click()
		}
		await send(page, '打开笔记里的第二篇')
		await expect(page.locator('.note-row.is-selected')).toContainText('Private second')
		const target = page.url()
		await send(page, 'Open drive')
		await expect(page).toHaveURL(url => url.pathname === '/drive')
		await expect(page.locator(receipt)).toContainText('Open drive')
		await send(page, assistant ? 'Where did I see that earlier?' : '回到刚才那篇')
		await expect(page).toHaveURL(target)
		await expect(page.locator('.note-row.is-selected')).toContainText('Private second')
		await page.keyboard.press('Escape')
		await open(page)
		await send(page, '回到刚才那篇')
		await expect(page.locator('.nav-problem')).toContainText('last four')
		expect(calls).toEqual(assistant ? [{
			method: 'assistant',
			text: 'Where did I see that earlier?',
			connection_id: 'normal',
			recent: [
				{text: '打开笔记里的第二篇', page: 'note'},
				{text: 'Open drive', page: 'drive'},
			],
		}] : [])
	})
}

// Real Web Audio and VAD. The server below exercises only the wire protocol,
// including a conflicting interim, final text and the end-of-command barrier.
type SampleWindow = Window & {sampleTracks: MediaStreamTrack[], nextSample: () => void}
async function speakAgain(page: Page) {
	await page.evaluate(() => (window as SampleWindow).nextSample())
}
async function controlMic(page: Page, results: string[], rate = 16000, interim?: string, reuseSite = false) {
	const methods: string[] = []
	const engines: string[] = []
	await page.addInitScript(() => {
		const w = window as SampleWindow
		w.sampleTracks = []
		Object.defineProperty(navigator.mediaDevices, 'getUserMedia', {
			value: async () => {
				const context = new AudioContext()
				const destination = context.createMediaStreamDestination()
				w.nextSample = () => {
					const tone = context.createOscillator()
					tone.connect(destination)
					tone.start(context.currentTime + 0.1)
					tone.stop(context.currentTime + 0.8)
				}
				w.nextSample()
				await context.resume()
				const track = destination.stream.getAudioTracks()[0]
				w.sampleTracks.push(track)
				const stop = track.stop.bind(track)
				track.stop = () => { stop(); void context.close() }
				return destination.stream
			},
		})
	})
	await page.routeWebSocket('**/api/v2/ai/speech/live', wire => {
		const i = engines.length
		let turn = 0
		let bytes = 0
		wire.onMessage(message => {
			if (typeof message !== 'string') {
				expect(message.byteLength).toBeLessThanOrEqual(rate / 5)
				const first = bytes === 0
				bytes += message.byteLength
				if (first) wire.send(JSON.stringify({
					type: 'transcript',
					id: String(reuseSite ? turn + 1 : turn),
					text: interim ?? 'Open calendar',
					final: false,
				}))
				return
			}
			const body = JSON.parse(message)
			methods.push(body.action)
			if (body.action === 'commit') {
				expect(bytes).toBeGreaterThan(0)
				wire.send(JSON.stringify({
					type: 'transcript', id: String(reuseSite ? turn + 1 : turn), text: results[turn] || '', final: true,
				}))
				bytes = 0
				turn++
				return
			}
			if (body.action === 'stop') {
				wire.send(JSON.stringify({
					type: 'done',
					text: results[i] || '',
					request_id: 'fixture' + i,
					first_text_ms: 88,
					elapsed_ms: 1000,
					audio_duration_ms: Math.round(bytes * 500 / rate),
					finish_ms: 1,
				}))
				return
			}
			engines.push(body.site_engine ?? body.connection_id)
			if (reuseSite) expect(body.turns).toBe(true)
			wire.send(JSON.stringify({
				type: 'ready',
				turns: reuseSite,
				model: 'test',
				endpoint: 'fixture',
				sample_rate: rate,
				max_seconds: rate === 24000 ? 180 : 15,
				request_id: 'fixture' + i,
			}))
		})
	})
	return {methods, engines}
}

async function released(page: Page) {
	await expect.poll(() => page.evaluate(() => (window as SampleWindow).sampleTracks.every(t => t.readyState === 'ended'))).toBe(true)
}

for (const width of [320, 390, 1440]) {
	test('continuous captions, ordered navigation and pause without reload at ' + width, async ({
		authenticatedPage: page, apiContext, userToken,
	}) => {
		await updateUserSettings(apiContext, userToken, {language: width === 320 ? 'en' : 'zh-CN'})
		await page.setViewportSize({width, height: width < 400 ? 782 : 900})
		const spoken = await deviceSpeech(page)
		await fixture(page)
		// Keep a legacy single-utterance server in the test matrix.
		const reuse = width !== 320
		const stream = await controlMic(page, ['打开笔记', '回到工作台'], 16000, undefined, reuse)
		await page.goto('/')
		const origin = await page.evaluate(() => performance.timeOrigin)
		await open(page)
		await page.locator('[data-navigation-mode="continuous"]').click()
		await page.locator(settings).click()
		await page.locator('[data-navigation-engine]').selectOption('clear')
		await page.locator('[data-navigation-pause]').selectOption({label: width === 320 ? '0.5 s · Quick' : '0.5 秒 · 语速快'})
		await shot(page, 'voice-settings-' + width)
		await page.locator('[data-navigation-done]').click()
		await page.locator(record).click()
		await expect(page.locator(input)).toHaveValue('Open calendar')
		await expect(page.locator('[data-navigation-interim]')).toHaveText(width === 320 ? 'Live' : '临时')
		await expect(page.locator('[data-navigation-captions]')).toContainText(width === 320 ? 'Likely · Calendar' : '预判 · 日历')
		await expect(page).toHaveURL(url => url.pathname === '/')
		await expect(page.locator('[data-voice-wave]')).not.toHaveAttribute('data-level', '0')
		expect((await page.locator('.nav-window').boundingBox())!.y).toBeLessThan(42)
		await shot(page, 'voice-activity-' + width)
		await expect(page).toHaveURL(url => url.pathname === '/notes')
		await expect(page.locator(receipt)).toContainText('打开笔记')
		await speakAgain(page)
		await expect(page.locator(input)).toHaveValue('Open calendar')
		await shot(page, 'voice-follow-' + width)
		await expect(page).toHaveURL(url => url.pathname === '/')
		await expect(page.locator(receipt)).toContainText('回到工作台')
		await expect(page.locator('[data-navigation-captions]')).toContainText(width === 320 ? 'Listening' : '待听')
		expect(await page.evaluate(() => (window as SampleWindow).sampleTracks.length)).toBe(1)
		await page.locator('[data-navigation-expand]').click()
		await released(page)
		expect(stream.methods).toEqual(reuse ? ['control', 'commit', 'commit'] : ['control', 'stop', 'control', 'stop'])
		expect(stream.engines).toEqual(reuse ? ['clear'] : ['clear', 'clear'])
		expect(spoken).toEqual([])
		expect(await page.evaluate(() => performance.timeOrigin)).toBe(origin)
		expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(1)
	})
}

test('successive keyboard commands keep the dock non-modal and preserve the caret', async ({authenticatedPage: page}) => {
	await fixture(page)
	await page.goto('/')
	await open(page)
	await page.locator('[data-navigation-mode="continuous"]').click()
	await send(page, 'Open notes')
	await expect(page.locator(receipt)).toContainText('Open notes')
	await expect(page.locator(input)).toBeFocused()
	await page.keyboard.type('Open drive')
	await expect(page.locator(input)).toHaveValue('Open drive')
	await expect(page.locator(panel + ':modal')).toHaveCount(0)
	await expect(page.locator(input)).toBeFocused()
	await page.keyboard.press('Enter')
	await expect(page).toHaveURL(url => url.pathname === '/drive')
	await page.keyboard.press('Escape')
	await expect(page.locator(panel)).toHaveCount(0)
})

test('manual stop is the only commit and personal recognition never auto-starts on reopen', async ({authenticatedPage: page}) => {
	await fixture(page)
	const stream = await controlMic(page, ['Open notes'], 24000)
	await page.goto('/')
	await open(page)
	await page.locator('[data-navigation-mode="manual"]').click()
	await page.locator(settings).click()
	await page.locator('[data-navigation-source]').selectOption('personal')
	await expect(page.locator('[data-navigation-speech]')).toHaveValue('external')
	await page.locator('[data-navigation-done]').click()
	await page.locator(record).click()
	await expect(page.locator(input)).toHaveValue('Open calendar')
	const captions = page.locator('[data-navigation-captions]')
	await captions.click()
	await expect(page.locator(input)).toBeHidden()
	await expect(page.locator('[data-voice-wave]')).toBeVisible()
	await expect(page.locator(record)).toBeVisible()
	await captions.click()
	await expect(page.locator(input)).toBeVisible()
	await expect(page.locator(input)).toHaveValue('Open calendar')
	await expect(page.locator('time').filter({hasText: /^2s$/})).toBeVisible()
	await expect(page).toHaveURL(url => url.pathname === '/')
	expect(stream.methods).toEqual(['start'])
	await page.locator(record).click()
	await expect(page).toHaveURL(url => url.pathname === '/notes')
	await released(page)
	expect(stream.methods).toEqual(['start', 'stop'])
	expect(stream.engines).toEqual(['external'])
	await open(page)
	await page.locator(settings).click()
	await expect(page.locator('[data-navigation-source]')).toHaveValue('local')
	await expect(page.locator('[data-navigation-mode="manual"]')).toHaveAttribute('aria-pressed', 'true')
})

test('spoken preferences pause the microphone and optional review blocks both preview and execution', async ({
	authenticatedPage: page, apiContext, userToken,
}) => {
	await updateUserSettings(apiContext, userToken, {language: 'zh-CN'})
	await page.setViewportSize({width: 320, height: 640})
	await fixture(page)
	const calls: string[] = []
	await page.route('**/api/v2/ai/navigation/intent', route => {
		calls.push(route.request().postDataJSON().text)
		return route.fulfill({json: {intent: {page: 'calendar'}}})
	})
	const evolving = 'Where did I put that thing?'
	await controlMic(page, ['打开语音控制设置', evolving, '停止录音'], 16000, evolving)
	await page.goto('/')
	await open(page)
	await page.locator('[data-navigation-mode="continuous"]').click()
	await page.locator(record).click()
	const review = page.locator('[data-navigation-review]')
	await expect(review).toBeVisible()
	await expect(review).not.toBeChecked()
	await released(page)
	await review.check()
	await page.locator('[data-navigation-assistant]').check()
	await page.locator('[data-navigation-profile]').selectOption('fast')
	await page.locator('[data-navigation-done]').click()
	await page.locator(record).click()
	await expect(page.locator('[data-navigation-captions]')).toHaveAttribute('aria-expanded', 'true')
	await page.locator('[data-navigation-captions]').click()
	await expect(page.locator(input)).toBeHidden()
	await expect(page.locator('[data-navigation-captions]')).toHaveText('核对指令')
	await released(page)
	await expect(page.locator(input)).toHaveValue(evolving)
	await expect(page).toHaveURL(url => url.pathname === '/')
	expect(calls).toEqual([])
	expect(await page.locator(input).evaluate(el => el.scrollWidth <= el.clientWidth && el.scrollHeight <= el.clientHeight + 1)).toBe(true)
	await shot(page, 'voice-review-320')
	const corrected = 'Where did I put that thing earlier?'
	await page.locator(input).fill(corrected)
	await expect(page.locator(input)).toBeFocused()
	await page.locator('[data-navigation-submit]').click()
	await expect(page).toHaveURL(url => url.pathname === '/calendar')
	// No second confirmation to stop listening.
	await expect(page.locator(panel)).toHaveCount(0)
	await released(page)
	expect(calls).toEqual([corrected])
	await open(page)
	await page.locator(settings).click()
	await expect(review).toBeChecked()
})

test('a changing preview does not authorize even an early model response to navigate', async ({authenticatedPage: page}) => {
	await fixture(page)
	const asked: string[] = []
	await page.route('**/api/v2/ai/navigation/intent', route => {
		asked.push(route.request().postDataJSON().text)
		return route.fulfill({json: {intent: {page: 'calendar'}}})
	})
	await controlMic(page, ['Open notes'], 16000, 'Where did I put that thing?')
	await page.goto('/')
	await open(page)
	await page.locator(settings).click()
	await page.locator('[data-navigation-assistant]').check()
	await page.locator('[data-navigation-profile]').selectOption('fast')
	await page.locator('[data-navigation-done]').click()
	await page.locator(record).click()
	await expect.poll(() => asked.length).toBe(1)
	await expect(page).toHaveURL(url => url.pathname === '/notes')
	await released(page)
	expect(asked).toHaveLength(1)
})

test('preferences open silently, remember one chosen model and never fall back to another provider', async ({
	authenticatedPage: page,
}) => {
	await fixture(page)
	const stream = await controlMic(page, ['Open calendar'], 24000)
	await page.goto('/user/settings/ai?tab=transcription')
	await page.locator('[data-voice-settings]').click()
	const auto = page.locator('[data-navigation-auto]')
	await expect(auto).toBeVisible()
	await auto.check()
	await page.keyboard.press('Escape')
	await page.locator('[data-voice-settings]').click()
	await expect(auto).toBeChecked()
	await page.locator('[data-navigation-source]').selectOption('personal')
	await page.locator('[data-navigation-remember-speech]').check()
	await page.keyboard.press('Escape')
	await page.reload()
	await open(page)
	await page.locator(settings).click()
	await expect(page.locator('[data-navigation-source]')).toHaveValue('personal')
	await expect(page.locator('[data-navigation-remember-speech]')).toBeChecked()
	await expect(page.locator('[data-navigation-speech]')).toHaveValue('external')
	expect(stream.engines).toHaveLength(0)
	await page.keyboard.press('Escape')
	await page.route('**/api/v2/ai/navigation/options', route => route.fulfill({json: {
		profiles: [],
		speech: [{
			id: 'other',
			name: 'Another provider',
			model: 'other-model',
			connection_id: 'other',
			sample_rate: 24000,
			streaming: true,
		}],
		default_speech: 'other',
	}}))
	await page.reload()
	await open(page)
	await page.locator(settings).click()
	await expect(page.locator('[data-navigation-source]')).toHaveValue('personal')
	await expect(page.locator('[data-navigation-speech] option[value="other"]')).toHaveCount(1)
	await expect(page.locator(record)).toHaveCount(0)
	expect(stream.engines).toHaveLength(0)
	await page.locator('[data-navigation-source]').selectOption('local')
	await auto.uncheck()
	await page.keyboard.press('Escape')
	await open(page)
	await page.locator(settings).click()
	await expect(page.locator('[data-navigation-source]')).toHaveValue('local')
	expect(stream.engines).toHaveLength(0)
})

test('page and note steps cross the first-page boundary without looking up an ID by position', async ({
	authenticatedPage: page,
	apiContext,
	userToken,
}) => {
	const rows: {id: number, title: string}[] = []
	for (const title of ['Orchid', 'Fern', 'Jasmine', 'Lavender']) {
		const response = await apiContext.post('/api/v2/notes', {
			headers: {Authorization: 'Bearer ' + userToken},
			data: {
				title,
				content: '',
				pinned: false,
			},
		})
		expect(response.ok()).toBe(true)
		rows.push(await response.json())
	}
	await page.route(/\/api\/v2\/notes\?/u, route => {
		const cursor = Number(new URL(route.request().url()).searchParams.get('page') ?? 1)
		return route.fulfill({json: {
			items: rows.slice(2 * cursor - 2, 2 * cursor),
			page: cursor,
			per_page: 2,
			total: 4,
			total_pages: 2,
		}})
	})
	await page.goto('/notes')
	await expect(page.locator('.note-row')).toHaveCount(2)
	await open(page)
	await send(page, '下一页')
	await expect(page).toHaveURL(/\/notes\?page=2$/u)
	await expect(page.locator('.note-row').first()).toContainText('Jasmine')
	await open(page)
	await send(page, '第一篇')
	await expect(page.locator('.note-row.is-selected')).toContainText('Jasmine')
	await open(page)
	await send(page, '上一篇')
	await expect(page).toHaveURL(url => url.pathname === '/notes/' + rows[1].id && !url.search)
	await expect(page.locator('.note-row.is-selected')).toContainText('Fern')
	await open(page)
	await send(page, '下一篇')
	await expect(page.locator('.note-row.is-selected')).toContainText('Jasmine')
})
test('an uncertain answer keeps listening only in hands-free mode and a refusal leaves no stale suggestion', async ({
	authenticatedPage: page, apiContext, userToken,
}) => {
	await page.setViewportSize({width: 390, height: 844})
	await fixture(page)
	const response = await apiContext.post('/api/v2/notes', {
		headers: {Authorization: 'Bearer ' + userToken},
		data: {
			title: '研究计划草案',
			content: 'Private text',
		},
	})
	expect(response.ok()).toBe(true)
	const stream = await controlMic(page, ['打开笔记《研究计划》', '是这个吗？', '不是这个', '打开网盘', '停止录音'])
	const attempts: string[] = []
	await page.route('**/api/v2/ai/navigation/intent', async route => {
		attempts.push(route.request().method())
		await route.fulfill({json: {intent: {page: 'calendar'}}})
	})
	await page.goto('/')
	await open(page)
	await page.locator('[data-navigation-mode="continuous"]').click()
	await page.locator(settings).click()
	await page.locator('[data-navigation-pause]').selectOption({label: '0.5 s · Quick'})
	await page.locator('[data-navigation-assistant]').check()
	await page.locator('[data-navigation-profile]').selectOption('fast')
	await page.locator('[data-navigation-done]').click()
	await page.locator(record).click()
	const choice = page.locator('[data-navigation-choice]')
	await expect(choice).toContainText('研究计划草案')
	await speakAgain(page)
	await expect.poll(() => stream.methods.length).toBe(4)
	await speakAgain(page)
	await expect.poll(() => stream.engines.length).toBe(3)
	await expect(choice).toBeVisible()
	await expect(page).toHaveURL(url => url.pathname === '/')
	await expect(page.locator(receipt)).toContainText('Dismissed')
	await expect(choice).toHaveCount(0)
	await speakAgain(page)
	await expect(page).toHaveURL(url => url.pathname === '/drive')
	await speakAgain(page)
	await expect(page.locator(panel)).toHaveCount(0)
	await released(page)
	expect(stream.engines).toHaveLength(5)
	expect(attempts).toEqual([])
})

test('adaptive control survives a long quiet gap and commits only the corrected destination', async ({
	authenticatedPage: page,
}) => {
	await fixture(page)
	const stream = await controlMic(page, ['打开日历，不对，打开网盘。', '停止录音'], 16000, '打开日历')
	await page.goto('/')
	await page.evaluate(() => {
		const w = window as Window & {paths?: string[]}
		w.paths = []
		const push = window.history.pushState.bind(window.history)
		window.history.pushState = (...args) => { push(...args); w.paths?.push(location.pathname) }
	})
	await open(page)
	await page.locator('[data-navigation-mode="continuous"]').click()
	await page.locator(settings).click()
	await expect(page.locator('[data-navigation-pause]')).toHaveValue('adaptive')
	await page.locator('[data-navigation-done]').click()
	await page.locator(record).click()
	await expect(page.locator(input)).toHaveValue('打开日历')
	await expect(page).toHaveURL(url => url.pathname === '/drive')
	await expect(page.locator(receipt)).toContainText('打开日历，不对，打开网盘。')
	// Wait on the actual device clock, past the old six-second cutoff.
	const quietStart = await page.evaluate(() => performance.now())
	await page.waitForFunction(start => {
		const t = (window as SampleWindow).sampleTracks[0]
		return t.readyState === 'live' && performance.now() > start + 6700
	}, quietStart, {timeout: 9500})
	await expect(page.locator('[data-navigation-captions]')).toContainText('Listening')
	expect(stream.methods).toEqual(['control', 'stop'])
	await speakAgain(page)
	await expect(page.locator(panel)).toHaveCount(0)
	await released(page)
	expect(stream.methods).toEqual(['control', 'stop', 'control', 'stop'])
	const visited = await page.evaluate(() => (window as Window & {paths: string[]}).paths)
	expect(visited).toEqual(['/drive'])
})

test('continuous OpenAI control uses only finished commands and reuses the authenticated socket', async ({authenticatedPage: page}) => {
	await fixture(page)
	const stream = await controlMic(page, ['Open notes', '', 'Open drive', 'Stop listening'], 24000)
	await page.goto('/')
	await open(page)
	await page.locator('[data-navigation-mode="continuous"]').click()
	await page.locator(settings).click()
	await page.locator('[data-navigation-source]').selectOption('personal')
	await page.locator('[data-navigation-done]').click()
	await page.locator(record).click()
	await expect(page.locator(input)).toHaveValue('Open calendar')
	await expect(page).toHaveURL(url => url.pathname === '/')
	await expect(page).toHaveURL(url => url.pathname === '/notes')
	await speakAgain(page)
	await expect.poll(() => stream.methods.length).toBe(3)
	await expect(page).toHaveURL(url => url.pathname === '/notes')
	await speakAgain(page)
	await expect(page).toHaveURL(url => url.pathname === '/drive')
	await speakAgain(page)
	await expect(page.locator(panel)).toHaveCount(0)
	await released(page)
	expect(stream.methods).toEqual(['commands', 'commit', 'commit', 'commit', 'commit'])
	expect(stream.engines).toEqual(['external'])
	expect(await page.evaluate(() => (window as SampleWindow).sampleTracks.length)).toBe(1)
})

test('dismissing a voice review keeps the mic closed and the current page unchanged', async ({authenticatedPage: page}) => {
	await fixture(page)
	const stream = await controlMic(page, ['Open notes', 'Open drive'])
	await page.goto('/')
	await open(page)
	await page.locator('[data-navigation-mode="continuous"]').click()
	await page.locator(settings).click()
	await page.locator('[data-navigation-review]').check()
	await page.locator('[data-navigation-done]').click()
	await page.locator(record).click()
	await expect(page.locator('textarea[data-navigation-input]')).toHaveValue('Open notes')
	await released(page)
	await page.keyboard.press('Escape')
	await expect(page.locator(panel)).toHaveCount(0)
	await expect(page).toHaveURL(url => url.pathname === '/')
	await released(page)
	expect(stream.engines).toHaveLength(1)
})

test('an unfinished command continues after a second ASR segment with no premature model call', async ({
	authenticatedPage: page,
}) => {
	test.setTimeout(45000)
	await fixture(page)
	const sent: string[] = []
	await page.route('**/api/v2/ai/navigation/intent', async route => {
		sent.push(route.request().method())
		await route.fulfill({json: {intent: {page: 'unknown'}}})
	})
	const stream = await controlMic(page, ['帮我打开。', '我的网盘', '打开', '停止录音'], 16000, '打开', true)
	await page.goto('/')
	await open(page)
	await page.locator('[data-navigation-mode="continuous"]').click()
	await page.locator(settings).click()
	await page.locator('[data-navigation-assistant]').check()
	await page.locator('[data-navigation-done]').click()
	await page.locator(record).click()
	await expect(page.locator(receipt)).toContainText('Go ahead')
	await expect(page).toHaveURL(url => url.pathname === '/')
	await speakAgain(page)
	await expect(page).toHaveURL(url => url.pathname === '/drive')
	await expect(page.locator(receipt)).toContainText('帮我打开我的网盘')
	await speakAgain(page)
	await expect(page.locator(receipt)).toContainText('Go ahead')
	await speakAgain(page)
	await expect(page.locator(panel)).toHaveCount(0)
	await released(page)
	expect(sent).toHaveLength(0)
	expect(stream.methods.filter(method => method === 'control')).toHaveLength(1)
})

test('a questionable lead-in cannot open a page or run a prediction before review', async ({
	authenticatedPage: page, apiContext, userToken,
}) => {
	await updateUserSettings(apiContext, userToken, {language: 'zh-CN'})
	await page.setViewportSize({width: 390, height: 760})
	await fixture(page)
	const calls: string[] = []
	await page.route('**/api/v2/ai/navigation/intent', route => {
		calls.push(route.request().url())
		return route.fulfill({json: {intent: {page: 'calendar'}}})
	})
	const words = '得打开我上次看过的日历'
	await controlMic(page, [words, '停止录音'], 16000, words)
	await page.goto('/')
	await open(page)
	await page.locator('[data-navigation-mode="continuous"]').click()
	await page.locator(settings).click()
	await expect(page.locator('[data-navigation-review]')).not.toBeChecked()
	await page.locator('[data-navigation-assistant]').check()
	await page.locator('[data-navigation-profile]').selectOption('fast')
	await page.locator('[data-navigation-done]').click()
	await page.locator(record).click()
	await expect(page.locator(input)).toHaveValue(words)
	await released(page)
	await expect(page).toHaveURL(url => url.pathname === '/')
	expect(calls).toEqual([])
	await page.locator(input).fill('打开笔记')
	await page.locator('[data-navigation-submit]').click()
	await expect(page).toHaveURL(url => url.pathname === '/notes')
	await expect(page.locator(panel)).toHaveCount(0)
	await released(page)
	expect(calls).toEqual([])
})
