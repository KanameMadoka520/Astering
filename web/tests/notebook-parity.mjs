import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { base, connections, expect, folder, launch, visit } from './notebook-fixture.mjs'
import { diagnosticsJourney } from './notebook-diagnostics.mjs'
import { editingJourney, handoffJourney } from './notebook-handoff.mjs'
import { sharedJobJourney } from './notebook-shared-job.mjs'
import { transcriptPages } from './notebook-parity-pages.mjs'
import { transcriptClock } from './notebook-parity-clock.mjs'
import { transcriptJob } from './notebook-parity-transcript-job.mjs'
import { articleReceipt, createReceipt } from './notebook-parity-receipts.mjs'
import { articleViewport, recordingPreferences } from './notebook-parity-recording-prefs.mjs'

const { password, version, suite, peer } = JSON.parse(readFileSync(0, 'utf8'))
const legacy = version === 'legacy'
const original = 'Original article remains intact.'
const interrupted = 'A committed observation without its receipt.'
const continued = 'A new observation saved after reconnecting.'
const flushed = 'A final observation saved after asking to stop.'
const caption = 'Interim words from the disconnected socket.'
const browser = await launch()
const output = (...details) => console.log(version, ...details)
const button = (page, name) => page.getByRole('button', { name, exact: true })

async function actor(username, width) {
	const context = await browser.newContext({
		serviceWorkers: 'block',
		locale: 'en',
		timezoneId: 'Asia/Shanghai',
		reducedMotion: 'reduce',
		viewport: { width, height: width < 600 ? 844 : 1000 },
		isMobile: width < 600,
		hasTouch: width < 600,
	})
	await context.route('**/*', (route) => {
		const url = new URL(route.request().url())
		return url.origin === base || ['data:', 'blob:'].includes(url.protocol) ? route.continue() : route.abort()
	})
	const login = await context.request.post(base + '/api/v2/login', { data: { username, password } })
	assert.equal(login.status(), 200, 'synthetic account authentication')
	const { token } = await login.json()
	assert.ok(token)
	if (legacy) {
		await context.addInitScript(
			({ origin, token }) => {
				localStorage.setItem('API_URL', origin)
				if (!sessionStorage.getItem('notebook-parity-started')) {
					localStorage.setItem('token', token)
					sessionStorage.setItem('notebook-parity-started', 'true')
				}
			},
			{ origin: base, token },
		)
	}
	const page = await context.newPage()
	const errors = []
	page.on('pageerror', (error) => errors.push(error.name))
	page.on('requestfailed', (request) => {
		if (request.failure()?.errorText.includes('ERR_NETWORK_CHANGED')) errors.push('ERR_NETWORK_CHANGED')
	})
	async function call(path, body, method = body === undefined ? 'GET' : 'POST', status = 200) {
		const response = await context.request.fetch(base + '/api/v2' + path, {
			method,
			data: body,
			headers: {
				Authorization: 'Bearer ' + token,
				...(method === 'PATCH' ? { 'Content-Type': 'application/merge-patch+json' } : {}),
			},
			maxRedirects: 0,
		})
		assert.ok(
			[status].flat().includes(response.status()),
			method + ' ' + path + ' returned ' + response.status(),
		)
		return response.ok() && response.status() !== 204 ? response.json() : undefined
	}
	await call(
		'/user/settings/general',
		{ language: 'en', frontend_settings: { live_notes_timezone: 'Asia/Shanghai' } },
		'PATCH',
		[200, 204, 304],
	)
	return { context, page, call, errors, width }
}

async function picture(page, name) {
	await page.evaluate(() => document.fonts.ready)
	assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), name)
	await page.screenshot({ path: join(folder, name + '.png'), animations: 'disabled' })
}

async function open(person, path) {
	const { page, width } = person
	await page.goto(base + path + (legacy ? '' : '?section=transcript'))
	if (legacy && width < 901) await page.getByRole('tab', { name: /^Raw transcript/ }).click()
}

function transcript(page, text) {
	return page.locator(legacy ? '.note-transcript__content p' : '[data-segment] p').filter({ hasText: text })
}

async function add(
	person,
	path,
	text,
	{ start = 0, end = 1500, recording, clock, offset, append = false } = {},
) {
	const payload = {
		client_id: randomUUID(),
		text,
		start_ms: start,
		end_ms: end,
		recording_id: recording,
		recording_started_at: clock,
		recording_offset_ms: offset,
		append_to_article: append,
		timezone: 'Asia/Shanghai',
	}
	const create = () => person.call(path + '/segments/import', payload, 'POST', 201)
	const receipt = await create()
	assert.equal((await create()).segment.id, receipt.segment.id, 'retry must retain one raw segment')
	return receipt
}

