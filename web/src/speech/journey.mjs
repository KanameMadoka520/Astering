import { expect } from '@playwright/test'
import assert from 'node:assert/strict'

// Production bundles, synthetic resources only. Audio is generated locally by
// Web Audio. Never record the operator's microphone or connect to a real ASR.
export async function voiceFixture(p) {
	const project = {
		id: 714,
		title: '光路',
		views: [{ id: 715, title: '主视图', project_id: 714, view_kind: 'kanban' }],
	}
	const task = {
		id: 717,
		project_id: 714,
		title: '合成任务',
		position: 1,
		index: 1,
		done: false,
		labels: [],
		assignees: [],
	}
	const buckets = Array.from({ length: 10 }, (_, index) => ({
		id: 720 + index,
		title: index === 8 ? '验收' : '阶段 ' + (index + 1),
		project_view_id: 715,
		position: index + 1,
		count: index ? 0 : 1,
		tasks: index ? [] : [task],
	}))
	await p.route('**/api/v2/tasks/717**', (r) => {
		const path = new URL(r.request().url()).pathname
		if (path.endsWith('/reactions')) return r.fulfill({ json: {} })
		return r.fulfill({
			json: path.endsWith('/717')
				? task
				: path.endsWith('routine')
					? { enabled: false }
					: { items: [], total_pages: 1 },
		})
	})
	let book = { revision: 0, aliases: [] }
	let decisions = []
	let starts = 0
	let longStarts = 0
	let commands = 0
	let commits = 0
	let result = '合成听写，不自动发送。'
	await p.route(/\/api\/v2\/projects(?:\?|$)/, (r) =>
		r.fulfill({ json: { items: [project], total_pages: 1 } }),
	)
	await p.route('**/api/v2/projects/714/**', (r) =>
		r.fulfill({
			json: r.request().url().includes('announcement')
				? { title: '公告', content: '离线测试', updated: '2026-03-12T01:00:00Z' }
				: { items: buckets, total_pages: 1 },
		}),
	)
	await p.route('**/api/v2/ai/navigation**', (r) => {
		const path = new URL(r.request().url()).pathname.split('/').pop()
		switch (path) {
			case 'aliases':
				if (r.request().method() !== 'GET') {
					const body = r.request().postDataJSON()
					assert.equal(body.revision, book.revision)
					book = { revision: book.revision + 1, aliases: body.aliases }
				}
				return r.fulfill({ json: book })
			case 'options':
				return r.fulfill({
					json: {
						default_speech: 'local',
						speech: [
							{ id: 'local', name: '合成收音', model: 'test-asr', sample_rate: 24000, streaming: true },
						],
						profiles: [{ id: 'fast', name: '合成模板', connection_id: 'mock', model: 'mock-llm' }],
					},
				})
			case 'intent':
				decisions.push(r.request().postDataJSON())
				return r.fulfill({ json: { intent: { page: 'drivePinned' }, suggest_only: true } })
			default:
				return r.fulfill({ json: { personal: true, options: true, assistant: true } })
		}
	})
	await p.route('**/api/v2/notes/live-connections', (r) =>
		r.fulfill({
			json: [
				{
					id: 'local',
					model: 'test-asr',
					name: '合成收音',
					sample_rate: 24000,
					protocol: 'openai-realtime',
					default: true,
					endpoint: 'mock',
				},
			],
		}),
	)
	await p.routeWebSocket('**/api/v2/ai/speech/live', (ws) => {
		let frames = 0
		let dictating = false
		let controlling = false
		ws.onMessage((data) => {
			if (typeof data !== 'string') {
				frames++
				if (dictating) {
					if (frames === 1) {
						ws.send(JSON.stringify({ type: 'transcript', id: 'a', text: '草稿', final: false }))
						ws.send(JSON.stringify({ type: 'transcript', id: 'b', text: '第二句。', final: true }))
						ws.send(JSON.stringify({ type: 'transcript', id: 'a', text: '第一句。', final: true }))
						ws.send(JSON.stringify({ type: 'transcript', id: 'a', text: '第一句。', final: true }))
					}
					return
				}
				if (frames === 1)
					ws.send(
						JSON.stringify({
							type: 'transcript',
							id: controlling ? String(commits + 1) : 1,
							text: '合成',
							final: false,
						}),
					)
				return
			}
			const message = JSON.parse(data)
			if (message.action === 'start' || message.action === 'dictate') {
				assert.equal(message.connection_id, 'local')
				assert.ok(message.token)
				if (message.action === 'dictate') {
					assert.equal(message.navigation, false)
					dictating = true
					longStarts++
				} else starts++
				ws.send(JSON.stringify({ type: 'ready', sample_rate: 24000, model: 'test-asr' }))
			}
			if (message.action === 'commands') {
				assert.equal(message.navigation, true)
				assert.equal(message.connection_id, 'local')
				assert.ok(message.token)
				controlling = true
				commands++
				ws.send(JSON.stringify({ type: 'ready', sample_rate: 24000, model: 'test-asr' }))
			}
			if (message.action === 'commit') {
				assert.ok(frames > 0 && controlling)
				frames = 0
				commits++
				const final = JSON.stringify({
					type: 'transcript',
					id: String(commits),
					final: true,
					text: commits === 1 ? '资料档案' : '打开日历',
				})
				ws.send(final)
				ws.send(final)
			}
			if (message.action === 'stop') {
				if (controlling) return
				assert.ok(frames > 0)
				if (dictating) {
					ws.send(JSON.stringify({ type: 'transcript', id: 'c', text: '结束。', final: true }))
					ws.send(JSON.stringify({ type: 'done', text: '第一句。\n第二句。\n结束。' }))
				} else ws.send(JSON.stringify({ type: 'done', text: result }))
			}
		})
	})
	await p.addInitScript(() => {
		// The WebKit wrapper for MediaDevices may be GC'ed between context
		// creation and a later click. Pin the synthetic device to this page.
		const devices = navigator.mediaDevices ?? {}
		Object.defineProperty(navigator, 'mediaDevices', { value: devices, configurable: true })
		devices.getUserMedia = async () => {
			const ctx = new AudioContext()
			await ctx.resume()
			const tone = ctx.createOscillator(),
				gain = ctx.createGain(),
				sink = ctx.createMediaStreamDestination()
			tone.frequency.value = 445
			gain.gain.value = 0.18
			window.__tone = (on) => {
				gain.gain.value = on ? 0.18 : 0
			}
			tone.connect(gain).connect(sink)
			tone.start()
			const track = sink.stream.getAudioTracks()[0]
			window.__syntheticTrack = track
			const stop = track.stop.bind(track)
			track.stop = () => {
				stop()
				void ctx.close()
			}
			return sink.stream
		}
		window.__testMicrophone = devices.getUserMedia
	})
	return {
		decisions,
		started: () => starts,
		longStarts: () => longStarts,
		control: () => [commands, commits],
		set: (s) => {
			result = s
		},
	}
}

