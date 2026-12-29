import assert from 'node:assert/strict'
import { expect, visit } from './notebook-fixture.mjs'

const original = 'Keep the edited article intact.'
const first = 'An idea saved while the recording is still open.'
const last = 'A final thought saved after pressing stop.'
const interim = 'A sentence still being recognized.'
const requestID = 'da4b1ac7-f23c-42c3-a69a-b8d0ce7d0e6a'
const profiles = [
	{
		id: 'dashscope-fixture',
		name: 'Local DashScope fixture',
		protocol: 'dashscope-asr',
		model: 'fun-asr-realtime',
		base_url: 'https://speech.example.invalid/api-ws/v1/inference',
		endpoint: 'wss://speech.example.invalid/api-ws/v1/inference',
		sample_rate: 16000,
	},
	{
		id: 'openai-fixture',
		name: 'Local OpenAI fixture',
		protocol: 'openai-realtime',
		model: 'gpt-live-transcribe',
		base_url: 'https://speech.example.invalid/v1',
		endpoint: 'wss://speech.example.invalid/v1/realtime?intent=transcription',
		sample_rate: 24000,
	},
]
const button = (parent, name) => parent.getByRole('button', { name, exact: true })

async function microphone(page) {
	await page.addInitScript(() => {
		const mic = { requests: 0, tracks: [] }
		window.notebookPreferenceMic = mic
		Object.defineProperty(navigator.mediaDevices, 'getUserMedia', {
			value: async () => {
				mic.requests++
				const context = new AudioContext()
				const source = context.createOscillator()
				const destination = context.createMediaStreamDestination()
				source.connect(destination)
				source.start()
				for (const track of destination.stream.getAudioTracks()) {
					mic.tracks.push(track)
					const stop = track.stop.bind(track)
					track.stop = () => {
						stop()
						void context.close()
					}
				}
				return destination.stream
			},
		})
	})
}

