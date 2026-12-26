/**
 * Isolated TLS WebView contract check. Mock only Android's WebMessage endpoint.
 * Every bearer grant, cookie rotation and transcript write uses the local server.
 * Run via tools/rewrite/preview.py, from web/, never against an external URL.
 */
import { chromium, expect as baseExpect } from '@playwright/test'
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { randomBytes, randomUUID } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { createServer } from 'node:https'
import { request } from 'node:http'
import assert from 'node:assert/strict'

const { LAB_ORIGIN: base } = process.env
assert.ok(process.env.DATABASE_URL?.endsWith('/candidate') && /^http:\/\/127\.0\.0\.1:\d+$/.test(base))
const expect = baseExpect.configure({ timeout: 8500 })
const out = process.env.NATIVE_EVIDENCE ?? mkdtempSync('/tmp/astering-native-')
mkdirSync(out, { recursive: true })
const login = {
	username: 'profile' + randomBytes(5).toString('hex'),
	password: randomBytes(20).toString('hex'),
}
execFileSync('python3', ['-B', '../tools/rewrite/settings/fixture.py'], { input: JSON.stringify(login) })
const auth = await fetch(base + '/api/v2/login', {
	method: 'POST',
	headers: { 'Content-Type': 'application/json' },
	redirect: 'error',
	body: JSON.stringify(login),
})
const { token } = await auth.json()
assert.ok(token)
const api = async (path, body, expected = 200, key = token) => {
	const r = await fetch(base + '/api/v2' + path, {
		method: body === null ? 'DELETE' : body ? 'POST' : 'GET',
		body: body ? JSON.stringify(body) : undefined,
		headers: { Authorization: 'Bearer ' + key, 'Content-Type': 'application/json' },
		redirect: 'error',
	})
	assert.equal(r.status, expected, path)
	return r.json().catch(() => null)
}
const mobile = await api(
	'/user/client/notifications/token',
	{ installation_id: randomUUID(), device_name: '实验设备' },
	201,
)
assert.equal(mobile.scope, 'client:notifications_snapshot')
const snap = await api('/client/notifications/snapshot', undefined, 200, mobile.token)
assert.equal(snap.user_id, mobile.user_id)
for (const field of ['tasks', 'reminders', 'notifications']) assert.ok(Array.isArray(snap[field]))
await api('/notes', undefined, 401, mobile.token)
assert.ok(mobile.token_id)
await api('/tokens/' + mobile.token_id, null, 204)
await api('/client/notifications/snapshot', undefined, 401, mobile.token)
console.log('Android notification scope and revocation ✓')

// Use a real same-Origin WebSocket start frame with the exact Android
// RecordingService fields. The disposable account has no ASR connection.
const probe = await api('/notes', { title: 'Android 合同检查' }, 201)
const outcome = await new Promise((resolve, reject) => {
	const timer = setTimeout(() => reject(new Error('no reply')), 7000)
	const ws = new WebSocket(base.replace('http:', 'ws:') + '/api/v2/notes/live', { headers: { origin: base } })
	ws.onerror = () => reject(new Error('WebSocket unavailable'))
	ws.onopen = () =>
		ws.send(
			JSON.stringify({
				action: 'start',
				token,
				note_id: probe.id,
				connection_id: 'synthetic-unconfigured',
				language: 'auto',
				offset_ms: 0,
				recording_id: randomUUID(),
				recording_started_at: new Date().toISOString(),
				recording_offset_ms: 0,
				timezone: 'UTC',
				append_to_article: false,
			}),
		)
	ws.onmessage = ({ data }) => {
		clearTimeout(timer)
		const event = JSON.parse(data)
		resolve(event.type === 'error' ? event.code : 'invalid')
		ws.close()
	}
})
assert.equal(outcome, 'connection')
console.log('Android live protocol without a configured provider ✓')