async function capture(person, path, noteId) {
	const { page, call } = person
	const catchup = suite === 'catchup'
	const flush = suite === 'capture-tail'
	let holdTail = false
	let staleTail
	let recoveryReads = 0
	let releaseTail
	const tailGate = new Promise((resolve) => (releaseTail = resolve))
	if (catchup) {
		await page.route('**/api/v2' + path + '/segments?*', async (route) => {
			if (!holdTail) return route.continue()
			recoveryReads++
			if (recoveryReads !== 1) return route.continue()
			const response = await route.fetch()
			assert.equal(response.status(), 200)
			staleTail = (await response.json()).total
			await tailGate
			await route.fulfill({ response })
		})
	}
	await page.addInitScript(() => {
		window.notebookTestTracks = []
		navigator.mediaDevices.getUserMedia = async () => {
			const context = new AudioContext()
			const oscillator = context.createOscillator()
			const volume = context.createGain()
			volume.gain.value = 0
			const output = context.createMediaStreamDestination()
			oscillator.connect(volume).connect(output)
			oscillator.start()
			for (const track of output.stream.getTracks()) {
				window.notebookTestTracks.push(track)
				const stop = track.stop.bind(track)
				track.stop = () => {
					stop()
					void context.close()
				}
			}
			return output.stream
		}
	})
	await page.route('**/api/v2/notes/live-connections', (route) => connections(route))
	const wires = []
	let uploads = 0
	const badSocket = []
	page.on('websocket', (wire) => {
		if (
			new URL(wire.url()).pathname === '/api/v2/notes/live' &&
			wire.url() !== base.replace('http:', 'ws:') + '/api/v2/notes/live'
		)
			badSocket.push('invalid URL')
	})
	page.on('request', (request) => {
		if (request.method() === 'POST' && /attachments|\/transcribe$/.test(new URL(request.url()).pathname))
			uploads++
	})
	await page.routeWebSocket('**/api/v2/notes/live', (peer) => {
		const wire = { peer, bytes: 0, nonzero: 0, stops: 0 }
		wires.push(wire)
		peer.onMessage((data) => {
			if (typeof data !== 'string') {
				if (data.byteLength < 1 || data.byteLength > 3200) badSocket.push('invalid PCM packet')
				wire.bytes += data.byteLength
				if (data.some((sample) => sample !== 0)) wire.nonzero++
				return
			}
			const message = JSON.parse(data)
			if (message.action === 'stop') {
				wire.stops++
				return
			}
			if (
				message.action !== 'start' ||
				message.note_id !== noteId ||
				message.connection_id !== 'speech-fixture' ||
				!message.token
			) {
				badSocket.push('invalid start command')
				return
			}
			wire.start = {
				id: message.recording_id,
				clock: message.recording_started_at,
				offset: message.recording_offset_ms,
				relative: message.offset_ms,
				append: message.append_to_article,
			}
			peer.send(
				JSON.stringify({
					type: 'ready',
					offset_ms: wire.start.relative,
					sample_rate: 16000,
					rotate_seconds: 30,
					model: 'Synthetic ASR',
					endpoint: 'wss://fixture.invalid/realtime',
					request_id: 'fixture',
				}),
			)
		})
	})
	await open(person, path)
	const recorder = page.locator(legacy ? '.live-voice' : '.recorder')
	const details = legacy ? recorder.locator('summary') : button(page, 'Recording settings and diagnostics')
	const pref = page.getByRole('checkbox', {
		name: legacy
			? 'Automatically append confirmed transcripts to the article'
			: 'Append new segments to the article',
		exact: true,
	})
	await details.click()
	await expect(pref).not.toBeChecked()
	await pref.check()
	await expect
		.poll(async () => (await call('/user')).settings.frontend_settings.live_notes_auto_append)
		.toBe(true)
	if (legacy) await details.click()
	else await page.getByRole('dialog').getByRole('button', { name: 'Done' }).click()
	await button(page, legacy ? 'Start recording' : 'Dictate').click()
	await expect
		.poll(() => wires[0]?.bytes ?? 0, { timeout: 15_000 })
		.toBeGreaterThanOrEqual(catchup ? 9600 : 272000)
	const first = wires[0]
	assert.equal(first.nonzero, 0)
	assert.equal(first.start.append, true)
	first.peer.send(JSON.stringify({ type: 'partial', id: 'old', text: caption }))
	await expect(recorder.getByText(caption)).toBeVisible()
	const commit = await add(person, path, interrupted, {
		recording: first.start.id,
		clock: first.start.clock,
		offset: first.start.offset,
		append: first.start.append,
	})
	assert.equal(commit.segment.article_appended, true)
	assert.equal(await transcript(page, interrupted).count(), 0)
	holdTail = true
	first.peer.close({ code: 1011, reason: 'simulated interruption' })
	await expect.poll(() => wires[1]?.bytes ?? 0).toBeGreaterThanOrEqual(3200)
	const next = wires[1]
	assert.equal(next.start.id, first.start.id)
	assert.equal(next.start.clock, first.start.clock)
	assert.equal(next.start.relative, Math.round(first.bytes / 32))
	assert.equal(next.start.offset, next.start.relative)
	assert.equal(next.start.append, true)
	if (catchup) {
		await expect.poll(() => staleTail).toBe(1)
	} else if (!legacy) {
		await expect(transcript(page, interrupted)).toBeVisible()
		await expect(recorder.getByText(caption)).toHaveCount(0)
	} else {
		output('retained interim after reconnect', await recorder.getByText(caption).isVisible())
		output('recovered committed segment before next receipt', await transcript(page, interrupted).isVisible())
	}
	if (!catchup) await picture(page, '01-connected-after-silence')
	const final = await add(person, path, continued, {
		recording: next.start.id,
		clock: next.start.clock,
		offset: next.start.offset,
		append: next.start.append,
		start: next.start.relative,
		end: next.start.relative + 2000,
	})
	next.peer.send(JSON.stringify({ type: 'segment', ...final }))
	if (catchup) {
		await expect(recorder.getByRole('status').filter({ hasText: '2 segments in note' })).toBeVisible()
	}
	releaseTail()
	if (legacy) {
		const refresh = button(page, 'Refresh latest records')
		await expect(refresh).toBeVisible()
		assert.equal(await transcript(page, continued).count(), 0)
		await refresh.click()
	}
	await expect(transcript(page, continued)).toBeVisible()
	if (catchup) {
		await expect(transcript(page, interrupted)).toBeVisible()
		assert.ok(recoveryReads <= 2)
		output('PASS held one-segment recovery response cannot hide a new socket receipt')
		await picture(page, '06-both-receipts-after-stale-read')
	}
	await button(page, legacy ? 'Stop and save' : 'Stop').click()
	await expect.poll(() => next.stops).toBe(1)
	if (flush) {
		const receipt = await add(person, path, flushed, {
			recording: next.start.id,
			clock: next.start.clock,
			offset: next.start.offset,
			append: next.start.append,
			start: next.start.relative + 2000,
			end: next.start.relative + 2500,
		})
		assert.equal(receipt.segment.article_appended, true)
		next.peer.send(JSON.stringify({ type: 'segment', ...receipt }))
		await expect(transcript(page, flushed)).toHaveCount(1)
		await picture(page, '02-tail-after-stop-before-done')
	}
	next.peer.send(JSON.stringify({ type: 'done' }))
	await expect
		.poll(() =>
			page.evaluate(
				() => window.notebookTestTracks.length === 1 && window.notebookTestTracks[0].readyState === 'ended',
			),
		)
		.toBe(true)
	await page.reload()
	if (legacy && person.width < 901) await page.getByRole('tab', { name: /^Raw transcript/ }).click()
	await expect(transcript(page, continued)).toHaveCount(1)
	await expect(transcript(page, interrupted)).toHaveCount(1)
	const note = await call(path)
	assert.equal(note.segment_count, flush ? 3 : 2)
	if (flush) {
		await expect(transcript(page, flushed)).toHaveCount(1)
		assert.equal(note.content.split(flushed).length, 2)
	}
	assert.equal(note.content.split(interrupted).length, 2)
	assert.equal(note.content.split(continued).length, 2)
	assert.ok(note.content.startsWith(original))
	assert.equal(final.segment.recording_offset_ms, next.start.offset)
	assert.equal(Date.parse(final.segment.captured_at) - Date.parse(next.start.clock), next.start.offset)
	assert.equal(uploads, 0)
	assert.deepEqual(badSocket, [])
	output('PASS silent PCM, one stable recording and rebase, timestamped raw/article rows, no uploads', {
		segments: note.segment_count,
		finalAfterStop: flush,
	})
}

