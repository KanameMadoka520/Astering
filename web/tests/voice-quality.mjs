import assert from 'node:assert/strict'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { chromium, request as apiRequest, expect as baseExpect } from '@playwright/test'

const config = JSON.parse(readFileSync(0, 'utf8'))
const { base, password, out, clips, mode } = config
assert.ok(mode === 'baseline' || mode === 'confirm')
const fixed = mode === 'confirm'
assert.match(base, /^https?:\/\/127\.0\.0\.1:\d+$/)
const origin = new URL(base)
const expect = baseExpect.configure({ timeout: 10000 })
const normalize = (text) => text.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '')
const browser = await chromium.launch({
	args: [
		'--autoplay-policy=no-user-gesture-required',
		'--use-fake-device-for-media-stream',
		'--use-fake-ui-for-media-stream',
		'--disable-extensions',
		'--renderer-process-limit=2',
	],
})

async function open() {
	const locale = 'zh-CN'
	const context = await browser.newContext({
		ignoreHTTPSErrors: origin.protocol === 'https:',
		serviceWorkers: 'block',
		locale,
		viewport: { width: 390, height: 800 },
		isMobile: true,
		hasTouch: true,
	})
	await context.route('**/*', (route) =>
		new URL(route.request().url()).origin === base ? route.continue() : route.abort(),
	)
	await context.routeWebSocket(
		(url) => url.host !== origin.host,
		(socket) => socket.close(),
	)
	const login = await context.request.post(base + '/api/v2/login', {
		data: { username: 'mapper', password },
	})
	assert.equal(login.status(), 200)
	const headers = { Authorization: 'Bearer ' + (await login.json()).token }
	const user = await context.request.get(base + '/api/v2/user', { headers })
	assert.equal(user.status(), 200)
	const account = await user.json()
	const savedLanguage = account.settings?.language
	const languageKey = 'astering.ui.person.' + account.id + '.lang.'
	const language = ['zh-CN', 'en'].includes(savedLanguage) ? savedLanguage : 'auto'
	await context.addInitScript(
		({ clips, storageKey, locale }) => {
			localStorage.setItem(storageKey, locale)
			const rig = {
				captures: [],
				sentPCM: 0,
				audio: null,
				play: async (index) => {
					const { audio, destination } = rig.captures.at(-1)
					const bytes = Uint8Array.from(atob(clips[index]), (char) => char.charCodeAt(0))
					const source = audio.createBufferSource()
					source.buffer = await audio.decodeAudioData(bytes.buffer)
					source.connect(destination)
					source.start()
				},
			}
			window.voiceRig = rig
			const send = WebSocket.prototype.send
			WebSocket.prototype.send = function (data) {
				if (new URL(this.url).pathname === '/api/v2/ai/speech/live' && data instanceof ArrayBuffer)
					rig.sentPCM += data.byteLength
				send.call(this, data)
			}
			navigator.mediaDevices.getUserMedia = async () => {
				const audio = (rig.audio ??= new AudioContext())
				await audio.resume()
				const destination = audio.createMediaStreamDestination()
				const capture = { audio, destination, track: destination.stream.getAudioTracks()[0] }
				rig.captures.push(capture)
				return destination.stream
			}
		},
		{ clips, storageKey: languageKey + language, locale },
	)
	const page = await context.newPage()
	const observedAccounts = []
	page.on('response', async (res) => {
		if (new URL(res.url()).pathname === '/api/v2/user' && res.status() === 200) {
			observedAccounts.push((await res.json().catch(() => ({}))).id)
		}
	})
	page.setDefaultTimeout(10000)
	const sockets = []
	const requests = []
	const errors = []
	page.on('pageerror', (error) => errors.push(error.name))
	page.on('request', (r) => {
		if (new URL(r.url()).origin !== base) record.foreignRequests++
	})
	page.on('request', (request) => {
		const path = new URL(request.url()).pathname
		if (path.startsWith('/api/'))
			requests.push([
				request.method(),
				path,
				new URL(request.url()).searchParams.has('q'),
				new URL(page.url()).pathname,
			])
	})
	page.on('websocket', (socket) => {
		if (new URL(socket.url()).pathname !== '/api/v2/ai/speech/live') return
		const words = []
		sockets.push(words)
		socket.on('framereceived', ({ payload }) => {
			if (typeof payload !== 'string') return
			const { type, final, text } = JSON.parse(payload)
			if (type === 'transcript' && final && typeof text === 'string') words.push(text)
		})
	})
	const trackStates = () => page.evaluate(() => window.voiceRig.captures.map(({ track }) => track.readyState))
	const sentPCM = () => page.evaluate(() => window.voiceRig.sentPCM)
	const panel = page.locator('dialog.voice-unit')
	const start = panel.locator('.v-start')
	const tap = (target) => target.tap()
	return {
		context,
		headers,
		page,
		panel,
		start,
		tap,
		trackStates,
		sentPCM,
		errors,
		sockets,
		requests,
		observedAccounts,
		ownerId: account.id,
	}
}