function ephemeralTLS() {
	const dir = mkdtempSync('/tmp/astering-wv-cert-')
	try {
		execFileSync(
			'openssl',
			[
				'req',
				'-x509',
				'-nodes',
				'-newkey',
				'rsa:2048',
				'-keyout',
				dir + '/key',
				'-out',
				dir + '/cert',
				'-subj',
				'/CN=localhost',
				'-days',
				'1',
			],
			{ stdio: 'ignore' },
		)
		return { key: readFileSync(dir + '/key'), cert: readFileSync(dir + '/cert') }
	} finally {
		rmSync(dir, { recursive: true, force: true })
	}
}
const service = createServer(ephemeralTLS(), (req, res) => {
	if (req.headers.host !== new URL(origin).host || !/^\/(?!\/)/.test(req.url)) return res.writeHead(400).end()
	const headers = { ...req.headers, host: new URL(base).host }
	if (headers.origin === origin) headers.origin = base
	if (headers.referer?.startsWith(origin + '/')) headers.referer = base + headers.referer.slice(origin.length)
	const client = request(
		{
			agent: false,
			host: '127.0.0.1',
			port: Number(new URL(base).port),
			path: req.url,
			headers,
			method: req.method,
		},
		(up) => {
			res.writeHead(up.statusCode, up.headers)
			up.pipe(res)
		},
	)
	res.on('close', () => {
		if (!res.writableFinished) client.destroy()
	})
	client.on('error', () => res.writeHead(502).end())
	req.pipe(client)
})
await new Promise((resolve) => service.listen(0, '127.0.0.1', resolve))
const origin = 'https://127.0.0.1:' + service.address().port