export async function dictate(p, state, shot, name) {
	const box = p.locator('.ar-composer textarea')
	const panel = p.locator('.voice-unit')
	await p.locator('.ar-composer button:has(.lucide-mic)').click()
	await panel.locator('.v-mode button').nth(1).click()
	await panel.locator('.v-start').click()
	await expect(panel.locator('.v-heard')).toContainText('合成')
	await shot(p, name + '-microphone')
	await panel.locator('.v-stop').click()
	await expect(box).toHaveValue('合成听写，不自动发送。')
	await box.clear()
	await panel.locator('.v-mode button').nth(2).click()
	await panel.locator('.v-start').click()
	await expect(box).toHaveValue('第一句。 第二句。')
	await box.fill('手工调整。')
	await panel.locator('.v-stop').click()
	await expect(box).toHaveValue('手工调整。 结束。')
	await panel.locator('.v-mode').waitFor()
	assert.equal(state.longStarts(), 1)
	await panel.locator('header button:last-child').click()
	await box.clear()
	assert.equal(state.started(), 1)
}

export async function navigate(p, state, base, shot, name, media) {
	const panel = p.locator('.voice-unit')
	const open = p.getByRole('button', { name: /^(语音控制|Voice control)$/ })
	await p.goto(base + 'projects/714/715')
	const announcement = p.locator('.announcement')
	await expect(announcement.locator('[data-announcement-open="714"]')).toBeVisible()
	await expect(announcement.locator('h2')).toHaveText('公告')
	await expect(announcement.locator('.announcement-preview')).toContainText('离线测试')
	await p.context().setOffline(true)
	try {
		await p.locator('.mast .offline').waitFor()
		await shot(p, name + '-offline')
		const [width, right] = await p.evaluate(() => [
			innerWidth,
			document.querySelector('.mast .identity').getBoundingClientRect().right,
		])
		assert.ok(right <= width, 'account clipped ' + width + '/' + right)
	} finally {
		await p.context().setOffline(false)
	}
	await open.click()
	await panel.locator('.v-mode').waitFor()
	// Dictation defaults do not give voice control permission to send audio.
	const settings = panel.getByRole('button', { name: /^(语音设置|Voice settings)$/ })
	await expect(settings).toHaveAttribute('aria-expanded', 'true')
	const recognizer = panel.locator('label select').first()
	await expect(recognizer).toHaveValue('')
	const source = await recognizer.locator('option').filter({ hasText: '合成收音' }).getAttribute('value')
	assert.ok(source)
	await recognizer.selectOption(source)
	await panel.locator('details summary').click()
	await panel.locator('details input').fill('资料档案')
	await panel.locator('details select').selectOption('drive')
	await panel.locator('details form button').click()
	await expect(panel.locator('details strong')).toHaveText('资料档案')
	await panel.locator('details summary').click()
	await shot(p, name + '-commands')
	const send = async (phrase) => {
		const type = panel.locator('input[type=text]')
		await type.fill(phrase)
		await type.press('Enter')
	}
	await send('删除项目 光路')
	await expect(panel.locator('.v-output')).toBeVisible()
	assert.equal(new URL(p.url()).pathname, '/projects/714/715')
	assert.equal(state.decisions.length, 0)
	await p.locator('[data-open="717"]').evaluate((node) => node.click())
	await expect(p.locator('dialog.detail[open] .voice-unit')).toBeVisible()
	await expect(p.locator('dialog.detail[open] .ar-open')).toBeVisible()
	await send('资料档案')
	await expect(p.locator('dialog.detail[open]')).toHaveCount(0)
	await expect(p).toHaveURL(base + 'drive')
	assert.equal(state.decisions.length, 0)
	await panel.locator('button:has(.lucide-chevron-down)').click()
	await send('打开光路的看板')
	await expect(p).toHaveURL(base + 'projects/714/715')
	await expect(p.locator('[data-lane="720"]')).toBeInViewport()
	await expect(p.locator('[data-lane="728"]')).not.toBeInViewport()
	await panel.locator('button:has(.lucide-chevron-down)').click()
	await send('跳到验收那一列')
	await expect(p.locator('[data-station="728"]')).toHaveAttribute('aria-current', 'true')
	await expect(p.locator('[data-lane="728"]')).toBeInViewport({ ratio: 0.4 })
	await panel.locator('button:has(.lucide-settings-2)').click()
	await panel.locator('[data-command-profile]').selectOption({ index: 1 })
	await send('想了解一下文件夹里的常用资料')
	const choice = panel.locator('.v-body > ol button').first()
	await choice.waitFor()
	assert.equal(state.decisions[0].profile_id, 'fast')
	assert.equal(state.decisions[0].connection_id, 'mock')
	assert.equal(state.decisions[0].recent.length, 0)
	await choice.click()
	await expect(p).toHaveURL(base + 'drive?show=pinned')
	if (media) {
		state.set('打开日历')
		await panel.locator('button:has(.lucide-chevron-down)').click()
		await panel.locator('.v-mode button').nth(1).click()
		await panel.locator('.v-start').click()
		await panel.locator('.v-signal.live').waitFor()
		await panel.locator('.v-stop').click()
		await expect(p).toHaveURL(base + 'calendar')
		assert.equal(state.started(), 2)
		await panel.locator('button:has(.lucide-chevron-down)').click()
		await panel.locator('.v-mode button').nth(2).click()
		await panel.locator('.v-start').click()
		const utterance = async () => {
			await expect(panel.locator('.v-heard')).toContainText('合成')
			await p.evaluate(() => window.__tone(false))
		}
		await utterance()
		await expect(p).toHaveURL(base + 'drive')
		await p.evaluate(() => window.__tone(true))
		await utterance()
		await expect(p).toHaveURL(base + 'calendar')
		await panel.locator('.v-stop').click()
		await panel.locator('.v-stop').waitFor({ state: 'hidden' })
		assert.deepEqual(state.control(), [1, 2])
		console.log('voice: one control socket and two commands, ignored duplicate finals')
	}
	await panel.locator('button:has(.lucide-chevron-down)').click()
	await panel.locator('button:has(.lucide-settings-2)').click()
	await panel.locator('[data-voice-diagnostics]').click()
	await expect(panel.locator('.trace-row').first()).toBeVisible()
	await p.evaluate(() => {
		Object.defineProperty(navigator, 'clipboard', {
			value: {
				writeText: async (value) => {
					window.__traceCopy = value
				},
			},
			configurable: true,
		})
	})
	await panel.locator('[data-copy-trace]').click()
	const report = JSON.parse(await p.evaluate(() => window.__traceCopy))
	assert.equal(report.format, 'astering-voice-1')
	assert.ok(report.attempts.some((r) => r.path === 'shortcut' && r.outcome === 'done'))
	assert.ok(
		report.attempts.some((r) => r.path === 'assistant' && r.outcome === 'choose' && r.preview === true),
	)
	assert.ok(report.attempts.some((r) => r.path === 'selection' && r.outcome === 'done'))
	assert.ok(report.attempts.some((r) => r.outcome === 'unsafe'))
	if (media) assert.ok(report.attempts.some((r) => r.source === 'personal' && r.asrMs >= 0 && r.pauseMs >= 0))
	assert.doesNotMatch(JSON.stringify(report), /光路|资料|文件夹|mock|fast|projects|synthetic|test-asr/)
	await shot(p, name + '-voice-diagnostics')
	await panel.locator('[data-clear-trace]').click()
	await expect(panel.locator('.trace-row')).toHaveCount(0)
	console.log('voice: private timing report, copied and cleared', name)
	await send('提醒我明天交报告')
	await panel.locator('[data-voice-draft]').click()
	await expect(p.locator('.ar-composer textarea')).toHaveValue('提醒我明天交报告')
	assert.ok(!decodeURI(p.url()).includes('报告'))
	assert.equal(state.decisions.length, 1)
	await expect(panel).toHaveCount(0)
	console.log('voice: blocked write, shortcut, project/column, assistant chooser, offline header OK', name)
}