const record = { stages: [], foreignRequests: 0 }
const run = await open()
const { context, headers, page, panel, start, tap, trackStates, sentPCM, errors, sockets, requests } = run
const approve = panel.locator('[data-approve-command]')
const command = panel.getByRole('textbox', { name: '输入指令', exact: true })
const review = panel.locator('[data-review-first]')
const settings = panel.getByRole('button', { name: '语音设置', exact: true })
let totalPCM = 0
const output = panel.locator('.v-output')
const originPath = () => new URL(page.url()).pathname
const notePath = (id) => '/notes/' + id
const noteAPI = (id) => base + '/api/v2/notes/' + id
const media = async (index) => {
	const cursor = sockets.length
	const pcm = await sentPCM()
	await tap(start)
	await expect(panel.getByRole('status')).toContainText('等待说话')
	await page.evaluate((i) => window.voiceRig.play(i), index)
	await expect
		.poll(() => sockets.slice(cursor).some((words) => words.length), {
			timeout: 18000,
		})
		.toBe(true)
	const transferred = (await sentPCM()) - pcm
	assert.ok(transferred > 10000)
	totalPCM += transferred
	return sockets.slice(cursor).flat().at(-1)
}
const reopen = async (checked, continuous = false) => {
	await page.goto(base + '/drive')
	const launcher = page.getByRole('button', { name: '语音控制', exact: true })
	try {
		await tap(launcher)
		await tap(settings)
	} catch (error) {
		record.launchFailure = {
			pathname: originPath(),
			launcherVisible: await launcher.isVisible(),
			expanded: await launcher.getAttribute('aria-expanded', { timeout: 500 }).catch(() => null),
			busy: await launcher.getAttribute('aria-busy', { timeout: 500 }).catch(() => null),
			moduleRetry: await page.getByRole('button', { name: '重新加载语音', exact: true }).isVisible(),
			panelOpen: await panel.isVisible(),
			settingsPresent: (await settings.count()) > 0,
			stopPresent: (await panel.locator('.v-stop').count()) > 0,
			reviewPresent: (await approve.count()) > 0,
			pageErrors: [...errors],
		}
		throw error
	}
	if ((await review.isChecked()) !== checked) await tap(review)
	if (checked) await expect(review).toBeChecked()
	else await expect(review).not.toBeChecked()
	await tap(settings)
	await tap(panel.locator('.v-mode button').nth(continuous ? 2 : 0))
}
const createNote = async (title, account, api = context.request) => {
	const result = await api.post(base + '/api/v2/notes', {
		headers: account,
		data: { title, content: 'Synthetic quality probe' },
	})
	assert.equal(result.status(), 201)
	return (await result.json()).id
}
const checkNoWrites = (list) => {
	assert.deepEqual(
		list.filter(
			([method, path]) =>
				!['GET', 'HEAD', 'OPTIONS'].includes(method) &&
				!(method === 'POST' && path === '/api/v2/notes/lookup') &&
				!(method === 'POST' && path === '/api/v2/user/token/refresh'),
		),
		[],
	)
}
const leaf = (words) => {
	for (const pat of [
		/^(?:去看|查看|我想看(?:看)?)(.+?)这篇笔记[。.!？?]?$/u,
		/^(?:请)?打开笔记\s*(.+?)[。.!？?]?$/u,
	]) {
		const match = pat.exec(words.trim())
		if (match && match[1].trim().length > 1) return match[1].trim()
	}
}
const labels = panel.locator('.v-body > ol button')
const navigationText = (name) => '打开笔记《' + name + '》'
const intendedTitle = '萧敏交接单'
const literalTitle = '小敏交接单'
const requestCounts = (cursor) => {
	const noteReads = requests
		.slice(cursor)
		.filter(([method, path, , from]) => method === 'GET' && path === '/api/v2/notes' && from === '/drive')
	return {
		titleReads: noteReads.filter(([, , withQuery]) => withQuery).length,
		directoryReads: noteReads.filter(([, , withQuery]) => !withQuery).length,
	}
}

