import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { account, connections, expect, folder, launch, session, visit } from './notebook-fixture.mjs'

const desktop = process.env.INSTRUMENT_PROFILE === 'desktop'
const observe = process.env.INSTRUMENT_OBSERVE === '1'
const profile = desktop ? { width: 1366, height: 900 } : { width: 390, height: 844 }
const browser = await launch()
const owner = await account()
await owner.call(
	'/user/settings/general',
	{
		frontend_settings: { live_notes_allow_background: true, live_notes_auto_append: false },
	},
	{ method: 'PATCH' },
)
const original = 'Original article remains separate from the captured transcript.'
const note = await owner.call('/notes', { title: 'Calibration recorder', content: original }, { status: 201 })
const path = '/notes/' + note.id
const { context, page, errors } = await session(browser, profile, owner.credentials)
const report = { viewport: profile, phases: [], defects: [] }
const wires = []
let authorized = true
let outOfScopeWrites = 0

function verify(name, condition, data = undefined) {
	report.phases.push({ name, condition, data })
	console.log(name, condition ? 'PASS' : 'FAIL', data ?? '')
	if (condition) return
	report.defects.push(name)
	if (!observe) assert.fail(name)
}
const button = (parent, name) => parent.getByRole('button', { name, exact: true })
const recorder = page.locator('.recorder')
const clock = recorder.locator('time')
const phase = recorder.locator('[data-phase]')
const signal = recorder.getByRole('meter', { name: 'Microphone input' })
const readout = recorder.locator('.state').getByText(/\b(?:B|KiB|MiB|GiB)\/s/)
const saved = page.locator('[data-segment]')
const settingsButton = button(recorder, 'Recording settings and diagnostics')
const preferences = page.getByRole('dialog', { name: 'Recording settings and diagnostics' })
const activate = (item) => (desktop ? item.click() : item.tap())
const screenshot = (tag) => page.screenshot({ path: join(folder, `${tag}.png`), animations: 'disabled' })
const shownLevel = () => signal.evaluate((meter) => meter.value)
const latest = () => wires.at(-1)
const emit = (wire, value) => wire.peer.send(JSON.stringify(value))
const tracks = () => page.evaluate(() => window.synthRecorder.tracks.map((track) => track.readyState))
const gain = (value) =>
	page.evaluate((value) => {
		window.synthRecorder.setGain(value)
	}, value)
const geometry = () =>
	recorder.locator('figure').evaluate((node) => {
		const rotors = [...node.querySelectorAll('.rotor')]
		return {
			rotors: rotors.map((element) =>
				Number(element.style.transform.match(/rotate\(([-.\d]+)deg\)/)?.[1] ?? 0),
			),
			painted: rotors.map((element) => {
				const transform = new DOMMatrix(getComputedStyle(element).transform)
				return (Math.atan2(transform.b, transform.a) * 180) / Math.PI
			}),
			holes: Number(node.querySelector('pattern').getAttribute('x')),
		}
	})

async function persist(wire, text) {
	const end = wire.start.offset_ms + Math.round(wire.bytes / 32)
	return owner.call(
		path + '/segments/import',
		{
			client_id: randomUUID(),
			text,
			start_ms: wire.start.offset_ms,
			end_ms: end,
			recording_id: wire.start.recording_id,
			recording_started_at: wire.start.recording_started_at,
			recording_offset_ms: wire.start.recording_offset_ms,
			timezone: wire.start.timezone,
		},
		{ status: 201 },
	)
}

async function watchDecorations() {
	await page.evaluate(() => {
		const state = window.synthRecorder
		state.mutations = { paper: 0, signal: 0 }
		state.observer?.disconnect()
		state.observer = new MutationObserver((records) => {
			for (const record of records) {
				const node = record.target instanceof Element ? record.target : record.target.parentElement
				if (node?.closest('figure')) state.mutations.paper++
				else if (node?.closest('.signal')) state.mutations.signal++
			}
		})
		state.observer.observe(document.querySelector('.recorder'), {
			attributes: true,
			characterData: true,
			childList: true,
			subtree: true,
			attributeFilter: ['x', 'd', 'style', 'fill', 'width'],
		})
	})
}
const mutations = () => page.evaluate(() => window.synthRecorder.mutations)
const noMutations = ({ paper, signal }) => paper === 0 && signal === 0
const circularError = (delta, period) =>
	Math.abs(((((delta + period / 2) % period) + period) % period) - period / 2)

