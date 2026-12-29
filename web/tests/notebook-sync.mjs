import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { account, base, connections, expect, launch, session, shot, visit } from './notebook-fixture.mjs'

const before = process.env.NOTEBOOK_SYNC_BASELINE === '1'
const browser = await launch()
const desktop = { width: 1440, height: 900, reduced: true }
const phone = { width: 390, height: 820, reduced: true }
const button = (parent, name) => parent.getByRole('button', { name, exact: true })
const directory = (page, label) => page.locator('.directory [data-note]').filter({ hasText: label })
const paths = (page) => {
	const requests = []
	page.on('request', (request) => {
		const url = new URL(request.url())
		if (url.pathname === '/api/v2/notes' || url.pathname.startsWith('/api/v2/notes/'))
			requests.push([request.method(), url.pathname])
	})
	return requests
}
const write = (page, method, path) =>
	page.waitForResponse(
		(r) => r.request().method() === method && new URL(r.url()).pathname === '/api/v2' + path,
	)
const event = (page, event) => page.evaluate((name) => window.dispatchEvent(new Event(name)), event)
const initial = (page) => expect(page.getByText('Create your first note.', { exact: true })).toBeVisible()
async function create(page, title) {
	await button(page.locator('.library header'), 'New note').click()
	const modal = page.getByRole('dialog', { name: 'New note' })
	await modal.getByRole('textbox', { name: 'Title' }).fill(title)
	const response = page.waitForResponse((reply) => {
		const path = new URL(reply.url()).pathname
		return (
			reply.request().method() === 'POST' &&
			(path === '/api/v2/notes' || path === '/api/v2/notes/with-receipt')
		)
	})
	await button(modal, 'Create').click()
	const result = await response
	assert.equal(result.status(), 201)
	return result.json()
}

async function returnToLibrary(page, call) {
	await page.getByRole('link', { name: 'Astering', exact: true }).click()
	await expect(page).toHaveURL(base + '/')
	const title = 'Created while the notebook was closed'
	await call('/notes', { title, content: '' }, { status: 201 })
	await button(page, 'Open navigation').tap()
	await page.getByRole('link', { name: 'Notes', exact: true }).tap()
	await expect(directory(page, title)).toBeVisible()
	assert.equal(await page.evaluate(() => window.noteSyncDocument), true)
	await shot(page, '390-return-to-library-revalidates')
	console.log('PASS return from another app view refreshes the library without a new document')
}

async function reconnectLibrary(page, call, requests) {
	const context = page.context()
	const title = 'Created while the notebook was offline'
	const starting = requests.length
	await context.setOffline(true)
	try {
		await expect.poll(() => page.evaluate(() => navigator.onLine)).toBe(false)
		await call('/notes', { title, content: '' }, { status: 201 })
		await event(page, 'focus')
		await page.waitForTimeout(140)
		assert.equal(requests.length, starting, 'offline focus does not start a doomed directory read')
	} finally {
		await context.setOffline(false)
	}
	await expect(directory(page, title)).toBeVisible()
	assert.deepEqual(requests.slice(starting), [['GET', '/api/v2/notes']])
	await shot(page, '390-network-recovered-directory')
	console.log('PASS browser offline to online performs a single read and recovers an independent write')
}

async function onePendingRead(context, writer) {
	const observer = await context.newPage()
	const title = 'Created while the initial library read was in flight'
	let reads = 0
	let finish
	const held = new Promise((resolve) => (finish = resolve))
	let snapshot
	try {
		await observer.addInitScript(() => {
			const Port = window.BroadcastChannel
			window.notesProbeCount = 0
			window.BroadcastChannel = class extends Port {
				constructor(name) {
					super(name)
					this.addEventListener('message', (message) => {
						if (message.data === 1) window.notesProbeCount++
					})
				}
			}
		})
		await observer.route(
			(url) => url.pathname === '/api/v2/notes',
			async (route) => {
				if (++reads !== 1) return route.continue()
				const response = await route.fetch({ maxRedirects: 0 })
				snapshot = (await response.json()).items.map((item) => item.title)
				await held
				return route.fulfill({ response })
			},
		)
		await observer.goto(base + '/notes')
		await expect.poll(() => Array.isArray(snapshot)).toBe(true)
		assert.ok(!snapshot.includes(title))
		await writer.goto(base + '/notes')
		await create(writer, title)
		await expect.poll(() => observer.evaluate(() => window.notesProbeCount)).toBe(1)
		await observer.waitForTimeout(140)
		assert.equal(reads, 1, 'the pending initial GET is not replaced')
		const delivered = write(observer, 'GET', '/notes')
		finish()
		assert.equal((await delivered).status(), 200)
		await expect(directory(observer, title)).toBeVisible()
		assert.equal(reads, 2, 'one recheck brings in the newer server snapshot')
		await shot(observer, '390-notification-during-initial-read')
		console.log('PASS delayed initial GET completed and only one follow-up GET was issued after a real write')
	} finally {
		finish()
		await observer.close()
	}
}