async function append(person, path) {
	const { page, call, width } = person
	const copy = 'Manually selected transcript remains recoverable.'
	const raw = await add(person, path, copy)
	assert.equal(raw.segment.article_appended, false)
	assert.equal((await call(path)).content, original)
	await open(person, path)
	await expect(transcript(page, copy)).toBeVisible()
	const row = transcript(page, copy).locator('xpath=../..')
	await row.getByRole('checkbox').check()
	await button(page, legacy ? 'Add to article' : 'Append').click()
	if (legacy && width < 901) await page.getByRole('tab', { name: 'Article', exact: true }).click()
	const editor = page.getByRole('textbox', { name: legacy ? 'Article in Markdown' : 'Article', exact: true })
	await expect(editor).toHaveValue(new RegExp(copy))
	assert.ok((await editor.inputValue()).startsWith(original))
	if (legacy) await button(page, 'Save').click()
	await expect.poll(async () => (await call(path)).content).toContain(copy)
	const note = await call(path)
	assert.equal(note.segment_count, 1)
	assert.equal(note.content.split(copy).length, 2)
	await picture(page, '02-manual-selection-in-article')
	output('PASS explicit raw selection and timestamped article copy are stored exactly once')
	const concurrent = 'A saved edit from another tab.'
	const draft = 'A different draft typed in this tab.'
	await call(path, { title: note.title, content: concurrent, expected_revision: note.revision }, 'PUT')
	await editor.fill(draft)
	if (legacy) await button(page, 'Save').click()
	await expect(button(page, legacy ? 'Review server version' : 'Compare')).toBeVisible()
	await expect(editor).toHaveValue(draft)
	assert.equal((await call(path)).content, concurrent)
	await button(page, legacy ? 'Review server version' : 'Compare').click()
	const comparison = page.getByRole('dialog')
	if (legacy) {
		await expect(comparison.locator('pre').filter({ hasText: concurrent })).toBeVisible()
		await expect(comparison.locator('pre').filter({ hasText: draft })).toBeVisible()
	} else {
		await expect(comparison.getByRole('textbox', { name: 'Server article' })).toHaveValue(concurrent)
		await expect(comparison.getByRole('textbox', { name: 'Draft article' })).toHaveValue(draft)
	}
	await picture(page, '07-compare-before-replacing-draft')
	await button(comparison, 'Use server version').click()
	await expect(editor).toHaveValue(concurrent)
	assert.equal((await call(path)).segment_count, 1)
	output(
		'PASS stale article edit preserves the draft and latest content, explicit choice restores current article',
	)
	if (!legacy) await manualImport(person, path, concurrent)
}

