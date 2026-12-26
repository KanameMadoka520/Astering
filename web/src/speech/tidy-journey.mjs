import { expect } from '@playwright/test'
import assert from 'node:assert/strict'

function wav() {
	const rate = 8000
	const frames = 3200
	const b = Buffer.alloc(44 + frames * 2)
	b.write('RIFF', 0)
	b.writeUInt32LE(b.length - 8, 4)
	b.write('WAVEfmt ', 8)
	b.writeUInt32LE(16, 16)
	b.writeUInt16LE(1, 20)
	b.writeUInt16LE(1, 22)
	b.writeUInt32LE(rate, 24)
	b.writeUInt32LE(rate * 2, 28)
	b.writeUInt16LE(2, 32)
	b.writeUInt16LE(16, 34)
	b.write('data', 36)
	b.writeUInt32LE(frames * 2, 40)
	for (let i = 0; i < frames; i++) b.writeInt16LE(Math.round(1000 * Math.sin(i / 8)), 44 + i * 2)
	return b
}
export async function tidyJourney(p, state, base, shot, name) {
	const calls = [],
		uploads = [],
		messages = []
	let resume
	const gate = new Promise((resolve) => {
		resume = resolve
	})
	p.on('request', (req) => {
		if (req.url().endsWith('/messages')) messages.push(req.method())
	})
	await p.route('**/api/v2/ai/settings', (r) =>
		r.fulfill({
			json: {
				connections: [
					{ name: '撰写', id: 'local-chat', kind: 'chat', model: 'test-chat' },
					{
						name: '合成收音',
						id: 'local',
						kind: 'transcription',
						model: 'test-asr',
						protocol: 'openai-realtime',
					},
				],
				shared_connections: [
					{
						name: '共享整理',
						id: 'shared-cleanup',
						kind: 'chat',
						model: 'test-polish',
						shared_by: 'synthetic',
					},
				],
				cleanup: 'shared-cleanup',
				assistant: 'local-chat',
				transcription: 'local',
			},
		}),
	)
	await p.route('**/api/v2/ai/cleanup', async (r) => {
		calls.push(r.request().postDataJSON())
		if (calls.length === 2) await gate
		return r.fulfill({ json: { text: '整理完成。' } })
	})
	await p.route('**/api/v2/ai/transcribe', (r) => {
		uploads.push(r.request().postDataJSON())
		return r.fulfill({ json: { text: '录音文件转录。' } })
	})
	await p.goto(base + 'ai')
	const box = p.locator('.ar-composer textarea')
	const panel = p.locator('.voice-unit')
	const open = () => p.locator('.ar-composer button:has(.lucide-mic)').click()
	const settings = () => panel.locator('button:has(.lucide-settings-2)').click()
	const auto = panel.locator('[data-auto-cleanup]')
	await box.fill('Private before dictation')
	await open()
	await panel.locator('.v-mode button').nth(1).click()
	await settings()
	await expect(auto).not.toBeChecked()
	await auto.check()
	await shot(p, name + '-voice-choices')
	await settings()
	state.set('只整理这一句。')
	await panel.locator('.v-start').click()
	await expect(panel.locator('.v-heard')).toContainText('合成')
	await panel.locator('.v-stop').click()
	await expect(box).toHaveValue('Private before dictation 整理完成。')
	assert.deepEqual(calls, [{ expected_id: 'shared-cleanup', text: '只整理这一句。' }])
	await p.locator('[data-tidy-undo]').click()
	await expect(box).toHaveValue('Private before dictation 只整理这一句。')
	await settings()
	await auto.uncheck()
	await panel.locator('[data-cleanup]').click()
	await expect.poll(() => calls.length).toBe(2)
	assert.equal(calls[1].text, await box.inputValue())
	await box.fill('Typed while cleaning')
	resume()
	await p.locator('[data-tidy-status] summary').click()
	await expect(p.locator('[data-tidy-status] textarea')).toHaveValue('整理完成。')
	await expect(box).toHaveValue('Typed while cleaning')
	await panel.locator('header button:last-child').click()
	await open()
	await panel.locator('.v-mode').waitFor()
	await settings()
	await expect(auto).not.toBeChecked()
	const selected = p.waitForEvent('filechooser')
	await panel.locator('[data-audio-file]').click()
	await (await selected).setFiles({ name: 'private-name.wav', mimeType: 'audio/wav', buffer: wav() })
	await expect(box).toHaveValue('Typed while cleaning 录音文件转录。')
	assert.equal(uploads.length, 1)
	assert.equal(uploads[0].filename, 'recording.wav')
	assert.equal(uploads[0].connection_id, 'local')
	assert.equal(uploads[0].cleanup, false)
	const b = Buffer.from(uploads[0].audio, 'base64')
	assert.equal(b.readUInt32LE(24), 24000)
	assert.equal(b.readUInt16LE(22), 1)
	assert.equal(calls.length, 2)
	assert.equal(messages.length, 0)
	await shot(p, name + '-recording-import')
	await hold(p, state, shot, name)
	assert.equal(messages.length, 0)
	console.log(
		'voice cleanup: opt-in suffix only, undo, late proposal, private file conversion 8→24 kHz, no messages',
		name,
	)
}