async function twoDrafts(page, sibling, note, requests, call) {
	const path = `/notes/${note.id}`
	await page.goto(base + path)
	await sibling.goto(base + path)
	const body = (tab) => tab.getByRole('textbox', { name: 'Article', exact: true })
	await expect(body(page)).toHaveValue(note.content)
	await expect(body(sibling)).toHaveValue(note.content)
	await page.bringToFront()
	const time = new Date()
	await page.clock.install({ time })
	await page.clock.pauseAt(new Date(time.getTime() + 200))
	const starting = requests.length
	await body(page).fill('Unsaved words in the first tab.')
	await body(sibling).fill('Explicitly saved words from the second tab.')
	const otherReceipt = write(sibling, 'PUT', path)
	const refresh = write(page, 'GET', path)
	await button(sibling.locator('.workspace'), 'Save').click()
	assert.equal((await otherReceipt).status(), 200)
	await page.clock.runFor(950)
	assert.equal((await refresh).status(), 200)
	await page.clock.runFor(140)
	await expect(page.getByText('The server has a new version. Autosave paused. Draft retained.')).toBeVisible()
	await expect(body(page)).toHaveValue('Unsaved words in the first tab.')
	assert.ok(requests.slice(starting).every(([method]) => method === 'GET'))
	await page.clock.resume()
	await button(page.locator('.workspace'), 'Compare').click()
	const compare = page.getByRole('dialog')
	await expect(compare.getByRole('textbox', { name: 'Server article' })).toHaveValue(
		'Explicitly saved words from the second tab.',
	)
	assert.equal((await call(path)).revision, note.revision + 1)
	await shot(page, '390-other-tab-saved-first-draft-retained')
	console.log(
		'PASS real same-note concurrent drafts, retained local input, no automatic PUT and explicit comparison',
	)
}

async function recordingWhileRechecking(device, note, call) {
	const { page } = device
	const path = `/notes/${note.id}`
	await page.addInitScript(() => {
		window.notebookSyncTracks = []
		navigator.mediaDevices.getUserMedia = async () => {
			const audio = new AudioContext()
			const oscillator = audio.createOscillator()
			const silent = audio.createGain()
			silent.gain.value = 0
			const output = audio.createMediaStreamDestination()
			oscillator.connect(silent).connect(output)
			oscillator.start()
			for (const track of output.stream.getAudioTracks()) {
				window.notebookSyncTracks.push(track)
				const stop = track.stop.bind(track)
				track.stop = () => {
					stop()
					void audio.close()
				}
			}
			return output.stream
		}
	})
	await page.route('**/api/v2/notes/live-connections', (route) => connections(route))
	const wires = []
	await page.routeWebSocket('**/api/v2/notes/live', (peer) => {
		const wire = { peer, bytes: 0, stops: 0 }
		wires.push(wire)
		peer.onMessage((data) => {
			if (typeof data !== 'string') {
				wire.bytes += data.byteLength
				return
			}
			const message = JSON.parse(data)
			if (message.action === 'stop') {
				wire.stops++
				return
			}
			assert.equal(message.action, 'start')
			assert.equal(message.note_id, note.id)
			wire.recording = message.recording_id
			wire.clock = message.recording_started_at
			peer.send(JSON.stringify({ type: 'ready', sample_rate: 16000, offset_ms: 0, rotate_seconds: 420 }))
		})
	})
	await visit(device, path + '?section=transcript', console.log)
	await button(page.locator('.recorder'), 'Dictate').click()
	await expect.poll(() => wires[0]?.bytes ?? 0).toBeGreaterThan(3200)
	const wire = wires[0]
	const add = (text, timing = {}) =>
		call(
			path + '/segments/import',
			{ client_id: randomUUID(), text, start_ms: 0, end_ms: 1500, timezone: 'Asia/Shanghai', ...timing },
			{ status: 201 },
		)
	const segment = (text) => page.locator('[data-segment] p').filter({ hasText: text })
	const tracks = () => page.evaluate(() => window.notebookSyncTracks.map((track) => track.readyState))
	const other = 'A saved segment from another login.'
	await add(other)
	await expect(segment(other)).toHaveCount(0)
	await event(page, 'focus')
	await expect(segment(other)).toHaveCount(1)
	assert.deepEqual(await tracks(), ['live'])
	assert.equal(wires.length, 1)
	assert.equal(wire.stops, 0)
	const pcm = wire.bytes
	await expect.poll(() => wire.bytes).toBeGreaterThan(pcm)
	const retained = 'A second frame group from the continuing recording.'
	const receipt = await add(retained, { recording_id: wire.recording, recording_started_at: wire.clock })
	wire.peer.send(JSON.stringify({ type: 'segment', ...receipt }))
	await expect(segment(retained)).toHaveCount(1)
	await shot(page, '1440-recording-continues-during-resync')
	await button(page.locator('.recorder'), 'Stop').click()
	await expect.poll(() => wire.stops).toBe(1)
	wire.peer.send(JSON.stringify({ type: 'done' }))
	await expect.poll(tracks).toEqual(['ended'])
	const saved = await call(path)
	assert.equal(saved.segment_count, 2)
	assert.equal(saved.content, 'Explicitly saved words from the second tab.')
	console.log('PASS one active recording across the recheck; real local and remote segments saved once')
}