async function manualImport(person, path, existing) {
	const { page, call } = person
	const text = 'Transcript imported by hand after reconnecting.'
	await call(
		'/user/settings/general',
		{ frontend_settings: { live_notes_auto_append: true } },
		'PATCH',
		[200, 204],
	)
	const receipts = []
	await page.route('**/api/v2' + path + '/segments', async (route) => {
		if (route.request().method() !== 'POST') return route.continue()
		const payload = route.request().postDataJSON()
		receipts.push(payload.client_id)
		const response = await route.fetch()
		assert.equal(response.status(), 201)
		if (receipts.length === 1) return route.abort('failed')
		await route.fulfill({ response })
	})
	await open(person, path)
	await button(page, 'Add segment manually').click()
	const editor = page.getByRole('dialog')
	await expect(editor.getByRole('checkbox', { name: 'Also append to the article' })).toBeChecked()
	await editor.getByRole('textbox', { name: 'Segment text' }).fill(text)
	await editor.getByLabel('End (ms)', { exact: true }).fill('9000')
	await editor.getByLabel('Capture date and time (optional)').fill('2026-11-09T15:08:10')
	await button(editor, 'Save segment').click()
	await expect(editor.getByRole('alert')).toContainText('Save unconfirmed.')
	await expect(editor.getByRole('textbox', { name: 'Segment text' })).toHaveValue(text)
	await button(editor, 'Retry').click()
	await expect(editor).toHaveCount(0)
	await expect(transcript(page, text)).toHaveCount(1)
	assert.equal(receipts.length, 2)
	assert.equal(receipts[0], receipts[1])
	const note = await call(path)
	assert.ok(note.content.startsWith(existing))
	assert.equal(note.content.split(text).length, 2)
	assert.equal(note.segment_count, 2)
	await picture(page, '08-manual-segment-after-lost-response')
	output('PASS a lost import response reuses the same segment ID and leaves one timestamped article copy')
}

async function configureJobModel(call) {
	await call('/ai/settings', {
		connections: [
			{
				id: peer.connection,
				name: 'Isolated organization model',
				model: 'notebook-organizer',
				kind: 'chat',
				protocol: 'openai-chat',
				api_key: peer.key,
				base_url: peer.base,
				context_window: 12000,
				max_output_tokens: 2048,
				input_types: ['text'],
			},
		],
		assistant: peer.connection,
		cleanup: peer.connection,
		transcription: '',
		persona: 'none',
	})
}

async function setupJob(person, marker) {
	const { page, call } = person
	const phrase = 'Review the ' + marker + ' observations before deciding.'
	const content =
		`Record sample readings for fixture-${marker}. Keep the original account of the conditions.\n\n`.repeat(
			250,
		)
	await configureJobModel(call)
	const note = await call('/notes', { title: 'Notebook ' + marker, content }, 'POST', 201)
	const path = '/notes/' + note.id
	const raw = 'Unchanged raw source for ' + marker
	await add(person, path, raw)
	const activity = () => call(path + '/organization').then(({ job }) => job)
	assert.equal(Boolean(await activity()), false)
	const reopen = async () => {
		await visit(person, path, output)
		const open = legacy ? page.locator('.note-organization__toggle') : button(page, 'Organize')
		try {
			await expect(open).toBeVisible()
		} catch (error) {
			output('organization entry at', new URL(page.url()).pathname, 'browser errors', person.errors)
			await picture(page, 'organization-entry-failure-' + marker).catch(() => {})
			throw error
		}
		await open.click()
		const panel = page.locator(legacy ? '.note-organization' : '.organize')
		await expect(panel).toBeVisible()
		return panel
	}
	const panel = await reopen()
	const source = panel.locator('select').filter({ has: page.locator('option[value=article]') })
	await expect(source).toBeEnabled()
	await source.selectOption('article')
	const model = panel
		.locator('select')
		.filter({ has: page.locator('option[value="' + peer.connection + '"]') })
	await expect(model).toBeEnabled()
	await model.selectOption(peer.connection)
	await button(panel, legacy ? 'Organize into an article' : 'Start job').click()
	await expect.poll(async () => (await activity())?.status).toBe('running')
	await expect(panel).toContainText(legacy ? 'You can leave this page.' : 'The job continues when you leave.')
	await picture(page, '03-running-' + marker)
	return { person, note, path, activity, reopen, content, phrase, raw }
}

