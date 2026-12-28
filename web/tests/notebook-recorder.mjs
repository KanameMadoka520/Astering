import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { base, expect, launch, account, session, shot, connections } from './notebook-fixture.mjs'

const browser = await launch()
const owner = await account()
const other = await account()
const create = (title) =>
	owner.call('/notes', { title, content: 'Keep the paper original.' }, { status: 201 })
const note = await create('Notebook microphone fixture')
const next = await create('Second notebook fixture')
const path = '/notes/' + note.id
const { context, page, errors } = await session(browser, { width: 390, height: 844 }, owner.credentials)
let listed = true
let pendingPermission = false
let releasedPermission = false
const wires = []
let writes = 0

try {
	await page.addInitScript(() => {
		localStorage.setItem('astering.ui.notes.instrument', 'fine')
		window.testTracks = []
		window.testHoldPermission = false
		window.testPermissions = 0
		const acquire = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices)
		navigator.mediaDevices.getUserMedia = async (constraints) => {
			window.testPermissions++
			if (window.testHoldPermission) {
				window.testPermissionWaiting = true
				await new Promise((resolve) => (window.testReleasePermission = resolve))
			}
			const stream = await acquire(constraints)
			window.testTracks.push(...stream.getTracks())
			return stream
		}
	})
	const tracksEnded = () =>
		page.evaluate(() => window.testTracks.every((track) => track.readyState === 'ended'))
	await page.route('**/api/v2/notes/live-connections', (route) =>
		listed ? connections(route, true) : route.fulfill({ json: [] }),
	)
	page.on('request', (req) => {
		if (req.method() === 'POST' && /attachments|\/transcribe$/.test(new URL(req.url()).pathname)) writes++
	})
	await page.routeWebSocket('**/api/v2/notes/live', (peer) => {
		const wire = { peer, bytes: 0, closed: false, stops: 0, start: undefined }
		wires.push(wire)
		peer.onClose(() => {
			wire.closed = true
		})
		peer.onMessage((data) => {
			try {
				if (typeof data !== 'string') {
					assert.ok(data.byteLength > 0 && data.byteLength <= 3200)
					wire.bytes += data.byteLength
					return
				}
				const message = JSON.parse(data)
				if (message.action === 'stop') {
					wire.stops++
					return
				}
				assert.equal(message.action, 'start')
				assert.equal(message.connection_id, 'speech-fixture')
				assert.ok(typeof message.token === 'string' && message.token.length > 10)
				wire.start = {
					id: message.note_id,
					offset: message.offset_ms,
					recording: message.recording_id,
					clock: message.recording_started_at,
					recordedOffset: message.recording_offset_ms,
				}
				peer.send(
					JSON.stringify({
						type: 'ready',
						offset_ms: wire.start.offset,
						sample_rate: 16000,
						rotate_seconds: 30,
						model: 'Synthetic ASR',
						endpoint: 'wss://fixture.invalid/realtime',
						request_id: 'fixture',
					}),
				)
			} catch (error) {
				errors.push(error.name)
			}
		})
	})
	page.on('websocket', (wire) => {
		const expected = base.replace('http:', 'ws:') + '/api/v2/notes/live'
		if (wire.url().startsWith(base.replace('http:', 'ws:') + '/api/v2/notes/live') && wire.url() !== expected)
			errors.push('Unexpected speech socket origin or query')
	})
	const button = (name) => page.getByRole('button', { name, exact: true })
	const recorder = page.locator('.recorder')
	const rows = page.locator('[data-segment]')
	const add = async (wire, text, reply = true) => {
		const duration = Math.round(wire.bytes / 32)
		const received = await owner.call(
			path + '/segments/import',
			{
				client_id: randomUUID(),
				text,
				start_ms: wire.start.offset,
				end_ms: wire.start.offset + duration,
				recording_id: wire.start.recording,
				recording_started_at: wire.start.clock,
				recording_offset_ms: wire.start.recordedOffset,
				timezone: 'Asia/Shanghai',
			},
			{ status: 201 },
		)
		if (reply) wire.peer.send(JSON.stringify({ type: 'segment', ...received }))
		return received
	}
	const emit = (wire, event) => wire.peer.send(JSON.stringify(event))
	const select = async () => {
		await button('Recording settings and diagnostics').click()
		await page.getByLabel('Live speech connection').selectOption('speech-fixture')
		await page.getByRole('dialog').getByRole('button', { name: 'Done' }).click()
	}
	const switchIdentity = async (count) => {
		// Dismissing the warning keeps the first microphone alive. Leaving
		// closes its graph and opening another notebook requires a new gesture.
		const first = wires.at(-1)
		const before = wires.length
		page.once('dialog', (dialog) => dialog.dismiss())
		await button('Back to notes').click()
		assert.ok(page.url().startsWith(base + path))
		assert.equal(await tracksEnded(), false)
		page.once('dialog', (dialog) => dialog.accept())
		await button('Back to notes').click()
		await page.waitForURL(base + '/notes')
		await expect.poll(tracksEnded).toBe(true)
		await expect.poll(() => first.closed).toBe(true)
		await page.locator('a[data-note="' + next.id + '"]').click()
		await page.getByRole('button', { name: /^Transcript/ }).click()
		await select()
		assert.equal(wires.length, before)
		await button('Dictate').click()
		await expect.poll(() => wires[before]?.bytes ?? 0).toBeGreaterThan(0)
		const current = wires[before]
		assert.equal(current.start.id, next.id)
		assert.notEqual(current.start.recording, first.start.recording)

		await page.locator('.identity').click()
		page.once('dialog', (dialog) => dialog.accept())
		const remembered = page.waitForResponse(
			(response) =>
				response.request().method() === 'POST' && response.url().endsWith('/account-sessions/remember'),
		)
		await button('Remember and switch').click()
		assert.equal((await remembered).status(), 200)
		await page.locator('#password').waitFor()
		await expect.poll(tracksEnded).toBe(true)
		await expect.poll(() => current.closed).toBe(true)
		await page.locator('input[autocomplete=username]').fill(other.credentials.username)
		await page.locator('#password').fill(other.credentials.password)
		await button('Sign in').click()
		await expect(page.locator('.identity')).toBeVisible()
		await page.goto(base + path + '?section=transcript')
		await expect(page.getByText('This note does not exist or is unavailable.')).toBeVisible()
		await expect(recorder).toHaveCount(0)
		await expect(page.getByText('Committed just before the network interruption.')).toHaveCount(0)
		assert.equal(wires.length, before + 1)
		assert.equal((await owner.call(path)).segment_count, count)
		assert.equal((await owner.call('/notes/' + next.id)).segment_count, 0)
		await shot(page, '05-private-note-after-switch')
	}
	await page.goto(base + path + '?section=transcript')
	await expect(button('Dictate')).toBeDisabled()
	await select()
	await expect(button('Dictate')).toBeEnabled()
	await shot(page, '01-ready-phone')
	assert.equal(await page.evaluate(() => window.testPermissions), 0)

	// A cancelled prompt may deliver an actual stream after a new gesture.
	await page.evaluate(() => (window.testHoldPermission = true))
	await button('Dictate').click()
	await expect.poll(() => page.evaluate(() => window.testPermissionWaiting)).toBe(true)
	pendingPermission = true
	const cancel = button('Cancel').or(button('Stop'))
	await cancel.click()
	await page.evaluate(() => {
		window.testHoldPermission = false
		window.testReleasePermission()
	})
	releasedPermission = true
	await expect.poll(() => page.evaluate(() => window.testTracks.length)).toBe(1)
	await expect.poll(tracksEnded).toBe(true)
	assert.equal(wires.length, 0)
	await button('Dictate').click()
	await expect.poll(() => wires[0]?.bytes ?? 0).toBeGreaterThanOrEqual(6400)
	assert.equal(wires[0].start.id, note.id)
	emit(wires[0], { type: 'partial', id: 'temporary', text: 'Unconfirmed draft words' })
	await expect(recorder).toContainText('Unconfirmed draft words')
	await expect(rows).toHaveCount(0)
	assert.equal((await owner.call(path)).content, 'Keep the paper original.')

	if (process.env.SUITE === 'identity') {
		await add(wires[0], 'Committed just before the network interruption.')
		await expect(rows).toHaveCount(1)
		await switchIdentity(1)
		assert.deepEqual(errors, [])
		console.log('Notebook change and account switch both released the original microphone and socket.')
	} else {
		// The first sentence commits, then the socket dies before it can return a receipt.
		await add(wires[0], 'Committed just before the network interruption.', false)
		wires[0].peer.close({ code: 1011, reason: 'wire fixture' })
		await expect.poll(() => wires[1]?.bytes ?? 0).toBeGreaterThanOrEqual(6400)
		assert.equal(wires[1].start.recording, wires[0].start.recording)
		assert.equal(wires[1].start.clock, wires[0].start.clock)
		assert.equal(wires[1].start.offset, Math.round(wires[0].bytes / 32))
		assert.equal(wires[1].start.recordedOffset, wires[1].start.offset)
		await expect(recorder).toContainText('Check for missing final words')
		const baseline = process.env.SUITE === 'baseline'
		if (baseline) {
			assert.equal(await rows.count(), 0)
			await shot(page, '02-baseline-committed-tail-missing')
			console.log('Before: persisted tail omitted after reconnect; browser showed no transcript rows.')
			assert.deepEqual(errors, [])
		} else {
			await expect(rows).toHaveText(/Committed just before the network interruption/)
			await expect(recorder).not.toContainText('Unconfirmed draft words')
			await expect(page.getByRole('meter', { name: 'Microphone input' })).toBeVisible()
			await button('Expand meters').click()
			await expect(recorder.getByRole('status')).toContainText('1 segment in note')
			await shot(page, '02-recovered-phone')
			const second = await add(wires[1], 'A sentence during the resumed recording.')
			emit(wires[1], { type: 'segment', ...second })
			if (!baseline) await expect(recorder.getByRole('status')).toContainText('2 segments in note')
			await rows.first().getByRole('checkbox').check()

			await page.evaluate(() => {
				window.testTracks.find((track) => track.readyState === 'live').enabled = false
			})
			await expect(recorder).toContainText('Low input level', { timeout: 11_000 })
			await page.evaluate(() => {
				window.testTracks.find((track) => track.readyState === 'live').enabled = true
			})
			await expect(recorder).not.toContainText('Low input level')
			await button('Recording settings and diagnostics').click()
			await page.getByLabel('Meter display').selectOption('static')
			await page.getByRole('dialog').getByRole('button', { name: 'Done' }).click()
			await expect(recorder).toHaveAttribute('data-detail', 'static')
			const rotor = recorder.locator('figure .rotor').first()
			const transform = await rotor.getAttribute('style')
			await page.waitForTimeout(1000)
			assert.equal(await rotor.getAttribute('style'), transform)
			await expect(page.getByRole('meter', { name: 'Microphone input' })).toBeVisible()
			await shot(page, '02-live-static-phone')

			// Let the browser and the AudioWorklet run in real time through a complete 30 s
			// fixture window. Production providers can return a longer window.
			await expect.poll(() => wires[1].stops, { timeout: 45_000 }).toBe(1)
			if (!baseline) await expect(recorder.getByRole('status')).toContainText('Changing connection')
			const rotateBytes = wires[1].bytes
			assert.ok(rotateBytes >= 960000 && rotateBytes <= 963200)
			await add(wires[1], 'The rotation tail was saved before the next connection.')
			emit(wires[1], { type: 'done' })
			await expect.poll(() => wires[2]?.bytes ?? 0).toBeGreaterThanOrEqual(6400)
			assert.equal(wires[2].start.recording, wires[0].start.recording)
			assert.equal(wires[2].start.offset, wires[1].start.offset + Math.round(rotateBytes / 32))
			assert.equal(wires[2].start.recordedOffset, wires[2].start.offset)
			if (!baseline) {
				await expect(rows).toHaveCount(2)
				await expect(rows.first().getByRole('checkbox')).toBeChecked()
				await button('Paused · Resume').click()
				await expect(rows).toHaveCount(3)
				await button('Edit').click()
				await expect(page.getByRole('textbox', { name: 'Article' })).toHaveValue('Keep the paper original.')
				assert.ok(!(await tracksEnded()))
				await page.getByRole('button', { name: /^Transcript/ }).click()
			}

			await button('Stop').click()
			await expect.poll(() => wires[2].stops).toBe(1)
			await expect.poll(tracksEnded).toBe(true)
			await expect(recorder).toContainText('Finishing')
			const stoppedTime = await recorder.locator('time').textContent()
			await page.waitForTimeout(1100)
			assert.equal(await recorder.locator('time').textContent(), stoppedTime)
			await add(wires[2], 'The final tail was confirmed after the microphone closed.')
			emit(wires[2], { type: 'done' })
			await expect(button('Dictate')).toBeEnabled()
			if (!baseline) {
				await expect(recorder).toContainText('Recording finished')
				await expect(recorder).toContainText('4 segments in note')
				await expect(rows).toHaveCount(4)
				await shot(page, '03-finished-phone')
			}
			assert.equal((await owner.call(path)).segment_count, 4)
			assert.equal(writes, 0)

			// Keeping the same note open, the shared connection list refresh revokes capture.
			await button('Dictate').click()
			await expect.poll(() => wires[3]?.bytes ?? 0).toBeGreaterThan(0)
			listed = false
			await page.evaluate(() => window.dispatchEvent(new Event('visibilitychange')))
			await expect(recorder.getByRole('alert')).toContainText('Connection no longer available', {
				timeout: 35_000,
			})
			await expect.poll(tracksEnded).toBe(true)
			await expect(button('Dictate')).toBeDisabled()
			await expect.poll(() => wires[3].closed).toBe(true)
			assert.equal(wires[3].stops, 0)
			await shot(page, '04-shared-connection-revoked')

			listed = true
			await page.reload()
			await select()
			const restart = wires.length
			await button('Dictate').click()
			await expect.poll(() => wires[restart]?.bytes ?? 0).toBeGreaterThan(0)
			await switchIdentity(4)

			assert.deepEqual(errors, [])
			console.log(
				'Completed real-time rotation, interim/final, lost receipt, shared revocation and media cleanup.',
				{
					wires: wires.length,
					capturedBytes: wires.reduce((total, wire) => total + wire.bytes, 0),
				},
			)
		}
	}
} catch (error) {
	console.error({
		pendingPermission,
		releasedPermission,
		errors,
		wireBytes: wires.map(({ bytes, closed, stops }) => ({ bytes, closed, stops })),
	})
	await shot(page, 'failure').catch(() => {})
	throw error
} finally {
	await context.close()
	await browser.close()
}
