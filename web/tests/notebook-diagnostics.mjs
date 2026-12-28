import assert from 'node:assert/strict'
import { connections, expect, visit } from './notebook-fixture.mjs'

const article = 'Keep this saved article.'
const requestID = 'da4b1ac7-f23c-42c3-a69a-b8d0ce7d0e6a'
const providerID = '44bfcfc3c54143879fdaff0be709c81b'
const privateDetail = 'Synthetic provider message omitted from public diagnostics'
const button = (parent, name) => parent.getByRole('button', { name, exact: true })

async function microphone(page, mode) {
	await page.addInitScript((mode) => {
		const state = { requests: 0, tracks: [] }
		window.notebookDiagnosticMic = state
		Object.defineProperty(navigator.mediaDevices, 'getUserMedia', {
			value: async () => {
				state.requests++
				if (mode === 'pending') await new Promise((resolve) => (state.release = resolve))
				const context = new AudioContext()
				const oscillator = context.createOscillator()
				const gain = context.createGain()
				gain.gain.value = mode === 'silent' ? 0 : 0.4
				const destination = context.createMediaStreamDestination()
				oscillator.connect(gain).connect(destination)
				oscillator.start()
				for (const track of destination.stream.getAudioTracks()) {
					state.tracks.push(track)
					const stop = track.stop.bind(track)
					track.stop = () => {
						stop()
						void context.close()
					}
				}
				return destination.stream
			},
		})
	}, mode)
}

async function open(person, path, { legacy, zh, output }) {
	await visit(person, path + (legacy ? '' : '?section=transcript'), output)
	if (legacy && person.width < 901)
		await person.page.getByRole('tab', { name: zh ? /^原始转录/ : /^Raw transcript/ }).click()
}