async function switchWhileOrganizing(first, second) {
	const switching = await actor('mapper', 390)
	const { page } = switching
	try {
		await page.goto(base + first.path)
		await button(page, 'Organize').click()
		await expect(page.getByRole('progressbar', { name: 'Organization progress' })).toBeVisible()
		await page.getByRole('dialog').getByRole('button', { name: 'Close', exact: true }).click()
		await page.locator('.identity').click()
		await button(page, 'Remember and switch').click()
		await page.locator('input[autocomplete=username]').fill('reader')
		await page
			.locator('#password')
			.fill(password)
			.catch(() => {
				throw new Error('Could not enter the synthetic account password')
			})
		await button(page, 'Sign in').click()
		await expect(page.locator('.identity')).toBeVisible()
		await page.goto(base + first.path)
		await expect(page.getByText('This note does not exist or is unavailable.', { exact: true })).toBeVisible()
		await expect(page.getByText(first.note.title, { exact: true })).toHaveCount(0)
		await expect(page.getByRole('progressbar')).toHaveCount(0)
		await picture(page, '09-private-job-after-account-switch')
		await page.goto(base + second.path)
		await button(page, 'Organize').click()
		await expect(page.getByRole('progressbar', { name: 'Organization progress' })).toBeVisible()
		assert.deepEqual(switching.errors, [])
		output('PASS interactive account switch keeps its current job and hides the previous account')
	} finally {
		await switching.context.close()
	}
}

async function checkpoint(person) {
	const { page, context, call, errors } = person
	writeFileSync(peer.mode, 'checkpoint')
	try {
		const { note, path, activity, reopen, content, phrase, raw } = await setupJob(person, 'tide')
		await expect.poll(async () => (await activity())?.completed_steps).toBe(1)
		const start = await activity()
		assert.ok(start.processed_bytes > 0)
		const controls = []
		const endpoint = '/api/v2' + path + '/organization/' + start.id + '/control'
		page.on('request', (req) => {
			if (req.method() === 'POST' && new URL(req.url()).pathname === endpoint) {
				controls.push(req.postDataJSON().action)
			}
		})
		await button(page, legacy ? 'Stop organization' : 'Stop job').click()
		await expect.poll(async () => (await activity())?.status).toBe('cancelled')
		const cancelled = await activity()
		assert.equal(cancelled.id, start.id)
		assert.equal(cancelled.attempt, start.attempt)
		assert.equal(cancelled.processed_bytes, start.processed_bytes)
		assert.equal(cancelled.completed_steps, start.completed_steps)
		assert.ok(!cancelled.result)
		assert.deepEqual(controls, ['cancel'])
		let panel
		if (legacy) {
			await visit(person, '/notes', output)
			panel = await reopen()
		} else {
			await button(page.getByRole('dialog'), 'Close').click()
			await button(page, 'Back to notes').click()
			await page.locator(`a[data-note="${note.id}"]`).click()
			await button(page, 'Organize').click()
			panel = page.getByRole('dialog', { name: 'Organize with Arona' })
		}
		await expect(panel.getByText(/Saved fragments are retained/)).toBeVisible()
		if (!legacy) await expect(panel.getByText(/^1\s+step\s+·\s+/)).toBeVisible()
		await expect(panel.getByText(phrase, { exact: true })).toHaveCount(0)
		assert.equal((await activity()).status, 'cancelled')
		const unchanged = await call(path)
		assert.equal(unchanged.content, content)
		assert.equal(unchanged.revision, note.revision)
		await picture(page, '04-cancelled-checkpoint')

		await button(panel, 'Resume from checkpoint').click()
		await expect.poll(async () => (await activity())?.status).toBe('running')
		const resumed = await activity()
		assert.equal(resumed.id, start.id)
		assert.equal(resumed.attempt, start.attempt + 1)
		assert.equal(resumed.completed_steps, start.completed_steps)
		assert.equal(resumed.processed_bytes, start.processed_bytes)
		await picture(page, '05-resumed-checkpoint')
		writeFileSync(peer.mode, 'release')
		await expect.poll(async () => (await activity())?.status, { timeout: 35000 }).toBe('completed')
		await expect(panel.getByText(phrase, { exact: true })).toBeVisible()
		assert.deepEqual(controls, ['cancel', 'retry'])
		const finished = await activity()
		assert.equal(finished.id, start.id)
		assert.equal(finished.attempt, resumed.attempt)
		assert.ok(finished.completed_steps > start.completed_steps)
		assert.equal((await call(path)).content, content)
		assert.equal((await call(path)).revision, note.revision)
		const segments = await call(path + '/segments')
		assert.equal(segments.items.length, 1)
		assert.equal(segments.items[0].text, raw)
		await picture(page, '06-resumed-preview')
		writeFileSync(
			join(folder, 'checkpoint.json'),
			JSON.stringify({ completedSteps: finished.completed_steps }),
		)
		assert.deepEqual(errors, [])
		output(
			'PASS one cancellation, persisted checkpoint, one explicit retry, unchanged source and unapplied preview',
		)
	} finally {
		writeFileSync(peer.mode, 'release')
		await context.close()
	}
}