function nativeHarness(note) {
	let user_id = 0,
		sid = '',
		sequence = 0,
		count = 1,
		token = ''
	const actions = [],
		bad = []
	const owner = () => ({ user_id, sid, server_origin: location.origin })
	const send = (data) =>
		queueMicrotask(() => window.AsteringNative.onmessage?.({ data: JSON.stringify(data) }))
	const status = () => ({
		...owner(),
		available: true,
		ready: true,
		engine: 'local',
		model_ready: true,
		model: 'SenseVoice',
		model_id: 'fixture',
		sample_rate: 16000,
		audio_persisted: false,
		bytes: 120000000,
		pending_count: count,
		pending_bytes: count * 54,
		max_pending_count: 2000,
		max_pending_bytes: 8388608,
	})
	const snapshot = (state, extra = {}) => ({
		...owner(),
		note_id: note,
		sequence: ++sequence,
		state,
		engine: 'local',
		allow_background: false,
		...extra,
	})
	window.checks = {
		actions,
		bad,
		open: (valid) =>
			send({ event: 'openNote', ...owner(), note_id: note, ...(!valid && { sid: crypto.randomUUID() }) }),
		notification: (valid) =>
			send({
				event: 'openNotification',
				...owner(),
				target: { kind: 'notifications', id: '' },
				...(!valid && { server_origin: 'https://example.invalid' }),
			}),
		updates: () => {
			send({ event: 'meter', user_id, sid, note_id: note, rms: 0.7 })
			send({
				event: 'recording',
				snapshot: snapshot('recording', { local_text: '临时文字在本机', inference_ms: 65 }),
			})
			send({ event: 'recording', snapshot: snapshot('idle', { sequence: 0, local_text: '旧序号误收' }) })
			send({
				event: 'recording',
				snapshot: snapshot('idle', { user_id: user_id + 1, local_text: '外账户误收' }),
			})
			send({
				event: 'recording',
				snapshot: snapshot('idle', { sid: crypto.randomUUID(), local_text: '过期会话误收' }),
			})
		},
		import: (receipt) => send({ event: 'offline', user_id, status: status(), receipt }),
	}
	window.AsteringNative = {
		async postMessage(raw) {
			const cmd = JSON.parse(raw)
			actions.push(cmd.action)
			const reply = (result = {}) => send({ id: cmd.id, ok: true, result })
			const check = (cond) => {
				if (!cond) bad.push(cmd.action)
			}
			switch (cmd.action) {
				case 'clientInfo':
					return reply({
						version_name: '2.7.1-aster.78',
						version_code: 78,
						capabilities: { clientSettings: true, deviceNotifications: true, speechPlayback: true },
					})
				case 'session': {
					token = cmd.token
					const claims = JSON.parse(atob(token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/')))
					sid = claims.sid
					user_id = claims.id
					check(sid && user_id > 0 && claims.type === 1)
					return reply({ sid, user_id })
				}
				case 'refresh': {
					check(cmd.token === token)
					const result = await fetch('/api/v2/user/token/refresh', { method: 'POST', redirect: 'error' })
					if (!result.ok) {
						bad.push('refreshStatus' + result.status)
						return send({ id: cmd.id, ok: false, error: 'authentication' })
					}
					const data = await result.json()
					token = data.token
					send({ event: 'token', token })
					return reply({ token })
				}
				case 'clearSession':
					token = sid = ''
					user_id = 0
					return reply()
				case 'speak':
					check(sid && cmd.sid === sid && cmd.text.length > 0 && cmd.language)
					return reply()
				case 'stopSpeech':
					check(cmd.sid === sid)
					return reply()
				case 'notificationsReadChanged':
				case 'openClientSettings':
					return reply()
				case 'recordingStatus':
					return reply(snapshot('idle', { note_id: 0 }))
				case 'startRecording': {
					check(
						token &&
							cmd.token === token &&
							cmd.engine === 'local' &&
							cmd.note_id === note &&
							cmd.language === 'auto' &&
							cmd.sample_rate === 16000 &&
							cmd.connection_id === '' &&
							cmd.timezone,
					)
					return reply(snapshot('recording'))
				}
				case 'stopRecording':
					check(cmd.sid === sid && cmd.note_id === note)
					return reply(snapshot('idle'))
				case 'listOffline':
					return reply({
						status: status(),
						entries: [{ client_id: crypto.randomUUID(), note_id: note, text: '仅供本次测试的待同步文字' }],
						has_more: false,
					})
				case 'clearOffline':
					check(cmd.confirm === true)
					count = 0
					return reply(status())
				case 'syncOffline':
				case 'offlineStatus':
					return reply(status())
				default:
					bad.push('unknown')
			}
		},
	}
}
const browser = await chromium.launch()
const btn = (page, name) => page.getByRole('button', { name, exact: true })
let cookies
async function trial(width, height, enabled = true) {
	const note = (
		await api(
			'/notes',
			{ title: '夜间观测 · ' + width, content: '属于本次隔离试验的文字。', pinned: true },
			201,
		)
	).id
	const context = await browser.newContext({
		locale: 'zh-CN',
		storageState: cookies,
		viewport: { width, height },
		ignoreHTTPSErrors: true,
		isMobile: width < 600,
		hasTouch: width < 600,
	})
	if (enabled) await context.addInitScript(nativeHarness, note)
	const page = await context.newPage()
	const popup = page.locator('dialog[open]').last()
	const errors = [],
		attempts = []
	let force = false
	page.setDefaultTimeout(15000)
	page.on('pageerror', (e) => errors.push(e.name))
	page.on('response', (r) => {
		if (r.status() >= 400 && new URL(r.url()).pathname.startsWith('/assets/'))
			errors.push('asset-' + r.status())
	})
	await page.route('**/*', (r) => {
		const url = new URL(r.request().url())
		if (url.origin !== origin) {
			attempts.push(url.protocol)
			return r.abort()
		}
		if (force && url.pathname === '/api/v2/notifications' && r.request().method() === 'GET') {
			force = false
			return r.fulfill({ status: 401, contentType: 'application/json', body: '{}' })
		}
		return r.continue()
	})
	const seen = (action) => page.waitForFunction((a) => window.checks.actions.includes(a), action)
	const capture = async (label) => {
		await page.evaluate(() => document.fonts.ready)
		await page.waitForTimeout(140)
		const overflow = await page.evaluate(() =>
			['html', '.offline', 'dialog[open]', '.settings'].filter((s) => {
				const el = document.querySelector(s)
				return el && el.scrollWidth > el.clientWidth + 1
			}),
		)
		assert.deepEqual(overflow, [])
		assert.deepEqual(errors, [])
		assert.deepEqual(attempts, [])
		if (enabled) assert.deepEqual(await page.evaluate(() => window.checks.bad), [])
		await page.screenshot({ path: out + '/native-' + width + '-' + label + '.png' })
		console.log(width, label)
	}
	let entered = false
	try {
		await page.goto(origin + '/notes')
		if (!cookies) {
			await page.locator('input[autocomplete=username]:visible').fill(login.username)
			await page.locator('#password').fill(login.password)
			await page.locator('button[type=submit]').click()
			await page.locator('input[autocomplete=username]').waitFor({ state: 'hidden' })
		}
		await btn(page, '账户与显示').click()
		entered = true
		if (!enabled) {
			await expect(btn(popup, '客户端设置')).toHaveCount(0)
			await capture('browser')
			return
		}
		await seen('session')
		await btn(popup, '客户端设置').waitFor()
		await capture('settings')
		await btn(popup, '客户端设置').click()
		await seen('openClientSettings')
		if (await popup.count()) await page.keyboard.press('Escape')
		const before = page.url()
		await page.evaluate(() => {
			window.checks.open(false)
			window.checks.notification(false)
		})
		await page.waitForTimeout(140)
		assert.equal(page.url(), before)
		await page.evaluate(() => window.checks.open(true))
		await page.waitForURL('**/notes/' + note + '?section=transcript')
		await btn(page, '录音选项与连接详情').click()
		const engine = popup.getByLabel('识别方式')
		await engine.waitFor()
		assert.equal(await page.evaluate(() => window.checks.actions.includes('startRecording')), false)
		if ((await engine.inputValue()) !== 'local') await engine.selectOption('local')
		await expect(engine).toHaveValue('local')
		await expect(engine).toBeEnabled()
		await capture('recognizer')
		await btn(popup, '立即重试').click()
		await seen('syncOffline')
		await btn(popup, '查看待同步文字').click()
		await expect(popup).toContainText('仅供本次测试的待同步文字')
		await capture('pending')
		await btn(popup, '清理待同步文字').click()
		await btn(popup, '返回').click()
		assert.equal(await page.evaluate(() => window.checks.actions.includes('clearOffline')), false)
		await btn(popup, '清理待同步文字').click()
		await btn(popup, '永久删除待同步文字').click()
		await seen('clearOffline')
		await expect(btn(popup, '查看待同步文字')).toHaveCount(0)
		await btn(popup, '完成').click()
		await btn(page, '开始听写').click()
		await seen('startRecording')
		await btn(page, '结束').waitFor()
		await page.evaluate(() => window.checks.updates())
		const expand = btn(page, '展开录音仪')
		if (await expand.isVisible()) await expand.click()
		await expect(page.locator('body')).toContainText('临时文字在本机')
		await expect(page.locator('body')).not.toContainText('误收')
		await capture('recording')
		const line = {
			text: '设备本地识别，保留这段确认过的文字。',
			client_id: randomUUID(),
			start_ms: 0,
			end_ms: 350,
			append_to_article: true,
		}
		const submit = () => api('/notes/' + note + '/segments/import', line, 201)
		const receipt = await submit()
		assert.equal((await submit()).segment.id, receipt.segment.id)
		await page.evaluate((r) => {
			window.checks.import(r)
			window.checks.import(r)
		}, receipt)
		await btn(page, '结束').click()
		await seen('stopRecording')
		await btn(page, '开始听写').waitFor()
		await expect(page.locator('body')).toContainText(line.text)
		await capture('synced')
		force = true
		await page.evaluate(() => window.checks.notification(true))
		await page.waitForURL('**/notifications')
		if (force) await btn(page, '刷新通知').click()
		await seen('notificationsReadChanged')
		await seen('refresh')
		await capture('inbox')
		await btn(page, '语音控制').click()
		await btn(page, '语音设置').waitFor()
		await page.waitForTimeout(330)
		const announce = page.getByLabel('简短播报结果', { exact: false })
		if (!(await announce.isVisible())) await btn(page, '语音设置').click()
		await announce.check()
		const read = page.getByLabel('用本机语音朗读当前对话的新回复')
		await expect(read).not.toBeChecked()
		await read.check()
		await capture('voice')
		if (width !== 320) await read.uncheck()
		await btn(page, '语音设置').click()
		await page.getByPlaceholder(/打开明天的日历/).fill('打开日历')
		await btn(page, '执行指令').click()
		await seen('speak')
		await btn(page, '关闭语音面板').click()
		if (width === 320) {
			// Deterministic conversation frames only, no outbound model request.
			const id = randomUUID(),
				request_id = randomUUID(),
				turnID = randomUUID(),
				chatPath = '/api/v2/ai/conversations/' + id
			const pending = {
				id: turnID,
				request_id,
				status: 'running',
				prompt: '可以朗读吗？',
				result: { model: 'fixture' },
			}
			const final = {
				...pending,
				status: 'completed',
				result: { reply: '这是一条朗读测试。', model: 'fixture' },
			}
			let terminal = false
			await page.route(origin + chatPath, (r) =>
				r.fulfill({ json: { id, title: '测试朗读', turns: [terminal ? final : pending] } }),
			)
			await page.route(origin + chatPath + '/events**', async (r) => {
				await new Promise((resolve) => setTimeout(resolve, 450))
				terminal = true
				return r.fulfill({
					contentType: 'text/event-stream',
					body: 'event: activity\ndata: ' + JSON.stringify({ turn: final }) + '\n\n',
				})
			})
			await page.goto(origin + '/ai?chat=' + id)
			await btn(page, '朗读回复').waitFor()
			await seen('speak')
			await capture('reply')
			const voices = () => page.evaluate(() => window.checks.actions.filter((x) => x === 'speak').length)
			assert.equal(await voices(), 1)
			await page.reload()
			await btn(page, '朗读回复').waitFor()
			assert.equal(await voices(), 0)
			await btn(page, '朗读回复').click()
			await seen('speak')
			assert.equal(await voices(), 1)
		}
		if (width !== 1366) {
			cookies = { cookies: await context.cookies(), origins: [] }
			return
		}
		cookies = undefined
		await btn(page, '账户与显示').click()
		const clears = await page.evaluate(() => window.checks.actions.filter((x) => x === 'clearSession').length)
		await btn(popup, '退出登录').click()
		await page.locator('input[autocomplete=username]').waitFor()
		await page.waitForFunction(
			(n) => window.checks.actions.filter((x) => x === 'clearSession').length > n,
			clears,
		)
		await page.evaluate(() => window.checks.open(true))
		await page.waitForTimeout(100)
		assert.ok(!page.url().includes('/notes/' + note))
		assert.deepEqual(errors, [])
		assert.deepEqual(attempts, [])
		assert.deepEqual(await page.evaluate(() => window.checks.bad), [])
		console.log(width, 'signed out')
	} catch (e) {
		if (entered && !(await page.locator('input[type=password]').count()))
			await page.screenshot({ path: out + '/native-' + width + '-error.png' })
		console.error('stage', width, errors, attempts, await page.evaluate(() => window.checks?.actions))
		throw e
	} finally {
		await context.close()
	}
}
try {
	for (const [w, h] of [
		[390, 844],
		[320, 640],
		[768, 460],
		[1366, 720],
	])
		await trial(w, h)
	await trial(390, 844, false)
} finally {
	await browser.close()
	service.closeAllConnections()
	service.close()
}