async function scenario(person, { legacy, picture, output }, { mode, zh = false }) {
	const { page, width, call } = person
	if (zh) await call('/user/settings/general', { language: 'zh-CN' }, 'PATCH', [200, 204, 304])
	const note = await call(
		'/notes',
		{ title: 'Notebook microphone diagnostics', content: article },
		'POST',
		201,
	)
	const path = '/notes/' + note.id
	const prefix = `${width}-${mode}`
	await microphone(page, mode)
	await page.route('**/api/v2/notes/live-connections', (route) => connections(route))
	const wires = []
	const badSocket = []
	await page.routeWebSocket('**/api/v2/notes/live', (peer) => {
		const wire = { peer, bytes: 0, nonzero: 0, starts: 0 }
		wires.push(wire)
		peer.onMessage((data) => {
			if (typeof data !== 'string') {
				wire.bytes += data.byteLength
				if (data.some((sample) => sample !== 0)) wire.nonzero++
				return
			}
			const command = JSON.parse(data)
			if (command.action === 'stop') return
			if (
				command.action !== 'start' ||
				command.note_id !== note.id ||
				command.connection_id !== 'speech-fixture'
			) {
				badSocket.push('invalid command')
				return
			}
			wire.starts++
			peer.send(
				JSON.stringify({
					type: 'ready',
					sample_rate: 16000,
					offset_ms: 0,
					rotate_seconds: 420,
					request_id: requestID,
					model: 'Synthetic ASR',
					endpoint: 'wss://fixture.invalid/realtime',
				}),
			)
		})
	})
	await open(person, path, { legacy, zh, output })
	const recorder = page.locator(legacy ? '.live-voice' : '.recorder')
	const start = button(
		recorder,
		zh ? (legacy ? '开始记录' : '开始听写') : legacy ? 'Start recording' : 'Dictate',
	)
	const tracks = () =>
		page.evaluate(() => window.notebookDiagnosticMic.tracks.map((track) => track.readyState))
	await expect(start).toBeEnabled()
	assert.equal(await page.evaluate(() => window.notebookDiagnosticMic.requests), 0)
	await start.click()
	if (mode === 'pending') {
		await expect(recorder).toContainText(legacy ? 'Waiting for microphone permission' : 'Permission')
		await expect.poll(() => page.evaluate(() => !!window.notebookDiagnosticMic.release)).toBe(true)
		await picture(page, `${prefix}-waiting`)
		await button(recorder, legacy ? 'Stop and save' : 'Cancel').click()
		await page.evaluate(() => window.notebookDiagnosticMic.release())
		await expect.poll(tracks).toEqual(['ended'])
		await expect(start).toBeEnabled()
		assert.equal(wires.length, 0)
		await picture(page, `${prefix}-cancelled`)
		output('PASS late permission releases the one audio track and opens zero sockets')
	} else {
		const quiet = mode === 'silent'
		const warning = recorder.getByText(
			quiet
				? legacy
					? /当前采音接近静音/
					: '输入电平较低'
				: legacy
					? /the recognizer has not returned new text/
					: 'Uploaded, waiting for speech text',
		)
		await expect(warning).toBeVisible({ timeout: 22_000 })
		assert.equal(wires.length, 1)
		const wire = wires[0]
		assert.equal(wire.starts, 1)
		assert.ok(wire.bytes >= 8 * 32000)
		const level = recorder.getByRole('meter')
		await expect(level).toBeVisible()
		const value = () => level.evaluate((node) => node.value)
		if (quiet) {
			assert.equal(wire.nonzero, 0)
			assert.equal(await value(), legacy ? -60 : -64)
		} else {
			assert.ok(wire.nonzero > 0)
			await expect.poll(value).toBeGreaterThan(-55)
		}
		await picture(page, `${prefix}-warning`)
		if (!quiet) {
			wire.peer.send(
				JSON.stringify({ type: 'partial', id: 'one', text: 'A delayed but real interim response.' }),
			)
			await expect(recorder.getByText('A delayed but real interim response.')).toBeVisible()
			await expect(warning).toBeHidden()
		}
		wire.peer.send(
			JSON.stringify({
				type: 'error',
				code: 'invalid_audio',
				request_id: requestID,
				message: privateDetail,
				provider_code: 'CLIENT_ERROR',
				provider_request_id: providerID,
				provider_task_id: '3d274ab62ed34584a8aca2e1746db8ac',
				diagnostics: {
					elapsed_ms: 15000,
					received_bytes: 32000,
					audio_duration_ms: 1000,
					last_audio_ms: 1000,
					partial_updates: 0,
					saved_segments: 0,
					first_text_ms: 0,
					last_text_ms: 0,
				},
			}),
		)
		const alert = legacy ? recorder.locator('.live-voice__error') : recorder.getByRole('alert')
		await expect(alert).toContainText(zh ? /采样率/ : /sample rate/)
		if (legacy) await recorder.locator('summary').click()
		else {
			await button(recorder, zh ? '录音选项与连接详情' : 'Recording settings and diagnostics').click()
			await page.getByRole('dialog').locator('summary').click()
		}
		const details = legacy
			? recorder.locator('.live-voice__diagnostics')
			: page.getByRole('dialog').locator('dl')
		for (const field of [requestID, providerID, 'CLIENT_ERROR', '31.3 KiB'])
			await expect(details).toContainText(field)
		const rawDetail = await page
			.locator('body')
			.evaluate((node, detail) => node.textContent.includes(detail), privateDetail)
		output('raw provider message present in document', rawDetail)
		if (!legacy) assert.equal(rawDetail, false)
		await expect.poll(tracks).toEqual(['ended'])
		await picture(page, `${prefix}-provider-error`)
		output(
			'PASS',
			mode,
			'input PCM bytes',
			wire.bytes,
			'active packets',
			wire.nonzero,
			'safe provider diagnostics',
		)
	}
	const saved = await call(path)
	assert.equal(saved.content, article)
	assert.equal(saved.segment_count, 0)
	assert.deepEqual(badSocket, [])
	assert.deepEqual(person.errors, [])
	await person.context.close()
}

export async function diagnosticsJourney({ actor, legacy, picture, output }) {
	for (const profile of [
		{ mode: 'pending', width: 390 },
		{ mode: 'silent', width: 320, zh: true },
		{ mode: 'tone', width: 1440 },
	]) {
		await scenario(await actor('mapper', profile.width), { legacy, picture, output }, profile)
	}
}