async function jobs(owner, other) {
	const usage = async () => (await other.call('/user/storage')).note_organization_bytes
	const originalUsage = await usage()
	const first = await setupJob(owner, 'tide')
	const second = await setupJob(other, 'ridge')
	for (const [their, your] of [
		[first, second],
		[second, first],
	]) {
		const { call, page } = your.person
		const id = (await their.activity()).id
		await call(their.path + '/organization', undefined, 'GET', [403, 404])
		await call(
			their.path + '/organization',
			{ connection_id: peer.connection, source: 'article' },
			'POST',
			[403, 404],
		)
		await call(their.path + '/organization/' + id + '/control', { action: 'cancel' }, 'POST', [403, 404])
		await call(
			their.path + '/organization/' + id + '/apply',
			{
				mode: 'append',
				expected_revision: their.note.revision,
			},
			'POST',
			[403, 404],
		)
		await page.goto(base + '/notes')
		assert.ok((await their.activity()).status === 'running')
	}
	if (!legacy) await switchWhileOrganizing(first, second)
	writeFileSync(peer.mode, 'release')
	for (const job of [first, second]) {
		await expect.poll(async () => (await job.activity())?.status, { timeout: 35_000 }).toBe('completed')
		assert.ok((await job.activity()).completed_steps > 2)
		assert.equal((await job.person.call(job.path)).content, job.content)
	}
	const { page, call } = owner
	const panel = await first.reopen()
	await expect(panel.getByText(first.phrase, { exact: true })).toBeVisible()
	await expect(panel.getByText(second.phrase, { exact: true })).toHaveCount(0)
	await picture(page, '04-unapplied-preview')
	const ask = () => button(panel, legacy ? 'Append to article' : 'Append').click()
	const apply = () => button(page.getByRole('dialog'), legacy ? 'Apply this preview' : 'Confirm').click()
	await ask()
	const current = await call(first.path)
	const revision = await call(
		first.path,
		{
			title: current.title,
			content: first.content + '\n\nUpdate made while the preview was open.',
			expected_revision: current.revision,
		},
		'PUT',
	)
	await apply()
	await expect(
		page
			.getByRole('alert')
			.filter({ hasText: legacy ? 'The article or job changed.' : 'Article or job changed.' }),
	).toBeVisible()
	assert.equal((await call(first.path)).content, revision.content)
	assert.equal((await first.activity()).status, 'completed')
	await picture(page, '05-concurrent-edit-preserves-preview')
	await first.reopen()
	await ask()
	await apply()
	await expect.poll(async () => (await call(first.path)).content).toContain(first.phrase)
	const stored = await call(first.path)
	assert.ok(stored.content.startsWith(revision.content))
	assert.equal(stored.content.split(first.phrase).length, 2)
	assert.equal(stored.segment_count, 1)
	assert.equal((await other.call(second.path)).content, second.content)
	await open(owner, first.path)
	await expect(transcript(page, first.raw)).toHaveCount(1)
	output(
		'PASS two real multi-step jobs continue in the background, ownership denies reads and writes, stale preview rejects then appends exactly once',
	)

	const mobile = other.page
	const mobilePanel = await second.reopen()
	const secondJob = await second.activity()
	const mobileDialog = mobile.getByRole('dialog')
	const applyPath = '/api/v2' + second.path + '/organization/' + secondJob.id + '/apply'
	const applyRequests = []
	mobile.on('request', (request) => {
		if (request.method() === 'POST' && new URL(request.url()).pathname === applyPath)
			applyRequests.push(request.postDataJSON())
	})
	await expect(mobilePanel.getByText(second.phrase, { exact: true })).toBeVisible()
	assert.ok((await usage()) > originalUsage)
	await button(mobilePanel, legacy ? 'Append to article' : 'Append').tap()
	await expect(mobileDialog).toContainText(
		legacy
			? 'Existing article text and original transcripts will be retained.'
			: 'Existing article text and original segments will be retained.',
	)
	assert.deepEqual(applyRequests, [])
	assert.equal((await other.call(second.path)).revision, second.note.revision)
	await picture(mobile, '390-private-apply-confirmation')
	await button(mobileDialog, legacy ? 'Apply this preview' : 'Confirm').tap()
	const expectedContent = `${second.content}\n\n${secondJob.result}`
	await expect.poll(async () => (await other.call(second.path)).content).toBe(expectedContent)
	assert.deepEqual(applyRequests, [{ mode: 'append', expected_revision: second.note.revision }])
	assert.equal((await other.call(second.path)).revision, second.note.revision + 1)
	await second.reopen()
	await button(mobilePanel, legacy ? 'Discard preview and checkpoints' : 'Discard job').tap()
	await button(mobileDialog, legacy ? 'Discard preview and checkpoints' : 'Confirm').tap()
	await expect.poll(async () => Boolean(await second.activity())).toBe(false)
	await expect(mobilePanel.getByText(second.phrase, { exact: true })).toHaveCount(0)
	assert.equal(await usage(), originalUsage)
	const retained = await other.call(second.path)
	assert.equal(retained.content, expectedContent)
	assert.equal(retained.revision, second.note.revision + 1)
	assert.deepEqual(
		(await other.call(second.path + '/segments')).items.map((row) => row.text),
		[second.raw],
	)
	await picture(mobile, '390-private-preview-discarded')
	output(
		'PASS 390 private result requires confirmation, appends one revision, and discard clears only job usage',
	)
}