try {
	// Keep the second account's cookie jar separate from the page.
	const other = await apiRequest.newContext()
	let hidden
	try {
		const login = await other.post(base + '/api/v2/login', { data: { username: 'reader', password } })
		assert.equal(login.status(), 200)
		const privateHeaders = { Authorization: 'Bearer ' + (await login.json()).token }
		hidden = await createNote('小敏交接单', privateHeaders, other)
	} finally {
		await other.dispose()
	}
	const denied = (await context.request.get(noteAPI(hidden), { headers })).status()
	assert.ok([403, 404].includes(denied))
	await reopen(true)
	const heard = await media(3)
	await expect(approve).toBeEnabled()
	assert.equal(normalize(await command.inputValue()), normalize(heard))
	assert.equal(originPath(), '/drive')
	assert.equal((await trackStates()).at(-1), 'ended')
	await tap(approve)
	await expect(output).toBeVisible()
	assert.equal(originPath(), '/drive')
	assert.equal(await labels.count(), 0)
	record.stages.push({ stage: 'private-title-excluded', denied, heard })

	const copy = await createNote(literalTitle, headers)
	if (fixed) {
		let unique = false
		for (let attempt = 0; attempt < 3; attempt++) {
			await reopen(false)
			const cursor = requests.length
			const recognized = await media(3)
			if (leaf(recognized) !== literalTitle) continue
			await expect(page).toHaveURL(base + notePath(copy))
			assert.equal(await labels.count(), 0)
			assert.deepEqual(requestCounts(cursor), { titleReads: 1, directoryReads: 1 })
			unique = true
			record.stages.push({ stage: 'unique-spoken-exact', recognized, direct: true, additionalReads: 1 })
			break
		}
		assert.ok(unique, 'The fixture needs an exact final with a single accessible title')
	}

	const intended = await createNote(intendedTitle, headers)
	await reopen(true)
	await media(3)
	await expect(approve).toBeEnabled()
	await command.fill(navigationText(intendedTitle))
	await tap(approve)
	await expect(page).toHaveURL(base + notePath(intended))
	record.stages.push({ stage: 'corrected-and-approved', destination: 'intended-note' })

	// At most three independent attempts, because live segmentation can change the final.
	let collision = false
	for (let attempt = 0; attempt < 3; attempt++) {
		await reopen(false)
		const cursor = requests.length
		const recognized = await media(3)
		if (leaf(recognized) !== literalTitle) {
			record.stages.push({ stage: 'different-transcription', recognized })
			continue
		}
		collision = true
		if (!fixed) {
			await expect(page).toHaveURL(base + notePath(copy))
			assert.equal(await labels.count(), 0)
			record.stages.push({ stage: 'automatic-visible-collision', recognized, destination: 'wrong-note' })
			break
		}
		await expect(output).toBeVisible()
		// The first candidate matches the audio literal. The intended note is another option.
		await expect(labels).toHaveCount(2)
		await expect(labels).toContainText([literalTitle, intendedTitle])
		assert.equal(originPath(), '/drive')
		assert.deepEqual(requestCounts(cursor), { titleReads: 1, directoryReads: 1 })
		await tap(labels.filter({ hasText: intendedTitle }))
		await expect(page).toHaveURL(base + notePath(intended))
		record.stages.push({
			stage: 'visible-sound-collision',
			recognized,
			candidates: 2,
			destination: 'intended-note',
			targetedReads: 1,
			additionalReads: 1,
		})
		break
	}
	assert.ok(collision, 'The fixture needs an exact final with a same-sounding title')

	if (fixed) {
		await reopen(false)
		const cursor = requests.length
		await command.fill(navigationText('小敏交接单'))
		await tap(panel.getByRole('button', { name: '执行指令', exact: true }))
		await expect(page).toHaveURL(base + notePath(copy))
		assert.equal(requestCounts(cursor).directoryReads, 0)
		assert.deepEqual(await trackStates(), [])
		record.stages.push({ stage: 'typed-exact', destination: 'literal-note', additionalReads: 0 })

		await reopen(true, true)
		const spokenCursor = requests.length
		await media(3)
		await expect(approve).toHaveText('执行并继续收音')
		await command.fill(navigationText('小敏交接单'))
		await tap(approve)
		await expect(page).toHaveURL(base + notePath(copy))
		await expect.poll(trackStates).toEqual(['ended', 'live'])
		await tap(panel.locator('.v-stop'))
		await expect.poll(trackStates).toEqual(['ended', 'ended'])
		assert.equal(requestCounts(spokenCursor).directoryReads, 0)
		record.stages.push({ stage: 'review-and-resume', destination: 'literal-note', additionalReads: 0 })

		await reopen(false)
		let failed = 0
		await page.route(
			(url) => url.pathname === '/api/v2/notes' && !url.searchParams.has('q'),
			async (route) => {
				failed++
				await route.fulfill({ status: 503, body: 'Synthetic directory outage' })
			},
		)
		for (let attempt = 0; attempt < 3 && !failed; attempt++) {
			if (attempt) await reopen(false)
			const heard = await media(3)
			if (leaf(heard) !== literalTitle && leaf(heard) !== intendedTitle) continue
			await expect(labels).toHaveCount(1)
			assert.equal(originPath(), '/drive')
		}
		assert.equal(failed, 1)
		await expect(labels).toHaveCount(1)
		assert.equal(originPath(), '/drive')
		record.stages.push({
			stage: 'directory-503',
			offered: await labels.count(),
			stayed: originPath() === '/drive',
		})
		await page.unrouteAll({ behavior: 'wait' })
	}

	for (const index of [5, 7, 2]) {
		await reopen(false)
		const text = await media(index)
		if (index === 2) await expect(page).toHaveURL(base + '/notes')
		else await expect(start).toBeVisible()
		record.stages.push({ stage: 'baseline-control', index, text, destination: originPath() })
		assert.equal(originPath(), index === 2 ? '/notes' : '/drive')
	}
	assert.deepEqual(errors, [])
	assert.ok(run.observedAccounts.length >= 2 && run.observedAccounts.every((id) => id === run.ownerId))
	checkNoWrites(requests)
	assert.equal(record.foreignRequests, 0)
	record.accountContinuity = run.observedAccounts.length
	record.totalPCM = totalPCM
	record.sockets = sockets.length
	record.authRefreshes = requests.filter(
		([method, path]) => method === 'POST' && path === '/api/v2/user/token/refresh',
	).length
	record.businessWrites = 0
	console.log('Validated true PCM, ASR final and UI decisions for', record.stages.length, 'stages')
} finally {
	writeFileSync(join(out, 'checks.json'), JSON.stringify(record, null, 2))
	await context.close()
	await browser.close()
}
