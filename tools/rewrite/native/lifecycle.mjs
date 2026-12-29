// Real isolated Svelte and Rust over HTTPS. Only Android WebMessage and OS
// callbacks are simulated. No ADB, microphones, provider requests or production credentials.
import { chromium, expect as baseExpect } from '@playwright/test'
import { randomBytes } from 'node:crypto'
import assert from 'node:assert/strict'

const { LAB_ORIGIN: home } = process.env
assert.ok(/^https:\/\/127\.0\.0\.1:\d+$/.test(home) && process.env.NODE_EXTRA_CA_CERTS)
const expect = baseExpect.configure({ timeout: 8000 })
const previousEndpoint = 'https://previous-speech.example.invalid/v1'
const defaultEndpoint = 'https://default-speech.example.invalid/v1'

async function fixture(withSpeech = false) {
	const username = 'device' + randomBytes(6).toString('hex')
	const password = randomBytes(20).toString('hex')
	async function post(path, body, expected, token) {
		const response = await fetch(home + '/api/v2' + path, {
			method: 'POST',
			redirect: 'error',
			headers: {
				Origin: home,
				'Content-Type': 'application/json',
				...(token && { Authorization: 'Bearer ' + token }),
			},
			body: JSON.stringify(body),
		})
		assert.equal(response.status, expected, path)
		return response.json()
	}
	const { id } = await post('/register', { username, password, email: username + '@example.test' }, 201)
	const { token } = await post('/login', { username, password }, 200)
	const note = await post('/notes', { title: '隔离实验笔记' }, 201, token)
	const account = { username, password, id, note: note.id }
	if (withSpeech) {
		const speech = {
			kind: 'transcription', protocol: 'openai-realtime', model: 'gpt-live-transcribe',
			api_key: randomBytes(24).toString('hex'),
		}
		await post('/ai/settings', {
			connections: [
				{ ...speech, id: 'previous', name: 'Previous acquisition', base_url: previousEndpoint },
				{ ...speech, id: 'current', name: 'Account default acquisition', base_url: defaultEndpoint },
			],
			transcription: 'current',
		}, 200, token)
		const response = await fetch(home + '/api/v2/notes/live-connections', {
			headers: { Origin: home, Authorization: 'Bearer ' + token }, redirect: 'error',
		})
		assert.equal(response.status, 200)
		const offered = await response.json()
		const selected = offered.find((row) => row.default && row.id === 'current')
		const previous = offered.find((row) => row.id === 'previous' && !row.default)
		assert.ok(selected?.connection_version?.length === 64 && selected.endpoint && previous?.endpoint)
		account.speech = {
			id: selected.id, version: selected.connection_version, rate: selected.sample_rate,
			endpoint: selected.endpoint, previousEndpoint: previous.endpoint,
		}
	}
	return account
}