async function applyReceipt(owner, gatewayTimeout = false) {
	const { page, call, errors } = owner
	const { note, path, activity, reopen, content, phrase, raw } = await setupJob(owner, 'tide')
	writeFileSync(peer.mode, 'release')
	await expect.poll(async () => (await activity())?.status, { timeout: 35000 }).toBe('completed')
	const completed = await activity()
	let panel = await reopen()
	await expect(panel.getByText(phrase, { exact: true })).toBeVisible()
	const endpoint = '/api/v2' + path + '/organization/' + completed.id + '/apply'
	const confirmation = page.getByRole('dialog')
	const writes = []
	let articleReads = 0
	let intercept = 'lose-receipt'
	let serviceStatus = 0
	page.on('request', (request) => {
		const url = new URL(request.url())
		if (url.pathname === endpoint && request.method() === 'POST') writes.push(request.postDataJSON())
		if (url.pathname === '/api/v2' + path && request.method() === 'GET') articleReads++
	})
	await page.route(
		(url) => url.pathname === endpoint,
		async (route) => {
			if (intercept === 'unavailable') return route.fulfill({ status: 503 })
			if (intercept !== 'lose-receipt') return route.continue()
			const response = await route.fetch({ maxRetries: 0 })
			serviceStatus = response.status()
			if (gatewayTimeout)
				return route.fulfill({ status: 408, contentType: 'text/html', body: 'Synthetic gateway timeout' })
			await route.abort('failed')
		},
	)
	await button(panel, legacy ? 'Append to article' : 'Append').tap()
	const readsBefore = articleReads
	await button(confirmation, legacy ? 'Apply this preview' : 'Confirm').tap()
	const appliedContent = `${content}\n\n${completed.result}`
	await expect.poll(async () => (await call(path)).content).toBe(appliedContent)
	assert.equal(serviceStatus, 201)
	if (legacy) {
		await expect(page.getByRole('alert')).toBeVisible()
		await picture(page, '390-legacy-apply-waits-for-review-after-lost-response')
		await visit(owner, path, output)
	} else {
		try {
			await expect(confirmation).toHaveCount(0)
		} catch (error) {
			await picture(page, '390-committed-apply-awaits-recovery')
			output(
				'committed apply',
				serviceStatus,
				'article reads',
				articleReads - readsBefore,
				'writes',
				writes.length,
			)
			throw error
		}
		assert.equal(articleReads - readsBefore, 1)
	}
	const editor = page.getByRole('textbox', { name: legacy ? 'Article in Markdown' : 'Article', exact: true })
	await expect(editor).toHaveValue(appliedContent)
	assert.deepEqual(writes, [{ expected_revision: note.revision, mode: 'append' }])
	assert.equal((await call(path)).revision, note.revision + 1)
	await picture(page, '390-article-verified-after-lost-apply-response')
	if (!legacy && !gatewayTimeout) {
		await button(page, 'Organize').tap()
		panel = confirmation
		intercept = 'unavailable'
		await button(panel, 'Replace').tap()
		await button(confirmation, 'Confirm').tap()
		await expect(panel.getByRole('alert')).toContainText('Could not confirm')
		await expect(button(panel, 'Confirm')).toHaveCount(0)
		await expect(button(panel, 'Replace')).toBeDisabled()
		await expect(button(panel, 'Append')).toBeDisabled()
		assert.equal(writes.length, 2)
		assert.equal((await call(path)).content, appliedContent)
		await picture(page, '390-unknown-apply-review-required')
		await button(panel, 'Review article').tap()
		await expect(editor).toHaveValue(appliedContent)
		await button(page, 'Organize').tap()
		intercept = 'allow'
		await button(confirmation, 'Replace').tap()
		await button(confirmation, 'Confirm').tap()
		await expect(editor).toHaveValue(completed.result)
		assert.deepEqual(writes.at(-1), { expected_revision: note.revision + 1, mode: 'replace' })
		assert.equal(writes.length, 3)
		assert.equal((await call(path)).revision, note.revision + 2)
	}
	assert.equal((await activity()).status, 'completed')
	const transcript = await call(path + '/segments')
	assert.deepEqual(
		transcript.items.map((row) => row.text),
		[raw],
	)
	assert.deepEqual(errors, [])
	output(
		'PASS real apply with a disrupted response, verified saved article, and original segments retained',
		gatewayTimeout ? 'HTTP 408 after origin 201' : 'response dropped after origin 201',
	)
}