// Real pointer capture and Web Audio on the local Chromium test browser.
// No runtime JS hooks call the hold implementation directly.
async function hold(p, state, shot, name) {
	const mic = p.locator('.ar-composer .dictation-control')
	const box = p.locator('.ar-composer textarea')
	const panel = p.locator('.voice-unit')
	const cdp = await p.context().newCDPSession(p)
	const touch = async (type, point) =>
		cdp.send('Input.dispatchTouchEvent', { type, touchPoints: point ? [point] : [] })
	try {
		await panel.locator('header button:last-child').click()
		await box.clear()
		if (name.startsWith('1440')) {
			await mic.hover()
			await p.mouse.down()
			await p.waitForTimeout(380)
			await expect(panel).not.toBeVisible()
			await p.mouse.up()
			await panel.locator('.v-start').waitFor()
			await expect(panel.locator('.v-stop')).toHaveCount(0)
			await panel.locator('header button:last-child').click()
			return
		}
		const start = async () => {
			const { x, y, width, height } = await mic.boundingBox()
			const point = { x: x + width / 2, y: y + height / 2, id: 1 }
			await touch('touchStart', point)
			return point
		}
		state.set('Press and release')
		// Permission / module loading may finish after the finger is gone.
		let ready
		const options = new Promise((resolve) => {
			ready = resolve
		})
		await p.route(
			'**/api/v2/ai/navigation/options',
			async (r) => {
				await options
				return r.fallback()
			},
			{ times: 1 },
		)
		const started = state.started()
		await start()
		await panel.waitFor()
		await touch('touchEnd')
		ready()
		await expect(panel).not.toBeVisible()
		assert.equal(state.started(), started)
		await start()
		await expect(panel.locator('.v-heard')).toContainText('合成')
		await touch('touchEnd')
		await expect(box).toHaveValue('Press and release')
		await expect(panel).not.toBeVisible()
		const point = await start()
		await expect(panel.locator('.v-heard')).toContainText('合成')
		await touch('touchMove', { ...point, y: point.y - 96 })
		await expect(panel).toContainText('Release to cancel')
		await shot(p, name + '-hold-cancel')
		await touch('touchEnd')
		await expect(panel).not.toBeVisible()
		await expect(box).toHaveValue('Press and release')
		await mic.tap()
		await panel.locator('.v-start').waitFor()
		await expect(panel.locator('.v-stop')).toHaveCount(0)
		await panel.locator('header button:last-child').click()
		console.log('touch: late permission, hold, release, slide-up cancellation and tap', name)
	} finally {
		await cdp.detach()
	}
}