async function hideDocument() {
	const other = await context.newPage()
	await other.bringToFront()
	if (await page.evaluate(() => document.hidden)) {
		return {
			real: true,
			restore: async () => {
				await page.bringToFront()
				await other.close()
			},
		}
	}
	await page.evaluate(() => {
		Object.defineProperty(document, 'hidden', { value: true, configurable: true })
		Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true })
		document.dispatchEvent(new Event('visibilitychange'))
	})
	return {
		real: false,
		restore: async () => {
			await page.bringToFront()
			await page.evaluate(() => {
				delete document.hidden
				delete document.visibilityState
				document.dispatchEvent(new Event('visibilitychange'))
			})
			await other.close()
		},
	}
}

try {
	await page.addInitScript(() => {
		localStorage.setItem('astering.ui.notes.instrument', 'fine')
		const state = { requests: 0, tracks: [] }
		window.synthRecorder = state
		Object.defineProperty(navigator.mediaDevices, 'getUserMedia', {
			value: async () => {
				state.requests++
				const source = new AudioContext()
				const oscillator = source.createOscillator()
				oscillator.frequency.value = 440
				const volume = source.createGain()
				volume.gain.value = 0.06
				state.setGain = (value) => {
					volume.gain.value = value
				}
				const output = source.createMediaStreamDestination()
				oscillator.connect(volume).connect(output)
				oscillator.start()
				for (const track of output.stream.getAudioTracks()) {
					state.tracks.push(track)
					const stop = track.stop.bind(track)
					track.stop = () => {
						stop()
						void source.close()
					}
				}
				return output.stream
			},
		})
	})
	await page.route('**/api/v2/notes/live-connections', (route) =>
		authorized ? connections(route) : route.fulfill({ json: [] }),
	)
	page.on('request', (req) => {
		if (req.method() === 'POST' && /attachments|\/transcribe$/.test(new URL(req.url()).pathname))
			outOfScopeWrites++
	})
	await page.routeWebSocket('**/api/v2/notes/live', (peer) => {
		const wire = { peer, bytes: 0, frames: 0, rms: 0, stops: 0, closed: false }
		wires.push(wire)
		peer.onClose(() => {
			wire.closed = true
		})
		peer.onMessage((data) => {
			if (typeof data !== 'string') {
				assert.ok(data.byteLength > 0 && data.byteLength <= 3200 && data.byteLength % 2 === 0)
				wire.bytes += data.byteLength
				wire.frames++
				let sum = 0
				for (let offset = 0; offset < data.byteLength; offset += 2)
					sum += (data.readInt16LE(offset) / 32768) ** 2
				wire.rms = Math.sqrt(sum / (data.byteLength / 2))
				return
			}
			const message = JSON.parse(data)
			if (message.action === 'stop') {
				wire.stops++
				return
			}
			assert.equal(message.action, 'start')
			assert.equal(message.note_id, note.id)
			assert.equal(message.connection_id, 'speech-fixture')
			wire.start = {
				offset_ms: message.offset_ms,
				timezone: message.timezone,
				recording_id: message.recording_id,
				recording_started_at: message.recording_started_at,
				recording_offset_ms: message.recording_offset_ms,
			}
			emit(wire, {
				type: 'ready',
				offset_ms: wire.start.offset_ms,
				sample_rate: 16000,
				rotate_seconds: 30,
				model: 'Synthetic ASR',
				endpoint: 'wss://fixture.invalid/realtime',
				request_id: 'instrument-fixture',
			})
		})
	})
	await visit({ page, errors }, path + '?section=transcript', console.log)
	await expect(button(recorder, 'Dictate')).toBeEnabled()
	await settingsButton.press('Enter')
	await expect(preferences).toBeVisible()
	await screenshot('01-settings')
	await page.keyboard.press('Escape')
	await expect(preferences).toBeHidden()
	verify(
		'Escape restores recording settings focus',
		await settingsButton.evaluate((item) => item === document.activeElement),
	)
	await expect(recorder.locator('figure')).toHaveCount(0)
	assert.equal(wires.length, 0)
	const connectionButton = recorder.getByRole('button', { name: /Synthetic speech fixture/ })
	await connectionButton.press('Enter')
	await activate(button(preferences, 'Done'))
	await expect(preferences).toBeHidden()
	verify(
		'Done restores the connection button that opened settings',
		await connectionButton.evaluate((item) => item === document.activeElement),
	)
	await activate(button(recorder, 'Dictate'))
	await expect.poll(() => latest()?.bytes ?? 0).toBeGreaterThanOrEqual(6400)
	const first = latest()
	await expect.poll(shownLevel).toBeGreaterThan(-33)
	const low = await shownLevel()
	await gain(0.35)
	await expect.poll(shownLevel).toBeGreaterThan(-15)
	await expect.poll(() => first.rms).toBeGreaterThan(0.2)
	const high = await shownLevel()
	const wireLevel = 20 * Math.log10(first.rms)
	verify('Meter follows two real PCM levels', high - low > 10 && Math.abs(high - wireLevel) < 1.5, {
		low,
		high,
		wireLevel,
	})
	await screenshot('02-live-collapsed')
	await activate(button(recorder, 'Expand meters'))
	await expect(recorder.locator('figure')).toBeVisible()
	const initial = await geometry()
	await expect.poll(async () => (await geometry()).rotors[0]).toBeLessThan(initial.rotors[0] - 15)
	const advancing = await geometry()
	const distance = (-advancing.rotors[0] * Math.PI * 25) / 180
	verify(
		'Paper perforations agree with both 25-unit rollers',
		circularError(advancing.holes + distance, 10) < 0.01 &&
			advancing.rotors[0] === advancing.rotors[1] &&
			advancing.painted.every((angle) => circularError(angle - advancing.rotors[0], 360) < 0.02),
		advancing,
	)
	await screenshot('03-live-fine-expanded')

	if (desktop) {
		const visibility = await hideDocument()
		try {
			await page.waitForTimeout(150)
			const bytes = first.bytes
			await watchDecorations()
			await expect.poll(() => first.bytes - bytes).toBeGreaterThanOrEqual(32000)
			const changed = await mutations()
			verify('Hidden document keeps PCM but freezes decorations', noMutations(changed), {
				nativeVisibility: visibility.real,
				mutations: changed,
				bytes: first.bytes - bytes,
			})
		} finally {
			await visibility.restore()
		}
		await expect.poll(async () => (await geometry()).rotors[0]).toBeLessThan(advancing.rotors[0] - 10)
	} else {
		await page.setViewportSize({ width: profile.width, height: 220 })
		await page.locator('.workspace').evaluate((item) => {
			item.scrollTop = 0
		})
		await expect(recorder.locator('figure')).not.toBeInViewport()
		await page.waitForTimeout(150)
		const bytes = first.bytes
		await watchDecorations()
		await expect.poll(() => first.bytes - bytes).toBeGreaterThanOrEqual(32000)
		const changed = await mutations()
		verify('Off-screen paper keeps PCM but freezes decorations', changed.paper === 0, {
			mutations: changed,
			bytes: first.bytes - bytes,
		})
		await page.setViewportSize(profile)
		await expect(recorder.locator('figure')).toBeInViewport()
		await expect.poll(async () => (await geometry()).rotors[0]).toBeLessThan(advancing.rotors[0] - 10)
	}

	await page.emulateMedia({ reducedMotion: 'reduce' })
	await expect(recorder).toHaveAttribute('data-detail', 'static')
	const stationary = await geometry()
	const bytes = first.bytes
	await expect.poll(() => first.bytes - bytes).toBeGreaterThanOrEqual(32000)
	await expect.poll(shownLevel).toBeGreaterThan(-15)
	verify(
		'Reduced motion keeps a real meter and static paper',
		stationary.rotors.every((angle) => angle === 0) &&
			JSON.stringify(await geometry()) === JSON.stringify(stationary),
		stationary,
	)
	await screenshot('04-live-reduced-motion')
	await page.emulateMedia({ reducedMotion: 'no-preference' })
	await expect(recorder).toHaveAttribute('data-detail', 'fine')
	await expect.poll(async () => (await geometry()).rotors[0]).toBeLessThan(advancing.rotors[0])

	if (desktop) {
		const atMute = first.bytes
		await gain(0)
		await expect.poll(shownLevel).toBe(-64)
		await expect(recorder).toContainText('Low input level')
		verify(
			'Sustained silence shows the warning while sending zero-level PCM',
			first.rms === 0 && first.bytes >= atMute + 256000,
			{
				bytes: first.bytes - atMute,
			},
		)
		await gain(0.35)
		await expect.poll(shownLevel).toBeGreaterThan(-15)
		await expect(recorder).not.toContainText('Low input level')
		await expect.poll(() => first.stops, { timeout: 42000 }).toBe(1)
		await expect(phase).toHaveText(/Changing connection/)
		const receipt = await persist(first, 'A saved segment at the end of the rolling window.')
		emit(first, { type: 'segment', ...receipt })
		emit(first, { type: 'done' })
		await expect.poll(() => wires[1]?.bytes ?? 0).toBeGreaterThanOrEqual(6400)
		const second = latest()
		verify(
			'A real 30-second rollover preserves the recording and offset',
			first.bytes >= 960000 &&
				first.bytes <= 963200 &&
				second.start.recording_id === first.start.recording_id &&
				second.start.offset_ms === Math.round(first.bytes / 32),
			{ bytes: first.bytes, frames: first.frames, offset: second.start.offset_ms },
		)
	} else {
		await activate(settingsButton)
		await preferences.getByLabel('Meter display').selectOption('eco')
		await activate(button(preferences, 'Done'))
		await expect(recorder).toHaveAttribute('data-detail', 'eco')
		const economy = await geometry()
		const atEconomy = first.bytes
		await expect.poll(() => first.bytes - atEconomy).toBeGreaterThanOrEqual(32000)
		verify(
			'Economy shows a real live level without turning the capstans',
			economy.rotors.every((angle) => angle === 0) &&
				JSON.stringify(await geometry()) === JSON.stringify(economy) &&
				(await shownLevel()) > -15,
			economy,
		)
		await screenshot('08-live-economy')
		await activate(settingsButton)
		await preferences.getByLabel('Meter display').selectOption('fine')
		await activate(button(preferences, 'Done'))
		await expect.poll(async () => (await geometry()).rotors[0]).toBeLessThan(advancing.rotors[0])
	}

	const interrupted = latest()
	emit(interrupted, { type: 'partial', id: 'temporary', text: 'Interim text before the socket disappears.' })
	await expect(recorder).toContainText('Interim text before the socket disappears.')
	const oldCount = wires.length
	interrupted.peer.close({ code: 1011, reason: 'synthetic transport cut' })
	await expect(phase).toContainText('Reconnecting')
	await expect(recorder).not.toContainText('Interim text before the socket disappears.')
	await expect.poll(() => wires[oldCount]?.bytes ?? 0).toBeGreaterThanOrEqual(6400)
	const resumed = latest()
	verify(
		'Reconnect does not rewind or replay the handed-off bytes',
		resumed.start.recording_id === interrupted.start.recording_id &&
			resumed.start.offset_ms === interrupted.start.offset_ms + Math.round(interrupted.bytes / 32),
		{ oldBytes: interrupted.bytes, resumedOffset: resumed.start.offset_ms },
	)
	await expect(readout).toBeVisible()

	await activate(button(recorder, 'Stop'))
	await expect(phase).toHaveText(/Finishing/)
	verify('Finishing hides the previous live transfer rate', (await readout.count()) === 0)
	await expect.poll(tracks).toEqual(['ended'])
	await expect.poll(() => resumed.stops).toBe(1)
	await expect.poll(shownLevel).toBe(-64)
	const stopped = { clock: await clock.textContent(), paper: await geometry() }
	await watchDecorations()
	await page.waitForTimeout(1150)
	verify(
		'Stop freezes time, meter and paper while awaiting the final receipt',
		(await clock.textContent()) === stopped.clock &&
			JSON.stringify(await geometry()) === JSON.stringify(stopped.paper) &&
			noMutations(await mutations()),
		stopped,
	)
	await screenshot('05-stopped-awaiting-final')
	const tail = await persist(resumed, 'A final tail saved after the microphone stopped.')
	emit(resumed, { type: 'segment', ...tail })
	emit(resumed, { type: 'segment', ...tail })
	emit(resumed, { type: 'done' })
	await expect(phase).toContainText('Recording finished')
	await expect(saved).toHaveCount(desktop ? 2 : 1)
	await expect(saved.getByText('A final tail saved after the microphone stopped.')).toHaveCount(1)
	const after = await owner.call(path)
	verify(
		'Final receipt is visible once and does not change the article',
		after.segment_count === (desktop ? 2 : 1) && after.content === original && outOfScopeWrites === 0,
	)
	await screenshot('06-final-receipt')
	await activate(button(recorder, 'Collapse meters'))
	await expect(recorder.locator('figure')).toHaveCount(0)
	await watchDecorations()
	await page.waitForTimeout(1150)
	verify('Folded idle instrument does not paint decorations', noMutations(await mutations()))

	const beforeLoss = wires.length
	await activate(button(recorder, 'Dictate'))
	await expect.poll(() => wires[beforeLoss]?.bytes ?? 0).toBeGreaterThan(0)
	emit(latest(), { type: 'partial', id: 'revoked', text: 'Text lost when authorization is revoked.' })
	await expect(recorder).toContainText('Text lost when authorization is revoked.')
	authorized = false
	emit(latest(), { type: 'error', code: 'authentication', text: 'Private error text' })
	await expect(recorder.getByRole('alert')).toContainText('Voice access expired')
	await expect(button(recorder, 'Dictate')).toBeDisabled()
	await expect.poll(tracks).toEqual(['ended', 'ended'])
	await expect.poll(() => latest().closed).toBe(true)
	assert.equal(wires.length, beforeLoss + 1)
	await expect(recorder).not.toContainText(/Private error text|Text lost when authorization is revoked/)
	verify(
		'Revocation drops pending text and closes without a final send',
		latest().stops === 0 && (await owner.call(path)).segment_count === after.segment_count,
	)
	await screenshot('07-revoked')
	assert.deepEqual(errors, [])
} finally {
	await writeFile(join(folder, 'measurements.json'), JSON.stringify(report, null, 2))
	await context.close()
	await browser.close()
}