async function privateLink(owner, stranger) {
	const title = 'Private station observations'
	const content = 'Private note report about the northern relay.'
	const raw = 'Unrelated users cannot find this transcription.'
	const note = await owner.call('/notes', { title, content }, 'POST', 201)
	const path = '/notes/' + note.id
	await add(owner, path, raw)
	await visit(owner, path, output)
	await expect(owner.page.getByRole('textbox', { name: 'Note title', exact: true })).toHaveValue(title)
	await expect(
		owner.page.getByRole('textbox', { name: legacy ? 'Article in Markdown' : 'Article', exact: true }),
	).toHaveValue(content)
	await stranger.call(path, undefined, 'GET', 404)
	await stranger.call(path + '/segments', undefined, 'GET', 404)
	const attempts = []
	stranger.page.on('request', (request) => {
		const url = new URL(request.url())
		if (url.pathname === '/api/v2' + path || url.pathname.startsWith('/api/v2' + path + '/'))
			attempts.push([request.method(), url.pathname])
	})
	await visit(stranger, path + '?section=transcript', output)
	await expect(
		stranger.page.getByText(
			legacy
				? 'This note was deleted or is no longer accessible.'
				: 'This note does not exist or is unavailable.',
			{ exact: true },
		),
	).toBeVisible()
	await expect(stranger.page.getByRole('textbox', { name: 'Note title', exact: true })).toHaveCount(0)
	await expect(
		stranger.page.getByRole('textbox', { name: legacy ? 'Article in Markdown' : 'Article', exact: true }),
	).toHaveCount(0)
	for (const privateText of [title, content, raw])
		await expect(stranger.page.getByText(privateText, { exact: true })).toHaveCount(0)
	assert.deepEqual(attempts, [['GET', '/api/v2' + path]])
	await picture(stranger.page, '390-private-note-deep-link-denied')
	assert.deepEqual([...owner.errors, ...stranger.errors], [])
	output(
		'PASS private deep link denies note and transcript, without exposing title, article, original text or requesting segments',
	)
}

try {
	if (suite === 'diagnostics') {
		await diagnosticsJourney({ actor, legacy, picture, output })
	} else if (suite === 'handoff' || suite === 'handoff-390') {
		await handoffJourney({ actor, legacy, picture, output, add }, suite === 'handoff-390' ? [390] : undefined)
	} else if (suite === 'editing') {
		await editingJourney({ actor, legacy, picture, output })
	} else if (suite === 'pages') {
		await transcriptPages({ actor, legacy, open, picture, transcript, output })
	} else if (suite === 'clock-zones') {
		await transcriptClock({ actor, legacy, picture, output })
	} else if (suite === 'transcript-job') {
		await transcriptJob({ actor, configureJobModel, legacy, open, output, peer, picture, transcript })
	} else if (suite === 'article-receipt') {
		await articleReceipt({ actor, legacy, picture, output })
	} else if (suite === 'create-receipt') {
		await createReceipt({ actor, legacy, picture, output })
	} else if (suite === 'recording-prefs') {
		await recordingPreferences({ actor, add, legacy, picture, transcript, output })
	} else if (suite === 'article-viewport') {
		await articleViewport({ actor, legacy, picture, output })
	} else if (suite === 'checkpoint') {
		await checkpoint(await actor('mapper', 390))
	} else if (suite === 'apply-receipt' || suite === 'apply-408') {
		await applyReceipt(await actor('mapper', 390), suite === 'apply-408')
	} else if (suite === 'private-link') {
		await privateLink(await actor('mapper', 1440), await actor('reader', 390))
	} else if (suite === 'shared-job') {
		await sharedJobJourney(await actor('mapper', 1440), await actor('reader', 390), {
			legacy,
			picture,
			output,
			add,
			peer,
		})
	} else {
		const isCapture = ['capture', 'capture-tail', 'catchup'].includes(suite)
		const owner = await actor('mapper', isCapture ? 390 : 1440)
		const other = await actor('reader', 390)
		if (suite === 'jobs') {
			await jobs(owner, other)
		} else {
			const note = await owner.call(
				'/notes',
				{ title: 'Notebook parity observations', content: original },
				'POST',
				201,
			)
			const path = '/notes/' + note.id
			if (isCapture) await capture(owner, path, note.id)
			else await append(owner, path)
			await other.call(path, undefined, 'GET', 404)
			await other.call(path + '/segments', undefined, 'GET', 404)
			const settings = await other.call('/user')
			assert.equal(settings.settings.frontend_settings.live_notes_auto_append === true, false)
			await other.page.goto(base + path)
			await expect(
				other.page.getByText(
					legacy
						? 'This note was deleted or is no longer accessible.'
						: 'This note does not exist or is unavailable.',
					{ exact: true },
				),
			).toBeVisible()
			await expect(other.page.getByText(original, { exact: true })).toHaveCount(0)
			output('PASS note, transcript and auto-append preference remain account-private')
		}
		assert.deepEqual([...owner.errors, ...other.errors], [])
	}
} finally {
	await browser.close()
}