try {
	const person = await account()
	const local = await session(browser, phone, person.credentials)
	const device = await session(browser, desktop, person.credentials)
	const { page, context } = local
	const requests = paths(page)
	await visit(local, '/notes', console.log)
	await initial(page)
	await page.evaluate(() => (window.noteSyncDocument = true))
	const draftTitle = 'Independent device note'
	const note = await person.call(
		'/notes',
		{ title: draftTitle, content: 'First observation.' },
		{ status: 201 },
	)
	assert.equal((await person.call(`/notes/${note.id}`)).title, draftTitle)
	await expect(directory(page, draftTitle)).toHaveCount(0)
	await shot(page, '390-device-created-directory-before-focus')
	const atFocus = requests.length
	await event(page, 'focus')
	if (before) {
		await page.waitForTimeout(650)
		await initial(page)
		assert.equal(requests.length, atFocus, 'the current release keeps the fresh-cache empty result')
		await shot(page, '390-device-created-directory-still-empty')
		console.log('Reproduced real independent POST and empty open notebook after focus')
	} else {
		await expect(directory(page, draftTitle)).toBeVisible()
		assert.deepEqual(requests.slice(atFocus), [['GET', '/api/v2/notes']])
		await shot(page, '390-device-note-visible-after-focus')
	}
	const sibling = await context.newPage()
	await sibling.goto(base + '/notes')
	await expect(directory(sibling, draftTitle)).toBeVisible()
	await page.bringToFront()
	const second = 'Same login second tab'
	const beforeSibling = requests.length
	const written = await create(sibling, second)
	assert.equal((await person.call(`/notes/${written.id}`)).title, second)
	if (before) {
		await page.waitForTimeout(600)
		await expect(directory(page, second)).toHaveCount(0)
		await shot(page, '390-same-login-second-tab-not-visible')
		console.log('Reproduced a real form POST in the same login and an unchanged open library')
	} else {
		await expect(directory(page, second)).toBeVisible()
		assert.deepEqual(requests.slice(beforeSibling), [['GET', '/api/v2/notes']])
		await shot(page, '390-same-login-second-tab-visible')
	}
	assert.equal(await page.evaluate(() => window.noteSyncDocument), true)
	if (!before) {
		await returnToLibrary(page, person.call)
		await reconnectLibrary(page, person.call, requests)
		await onePendingRead(context, sibling)
		await twoDrafts(page, sibling, note, requests, person.call)
		await recordingWhileRechecking(device, note, person.call)
	}
	assert.deepEqual(local.errors, [])
	assert.deepEqual(device.errors, [])
	await sibling.close()
	await context.close()
	await device.context.close()
} finally {
	await browser.close()
}