function android() {
	let identity,
		previous,
		token,
		active,
		background = false,
		previousStart,
		restoredRecording,
		expectedOnline,
		engine = 'local'
	let sequence = 0,
		pending = 1,
		hidden = false,
		mode = 'permission'
	const actions = [],
		failures = []
	const send = (payload) =>
		queueMicrotask(() => window.AsteringNative.onmessage?.({ data: JSON.stringify(payload) }))
	const status = () => ({
		...identity,
		available: true,
		ready: true,
		model_ready: true,
		engine: 'local',
		sample_rate: 16000,
		bytes: 64000,
		model: '实验模型',
		model_id: 'private-test',
		audio_persisted: false,
		pending_count: pending,
		pending_bytes: pending * 256,
		max_pending_count: 2000,
		max_pending_bytes: 8388608,
	})
	const snapshot = (state, note, changes = {}) => ({
		...identity,
		sequence,
		note_id: note,
		engine,
		state,
		allow_background: background,
		...changes,
	})
	const publish = (state, changes = {}, notify = true) => {
		sequence++
		active = snapshot(state, active.note_id, changes)
		if (notify) send({ event: 'recording', snapshot: active })
	}
	// A lifecycle signal, not a physical screen lock or a call to Activity.onStop.
	Object.defineProperty(document, 'hidden', { get: () => hidden, configurable: true })
	navigator.mediaDevices.getUserMedia = async () => {
		failures.push('unexpected browser microphone')
		throw new Error('test microphone denied')
	}
	window.checks = {
		actions,
		failures,
		publish,
		background() {
			return background
		},
		mode(value) {
			mode = value
		},
		visibility(value) {
			hidden = value
			document.dispatchEvent(new Event('visibilitychange'))
		},
		open(note) {
			send({ event: 'openNote', ...identity, note_id: note })
		},
		restoreOnline(note, selection, endpoint) {
			engine = 'online'
			background = true
			sequence++
			active = snapshot('recording', note, { model: 'gpt-live-transcribe', endpoint, elapsed: 420 })
			restoredRecording = active
			expectedOnline = selection
		},
		prior(note, currentNote) {
			if (!previous || previous.user_id === identity.user_id || previous.sid === identity.sid)
				failures.push('missing distinct prior session')
			send({ event: 'openNote', ...previous, note_id: note })
			send({ event: 'openNotification', ...previous, target: { kind: 'notifications', id: '' } })
			send({ event: 'offline', ...previous, status: { ...status(), ...previous, pending_count: 99 } })
			send({
				event: 'recording',
				snapshot: snapshot('recording', note, { ...previous, sequence: sequence + 100 }),
			})
			if (restoredRecording) {
				send({
					event: 'recording',
					snapshot: { ...restoredRecording, note_id: currentNote, sequence: sequence + 100 },
				})
			}
		},
		refreshPending() {
			send({ event: 'offline', ...identity, status: status() })
		},
		stale() {
			for (const change of [
				{ server_origin: '' },
				{ server_origin: null },
				{ server_origin: 'https://other.invalid' },
				{ sid: crypto.randomUUID() },
				{ state: 'unknown' },
			]) {
				send({
					event: 'recording',
					snapshot: { ...active, sequence: sequence + 100, local_text: '串入字幕', ...change },
				})
			}
			send({
				event: 'offline',
				...identity,
				server_origin: 'https://other.invalid',
				status: { ...status(), pending_count: 99 },
			})
			send({ event: 'recording', snapshot: { ...active, state: 'idle', sequence: sequence - 1 } })
		},
		lateAck() {
			if (!previousStart) failures.push('no pending acknowledgement')
			else send(previousStart)
		},
		notify() {
			send({ event: 'openNotification', ...identity, target: { kind: 'notifications', id: '' } })
		},
	}
	window.AsteringNative = {
		postMessage(raw) {
			const cmd = JSON.parse(raw)
			actions.push(cmd.action)
			const reply = (result = {}) => send({ id: cmd.id, ok: true, result })
			const error = (code) => send({ id: cmd.id, ok: false, error: code })
			switch (cmd.action) {
				case 'clientInfo':
					return reply({
						version_name: '2.7.1-aster.78',
						version_code: 78,
						capabilities: { clientSettings: true, deviceNotifications: true, speechPlayback: true },
					})
				case 'session': {
					token = cmd.token
					const { id, sid } = JSON.parse(atob(token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/')))
					identity = { user_id: id, sid, server_origin: location.origin }
					pending = 1
					active = snapshot('idle', 0)
					return reply({ user_id: id, sid })
				}
				case 'clearSession':
					if (identity) previous = identity
					identity = active = token = undefined
					return reply()
				case 'notificationsReadChanged':
					if (Object.keys(cmd).sort().join() !== 'action,id') failures.push('notification payload')
					return reply()
				case 'recordingStatus':
					return reply(active)
				case 'startRecording': {
					const offline = cmd.engine === 'local'
					const chosen = offline
						? cmd.sample_rate === 16000 && cmd.connection_id === '' && cmd.language === 'auto' &&
							!Object.hasOwn(cmd, 'connection_version')
						: cmd.engine === 'online' && expectedOnline && cmd.sample_rate === expectedOnline.rate &&
							cmd.connection_id === expectedOnline.id && cmd.connection_version === expectedOnline.version
					if (
						!identity ||
						cmd.token !== token ||
						!cmd.note_id ||
						!chosen ||
						hidden
					)
						failures.push('start payload')
					if (mode !== 'allow' && mode !== 'pending') return error(mode)
					background = cmd.allow_background
					engine = cmd.engine
					// MainActivity acknowledges the launch with the CURRENT snapshot sequence.
					const ack = snapshot('connecting', cmd.note_id)
					if (mode === 'pending') {
						previousStart = { id: cmd.id, ok: true, result: ack }
						return
					}
					active = ack
					return reply(ack)
				}
				case 'stopRecording':
					if (!identity || cmd.sid !== identity.sid || !cmd.note_id) failures.push('stop payload')
					active = snapshot('idle', cmd.note_id)
					publish('idle')
					return reply(active)
				case 'offlineStatus':
					return reply(status())
				case 'listOffline':
					return reply({
						status: status(),
						entries: [{ note_id: 1, text: '待同步文字', client_id: crypto.randomUUID() }],
						has_more: false,
					})
				case 'clearOffline':
					if (!cmd.confirm) failures.push('missing confirm')
					pending = 0
					return reply(status())
				default:
					failures.push('unexpected ' + cmd.action)
					return error('unsupported')
			}
		},
	}
}

const first = await fixture(true),
	second = await fixture()
const browser = await chromium.launch()
const context = await browser.newContext({
	locale: 'zh-CN',
	ignoreHTTPSErrors: true,
	isMobile: true,
	hasTouch: true,
	viewport: { width: 390, height: 844 },
	serviceWorkers: 'block',
})
const errors = []
await context.addInitScript(android)
await context.route('**/*', (route) => {
	if (new URL(route.request().url()).origin === home) return route.continue()
	errors.push('non-loopback page request')
	return route.abort()
})
await context.routeWebSocket(/.*/, (socket) => {
	if (new URL(socket.url()).origin === home.replace(/^https:/, 'wss:')) socket.connectToServer()
	else {
		errors.push('non-loopback socket')
		void socket.close()
	}
})
const page = await context.newPage()
page.setDefaultTimeout(9500)
page.on('pageerror', (e) => errors.push(e.name))
const btn = (target, name) => target.getByRole('button', { name, exact: true })
const popup = page.locator('dialog[open]').last()
const begin = btn(page, '开始听写'),
	end = btn(page, '结束')
const phase = page.locator('.recorder .state'),
	alert = page.locator('.recorder .issue')
const options = btn(page, '录音选项与连接详情')
const count = (name) => page.evaluate((name) => window.checks.actions.filter((a) => a === name).length, name)
const seen = (name, number) => expect.poll(() => count(name)).toBeGreaterThanOrEqual(number)
async function login(account, restoreSpeech = false) {
	const sessions = await count('session')
	await page.locator('input[autocomplete=username]:visible').fill(account.username)
	await page.locator('#password').fill(account.password)
	await page.locator('button[type=submit]').click()
	await seen('session', sessions + 1)
	if (restoreSpeech) {
		await page.evaluate(({ note, speech }) => window.checks.restoreOnline(note, speech, speech.previousEndpoint), {
			note: account.note, speech: account.speech,
		})
	}
	await page.evaluate((note) => window.checks.open(note), account.note)
	await page.waitForURL('**/notes/' + account.note + '?section=transcript')
	await options.waitFor()
}
async function configure(background) {
	await options.click()
	const local = popup.getByLabel('识别方式')
	await expect(local).toBeEnabled()
	if ((await local.inputValue()) !== 'local') await local.selectOption('local')
	await expect(local).toHaveValue('local')
	const toggle = popup.getByLabel('本次开始时允许后台录音', { exact: false })
	await expect(toggle).toBeEnabled()
	await toggle.setChecked(background)
	await expect(toggle).toBeEnabled()
	await expect(toggle).toBeChecked({ checked: background })
	await btn(popup, '完成').click()
	await expect(begin).toBeEnabled()
}
async function start(code) {
	const n = await count('startRecording')
	await page.evaluate((mode) => window.checks.mode(mode), code)
	await begin.click()
	await seen('startRecording', n + 1)
}
async function verify() {
	assert.deepEqual(await page.evaluate(() => window.checks.failures), [])
	assert.deepEqual(errors, [])
}
async function check() {
	await page.goto(home + '/notes')
	await login(first, true)
	await expect(phase).toContainText('听写中')
	await options.click()
	const recordingSource = popup.getByRole('status').filter({ hasText: '当前录音来源' })
	await expect(recordingSource).toContainText(first.speech.previousEndpoint)
	await expect(recordingSource).not.toContainText(first.speech.endpoint)
	await expect(popup.getByRole('combobox', { name: '实时识别连接' })).toHaveCount(0)
	assert.equal(await count('startRecording'), 0)
	assert.equal(await count('stopRecording'), 0)
	await btn(popup, '完成').click()
	await end.click()
	await expect(begin).toBeEnabled()
	await options.click()
	await expect(popup.getByRole('combobox', { name: '实时识别连接' })).toHaveValue('current')
	await expect(popup.locator('.hint').filter({ hasText: first.speech.endpoint })).toBeVisible()
	await btn(popup, '完成').click()
	await start('allow')
	await expect(phase).toContainText('连接中')
	await page.evaluate(() => window.checks.publish('idle'))
	await expect(begin).toBeEnabled()
	await verify()
	console.log('PASS restored Android online note shows the previous source; a new recording submits the current directory version')
	const initialStarts = await count('startRecording')
	const initialStops = await count('stopRecording')
	await configure(false)
	assert.equal(await count('startRecording'), initialStarts)
	await start('permission')
	await expect(alert).toContainText('麦克风权限被拒绝')
	await start('cancelled')
	await expect(alert).toHaveCount(0)
	await start('pending')
	await expect(phase).toContainText('等待授权')
	await btn(page, '取消').click()
	await seen('stopRecording', initialStops + 1)
	await page.evaluate(() => window.checks.lateAck())
	await expect(begin).toBeEnabled()
	await start('allow')
	await expect(phase).toContainText('连接中')
	assert.equal(await page.evaluate(() => window.checks.background()), false)
	await page.evaluate(() => window.checks.publish('recording', { elapsed: 3 }))
	await expect(phase).toContainText('听写中')
	await verify()
	console.log(
		'PASS foreground denial, cancel, late permission reply and same-sequence launch acknowledgement',
	)

	await page.evaluate(() => {
		window.checks.visibility(true)
		// Native foreground-only Activity.onStop completed while JS was suspended.
		window.checks.publish('idle', {}, false)
		window.checks.visibility(false)
	})
	await expect(begin).toBeEnabled()
	assert.equal(await count('stopRecording'), initialStops + 1)
	const before = await count('startRecording')
	await page.evaluate(() => window.checks.visibility(true))
	await begin.click()
	assert.equal(await count('startRecording'), before)
	await page.evaluate(() => window.checks.visibility(false))
	await configure(true)
	await start('allow')
	await expect(phase).toContainText('连接中')
	assert.equal(await page.evaluate(() => window.checks.background()), true)
	await page.evaluate(() => window.checks.publish('recording', { elapsed: 419 }))
	await expect(page.locator('.recorder .digits')).toHaveText('06:59')
	await page.evaluate(() => window.checks.publish('reconnecting', { elapsed: 420, buffered_seconds: 1.5 }))
	await expect(phase).toContainText('重连中')
	await page.evaluate(() => {
		window.checks.visibility(true)
		window.checks.publish('recording', { elapsed: 8420, saved_segments: 19, local_text: '回到前台' }, false)
		window.checks.visibility(false)
	})
	await expect(page.locator('.recorder .digits')).toHaveText('2:20:20')
	await expect(phase).toContainText('0 段原始转录')
	assert.equal(await count('stopRecording'), initialStops + 1)
	await page.evaluate(() => window.checks.stale())
	await expect(page.locator('body')).not.toContainText('串入字幕')
	await options.click()
	await expect(popup).not.toContainText('此账户待同步 · 99')
	await popup.getByText('本次诊断', { exact: true }).click()
	await expect(popup.getByText('本次实时回执', { exact: true }).locator('xpath=following-sibling::dd[1]')).toHaveText('19')
	await btn(popup, '完成').click()
	await end.click()
	await expect(begin).toBeEnabled()
	await verify()
	console.log(
		'PASS simulated hide/resume, skipped frames, 420s reconnect, 8420s resume and remote event isolation',
	)

	for (const [code, label] of [
		['notification_permission', '通知权限'],
		['foreground_required', '回到客户端前台'],
		['authentication', '语音授权已失效'],
	]) {
		await start(code)
		await expect(alert).toContainText(label)
	}
	for (const [code, label] of [
		['local_storage_full', '待同步文字已满'],
		['local_storage', '本机存储'],
		['local_model', '离线模型管理'],
		['local_inference', '本地识别失败'],
		['local_backpressure', '本机处理速度'],
	]) {
		await start('allow')
		await page.evaluate((error) => window.checks.publish('paused', { error }), code)
		await expect(alert).toContainText(label)
	}
	await verify()
	console.log('PASS native Android permission, authentication, model, storage and recognizer error messages')

	await options.click()
	const preview = btn(popup, '查看待同步文字')
	const clear = btn(popup, '清理待同步文字'),
		confirm = btn(popup, '永久删除待同步文字')
	await preview.click()
	await clear.click()
	await expect(confirm).toBeEnabled()
	await page.evaluate(() => window.checks.refreshPending())
	await expect(confirm).toHaveCount(0)
	assert.equal(await count('clearOffline'), 0)
	await preview.click()
	await clear.click()
	await confirm.click()
	await seen('clearOffline', 1)
	await expect(preview).toHaveCount(0)
	await btn(popup, '完成').click()
	await verify()
	console.log('PASS stale equal-count offline confirmation cancelled, explicit new confirmation clears once')

	await page.evaluate(() => window.checks.notify())
	const inbox = page.getByRole('dialog', { name: '通知' })
	await expect(inbox).toBeVisible()
	assert.ok(page.url().endsWith('/notes/' + first.note + '?section=transcript'))
	await seen('notificationsReadChanged', 1)
	await btn(inbox, '关闭').click()
	await expect(inbox).toHaveCount(0)
	const clears = await count('clearSession')
	await btn(page, '账户与显示').click()
	await btn(popup, '退出登录').click()
	await seen('clearSession', clears + 1)
	await login(second)
	await page.evaluate(({ oldNote, currentNote }) => window.checks.prior(oldNote, currentNote), {
		oldNote: first.note, currentNote: second.note,
	})
	await options.click()
	await expect(popup).not.toContainText('此账户待同步 · 99')
	await expect(popup).not.toContainText(first.speech.previousEndpoint)
	await expect(popup).not.toContainText('当前录音来源')
	await btn(popup, '完成').click()
	assert.ok(page.url().endsWith('/notes/' + second.note + '?section=transcript'))
	await verify()
	console.log('PASS notification-only sync hint, sign-out cleanup and rejected prior-user callbacks')
}
try {
	await check()
} finally {
	await context.close()
	await browser.close()
}