async function scenario(person, profile, { add, legacy, picture, transcript, output }) {
	const { page, width, call } = person
	const zh = width === 320
	await page.setViewportSize({ width, height: zh ? 740 : 1000 })
	await call('/user/settings/general', { language: zh ? 'zh-CN' : 'en' }, 'PATCH', [200, 204, 304])
	const note = await call('/notes', { title: 'Notebook recording choices', content: original }, 'POST', 201)
	const path = '/notes/' + note.id
	const detail = '/api/v2' + path
	const other = profiles.find(({ id }) => id !== profile.id)
	await call('/ai/settings', {
		connections: profiles.map(({ id, name, model, protocol, base_url }) => ({
			id,
			name,
			model,
			protocol,
			base_url,
			kind: 'transcription',
			api_key: 'fixture-key-only',
		})),
		transcription: profile.id,
		assistant: '',
		cleanup: '',
	})
	const catalog = await call('/notes/live-connections')
	assert.equal(catalog.length, profiles.length)
	for (const { id, endpoint, sample_rate } of profiles) {
		const actual = catalog.find((item) => item.id === id)
		assert.deepEqual(
			{ endpoint: actual?.endpoint, rate: actual?.sample_rate, selected: Boolean(actual?.default) },
			{ endpoint, rate: sample_rate, selected: id === profile.id },
		)
	}
	await microphone(page)
	const sockets = []
	const during = []
	const uploads = []
	let recording = false
	page.on('request', (request) => {
		const path = new URL(request.url()).pathname
		if (recording && path === detail) during.push(request.method())
		if (request.method() === 'POST' && /attachments|\/transcribe$/.test(path)) uploads.push(path)
	})
	await page.routeWebSocket('**/api/v2/notes/live', (peer) => {
		const wire = { peer, bytes: 0, frameSizes: new Set(), stops: 0 }
		sockets.push(wire)
		peer.onMessage((data) => {
			if (typeof data !== 'string') {
				wire.firstFrame ??= data.byteLength
				wire.bytes += data.byteLength
				wire.frameSizes.add(data.byteLength)
				return
			}
			const command = JSON.parse(data)
			if (command.action === 'stop') {
				wire.stops++
				return
			}
			wire.start = {
				kind: command.action,
				note: command.note_id,
				connection: command.connection_id,
				append: command.append_to_article,
			}
			wire.capture = {
				recording: command.recording_id,
				clock: command.recording_started_at,
				offset: command.recording_offset_ms,
			}
			peer.send(
				JSON.stringify({
					type: 'ready',
					offset_ms: 0,
					rotate_seconds: 420,
					request_id: requestID,
					...profile,
				}),
			)
		})
	})
	const raw = page.getByRole(legacy ? 'tab' : 'button', {
		name: zh ? (legacy ? /^原始转录/ : /^转录/) : /^Transcript/,
	})
	const startName = zh ? (legacy ? '开始记录' : '开始听写') : legacy ? 'Start recording' : 'Dictate'
	const stopName = zh ? (legacy ? '停止并保存' : '结束') : legacy ? 'Stop and save' : 'Stop'
	const recorder = page.locator(legacy ? '.live-voice' : '.recorder')
	const start = button(recorder, startName)
	const options = legacy
		? recorder.locator('summary')
		: button(recorder, zh ? '录音选项与连接详情' : 'Recording settings and diagnostics')
	const settings = legacy ? recorder : page.getByRole('dialog')
	const close = legacy ? options : button(settings, zh ? '完成' : 'Done')
	const picker = legacy
		? recorder.locator('.live-voice__connection select')
		: settings.getByRole('combobox', { name: zh ? '实时识别连接' : 'Live speech connection' })
	const microphoneRequests = () => page.evaluate(() => window.notebookPreferenceMic.requests)
	const checkbox = (name) => settings.getByRole('checkbox', { name, exact: true })
	const automatic = checkbox(
		zh
			? legacy
				? '将确认的原始转录自动追加到文章'
				: '新识别的分段直接追加到笔记正文'
			: legacy
				? 'Automatically append confirmed transcripts to the article'
				: 'Append new segments to the article',
	)
	const background = checkbox(
		zh
			? '浏览器支持时，切换标签页后继续录音'
			: legacy
				? 'Continue after switching tabs, when supported'
				: 'Keep recording in background tabs when supported',
	)
	const awake = checkbox(
		zh
			? '录音时尽量保持屏幕常亮'
			: legacy
				? 'Try to keep the screen awake while recording'
				: 'Keep screen awake while recording if supported',
	)
	const readPreferences = async () => (await call('/user')).settings.frontend_settings
	const setPrefs = async (value) => {
		for (const [field, check] of [
			['live_notes_allow_background', background],
			['live_notes_keep_awake', awake],
		]) {
			await check.setChecked(value)
			await expect.poll(async () => (await readPreferences())[field]).toBe(value)
		}
	}
	const open = async () => {
		await visit(person, path + (legacy ? '' : '?section=transcript'), output)
		if (legacy && zh) await raw.tap()
		await expect(start).toBeEnabled()
	}

	await open()
	await options.click()
	await expect(picker.locator('option[value]:not([value=""])')).toHaveCount(2)
	await expect(picker).toHaveValue(profile.id)
	await picker.selectOption(other.id)
	await expect(
		settings
			.getByText(legacy ? `${other.sample_rate / 1000} kHz` : `${other.sample_rate} Hz`, {
				exact: false,
			})
			.first(),
	).toBeVisible()
	await expect(settings.getByText(other.endpoint, { exact: legacy })).toBeVisible()
	await expect(automatic).not.toBeChecked()
	await setPrefs(true)
	await open()
	assert.equal(await microphoneRequests(), 0)
	assert.equal(sockets.length, 0)
	await options.click()
	await expect(background).toBeChecked()
	await expect(awake).toBeChecked()
	await expect(automatic).not.toBeChecked()
	await expect(picker).toHaveValue(profile.id)
	await expect(settings.getByText(profile.endpoint, { exact: legacy })).toBeVisible()
	await close.click()

	recording = true
	await start.click()
	await expect.poll(() => sockets[0]?.bytes ?? 0).toBeGreaterThanOrEqual(6400)
	const wire = sockets[0]
	assert.equal(sockets.length, 1)
	assert.deepEqual(wire.start, { kind: 'start', note: note.id, connection: profile.id, append: false })
	assert.ok(wire.frameSizes.has(profile.sample_rate / 5))
	assert.ok([...wire.frameSizes].every((length) => length > 0 && length <= profile.sample_rate / 5))
	assert.equal(wire.firstFrame, profile.sample_rate / 5)
	wire.peer.send(JSON.stringify({ type: 'partial', id: 'first', text: interim }))
	await expect(recorder.getByText(interim)).toBeVisible()
	const one = await add(person, path, first, { ...wire.capture, end: 1000 })
	assert.equal(one.segment.article_appended, false)
	wire.peer.send(JSON.stringify({ type: 'segment', id: 'first', ...one }))
	await expect(transcript(page, first)).toHaveCount(1)
	await expect(recorder.getByText(interim)).toBeHidden()
	if (legacy) await expect(recorder).toContainText(zh ? '正在录音并识别' : 'Recording and transcribing')
	else await expect(recorder.locator('[data-phase="recording"]')).toContainText(zh ? '听写中' : 'Recording')
	assert.equal(wire.stops, 0)
	await expect
		.poll(async () => Number(await recorder.getByRole('meter').getAttribute('value')))
		.toBeGreaterThan(-55)
	if (zh) {
		const article = page.getByRole(legacy ? 'tab' : 'button', { name: legacy ? '文章' : '正文', exact: true })
		await article.tap()
		if (legacy) await page.getByRole('button', { name: /正在录音.*查看/ }).tap()
		else {
			await expect(raw).toHaveAccessibleDescription('正在进行听写')
			await picture(page, '320-article-during-active-recording')
			await raw.tap()
		}
		await expect(raw).toHaveAttribute(legacy ? 'aria-selected' : 'aria-pressed', 'true')
		await expect(transcript(page, first)).toBeVisible()
	}
	await picture(page, `${width}-first-raw-receipt-before-stop`)
	await button(recorder, stopName).click()
	await expect.poll(() => wire.stops).toBe(1)
	const tail = await add(person, path, last, { ...wire.capture, start: 1000, end: 1600 })
	assert.equal(tail.segment.article_appended, false)
	wire.peer.send(JSON.stringify({ type: 'segment', id: 'last', ...tail }))
	wire.peer.send(
		JSON.stringify({
			type: 'done',
			request_id: requestID,
			diagnostics: {
				elapsed_ms: 2500,
				received_bytes: wire.bytes,
				audio_duration_ms: Math.round((wire.bytes * 500) / profile.sample_rate),
				last_audio_ms: 2000,
				partial_updates: 1,
				saved_segments: 2,
				first_text_ms: 200,
				last_text_ms: 2400,
			},
		}),
	)
	await expect(transcript(page, last)).toHaveCount(1)
	await expect(start).toBeEnabled()
	if (legacy) await expect(recorder).toContainText(zh ? '记录已结束' : 'Recording finished')
	else
		await expect(recorder.locator('[data-phase="idle"]')).toContainText(
			zh ? '听写已结束' : 'Recording finished',
		)
	const tracks = () =>
		page.evaluate(() => window.notebookPreferenceMic.tracks.map((track) => track.readyState))
	await expect.poll(tracks).toEqual(['ended'])
	assert.equal(await microphoneRequests(), 1)
	recording = false
	const stored = await call(path)
	assert.equal(stored.content, original)
	assert.equal(stored.revision, note.revision)
	assert.equal(stored.segment_count, 2)
	assert.deepEqual(during, [], 'no browser article GET or write during this recording')
	assert.deepEqual(uploads, [])
	await options.click()
	if (legacy) {
		const diagnostics = recorder.locator('.live-voice__diagnostics')
		await expect(diagnostics).toContainText(requestID)
		await expect(diagnostics).toContainText(
			zh ? '1 次临时字幕 · 2 段已保存' : '1 interim updates · 2 segments saved',
		)
	} else {
		await settings.getByText(zh ? '本次诊断' : 'Session diagnostics', { exact: true }).click()
		const field = (name) =>
			settings.locator('dt').getByText(name, { exact: true }).locator('xpath=following-sibling::dd[1]')
		await expect(field(zh ? '诊断编号' : 'Request ID')).toHaveText(requestID)
		await expect(field(zh ? '临时字幕' : 'Interim events')).toHaveText('1')
		await expect(field(zh ? '本次实时回执' : 'Live save receipts')).toHaveText('2')
		await expect(field(zh ? '已交给浏览器发送' : 'Sent to socket')).not.toHaveText(/^0 B · 0$/)
	}
	await picture(page, `${width}-finished-diagnostics`)
	await open()
	await expect(transcript(page, first)).toHaveCount(1)
	await expect(transcript(page, last)).toHaveCount(1)
	await options.click()
	await expect(background).toBeChecked()
	await expect(awake).toBeChecked()
	await setPrefs(false)
	await open()
	await options.click()
	await expect(background).not.toBeChecked()
	await expect(awake).not.toBeChecked()
	await expect(automatic).not.toBeChecked()
	assert.equal(await microphoneRequests(), 0)
	assert.equal(sockets.length, 1)
	assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1), false)
	await picture(page, `${width}-preferences-off-after-reload`)
	output(`PASS ${width} ${profile.protocol} raw-only recording`, {
		pcmBytes: wire.bytes,
		articleRequests: during.length,
		rawSegments: stored.segment_count,
	})
}

async function articleReach(person, { legacy, picture, output }) {
	const { page, context, call } = person
	await page.setViewportSize({ width: 320, height: 640 })
	await page.route('**/api/v2/notes/live-connections', (route) =>
		route.fulfill({ json: [{ ...profiles[0], default: true }] }),
	)
	await call('/user/settings/general', { language: 'en' }, 'PATCH', [200, 204, 304])
	const markdown = 'First line\n\nSecond line'
	const note = await call(
		'/notes',
		{ title: 'Notebook editing in a short window', content: markdown },
		'POST',
		201,
	)
	const path = '/notes/' + note.id
	const writes = []
	page.on('request', (request) => {
		if (new URL(request.url()).pathname === '/api/v2' + path && request.method() !== 'GET')
			writes.push(request.method())
	})
	await visit(person, path, output)
	const editor = page.getByRole('textbox', { name: legacy ? 'Article in Markdown' : 'Article', exact: true })
	await expect(editor).toHaveValue(markdown)
	await expect(editor).toBeInViewport({ ratio: 0.27 })
	if (legacy) {
		const header = page.locator('.notes-page__header')
		await expect(button(header, 'New note')).toBeInViewport()
		await expect(button(header, 'Delete')).toBeInViewport()
	} else {
		await expect(button(page, 'Back to notes')).toBeInViewport()
		await expect(button(page, 'More actions')).toBeInViewport()
		const more = button(page, 'More actions')
		await more.press('Enter')
		await expect(button(page.getByRole('dialog'), 'Delete note')).toBeVisible()
		await page.keyboard.press('Escape')
		await expect(page.getByRole('dialog')).toHaveCount(0)
		await expect(more).toBeFocused()
		await more.press('Enter')
		await button(page.getByRole('dialog'), 'Delete note').press('Enter')
		const confirm = page.getByRole('dialog', { name: 'Permanently delete note?' })
		await expect(confirm).toBeVisible()
		await button(confirm, 'Cancel').press('Enter')
		await expect(confirm).toHaveCount(0)
		await expect(more).toBeFocused()
	}
	await picture(page, '320x640-article-first-viewport')
	const raw = page.getByRole(legacy ? 'tab' : 'button', { name: legacy ? /^Raw transcript/ : /^Transcript/ })
	await raw.click()
	await expect(editor).toBeHidden()
	await page.keyboard.press('ArrowLeft')
	if (!legacy) {
		await expect(button(page, 'Read')).toBeFocused()
		await expect(page.locator('.article')).toContainText('Second line')
		await page.keyboard.press('Home')
		await expect(button(page, 'Edit')).toBeFocused()
	}
	await expect(editor).toHaveValue(markdown)
	await expect(editor).toBeInViewport({ ratio: 0.27 })
	await page.setViewportSize({ width: 1120, height: 680 })
	await page.getByRole('button', { name: legacy ? /^Raw transcript/ : /^Transcript/ }).click()
	const panel = legacy
		? page.locator('#note-transcript-panel')
		: page.getByRole('region', { name: 'Raw transcript' })
	await expect(panel).toBeFocused()
	if (legacy) await expect(panel.getByRole('heading').first()).toBeInViewport()
	const dictate = button(panel, legacy ? 'Start recording' : 'Dictate')
	await expect(dictate).toBeInViewport()
	await expect(dictate).toBeEnabled()
	if (!legacy) {
		const split = await page.locator('.panels').evaluate((element) => ({
			width: element.clientWidth,
			article: element.querySelector('.article').clientWidth,
			source: element.querySelector('.transcript').clientWidth,
		}))
		output('1120 pane geometry', split)
		assert.ok(split.article >= 320 && split.source >= 320, 'both desktop panes retain usable width')
	}
	await picture(page, '1120-recording-in-reach-while-article-kept')
	await expect(editor).toHaveValue(markdown)
	await expect(editor).toBeInViewport()
	assert.deepEqual(writes, [])
	assert.equal((await call(path)).revision, note.revision)
	await context.close()
	output('PASS 320x640 article viewport, keyboard return and 1120 transcript focus without writes')
}

export async function recordingPreferences(context) {
	const wide = await context.actor('mapper', 1440)
	await scenario(wide, profiles[0], context)
	await wide.context.close()
	const touch = await context.actor('reader', 320)
	await scenario(touch, profiles[1], context)
	await touch.context.close()
}

export async function articleViewport(context) {
	await articleReach(await context.actor('mapper', 320), context)
}
