// Real browser media graph and Rust WebSockets. The input source and TLS provider
// use lab fixtures. No request interception on either speech transport.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { chromium, firefox, webkit, expect } from '@playwright/test'

const { site, password, output, width, note, flow, shared, zh } = JSON.parse(readFileSync(0, 'utf8'))
assert.match(site, /^http:\/\/127\.0\.0\.1:\d+$/)
assert.ok(['note', 'chat', 'control', 'note-stop'].includes(flow))
const engine = process.env.ENGINE
const browser = await { chromium, firefox, webkit }[engine].launch({
	executablePath: process.env.BROWSER_PATH,
})
const context = await browser.newContext({
	viewport: { width, height: width === 320 ? 690 : 844 },
	hasTouch: width < 500,
	locale: zh ? 'zh-CN' : 'en-US',
	serviceWorkers: 'block',
})
const issues = []
await context.route('**/*', (route) => {
	const r = route.request()
	if (new URL(r.url()).origin !== site) {
		issues.push('external request')
		return route.abort()
	}
	if (r.method() === 'POST' && /\/transcribe$|\/attachments$/.test(new URL(r.url()).pathname))
		issues.push('audio upload')
	return route.continue()
})
await context.routeWebSocket(
	(u) => u.host !== new URL(site).host,
	(s) => {
		issues.push('foreign socket')
		void s.close()
	},
)
const voice = flow === 'chat'
const recording = flow === 'note' || flow === 'note-stop'
const endpoint = recording ? '/api/v2/notes/live' : '/api/v2/ai/speech/live'
await context.addInitScript(
	({ speechPath, wpe, controlled }) => {
		const stats = (window.speechStats = {
			bytes: 0,
			sockets: 0,
			closed: 0,
			interim: 0,
			finals: 0,
			leak: false,
		})
		const watched = new WeakSet()
		const send = WebSocket.prototype.send
		WebSocket.prototype.send = function (data) {
			const url = new URL(this.url)
			if (url.pathname === speechPath) {
				if (!watched.has(this)) {
					watched.add(this)
					stats.sockets++
					if (url.search) stats.leak = true
					this.addEventListener('close', () => stats.closed++)
					this.addEventListener('message', (e) => {
						if (typeof e.data !== 'string') return
						if (/example[.]invalid|private fixture text/.test(e.data)) stats.leak = true
						const event = JSON.parse(e.data)
						if (event.type === 'error') stats.error = event.code
						if (event.type === 'partial' || (event.type === 'transcript' && !event.final)) stats.interim++
						if (event.type === 'segment' || (event.type === 'transcript' && event.final)) stats.finals++
					})
				}
				if (data instanceof ArrayBuffer) {
					stats.bytes += data.byteLength
					if (!stats.signal && new Int16Array(data).some((n) => Math.abs(n) > 700)) stats.signal = true
				}
			}
			return send.call(this, data)
		}

		window.tracks = []
		const tone = (ac) => {
			const src = ac.createOscillator()
			const level = ac.createGain()
			src.type = 'triangle'
			src.frequency.value = 270
			level.gain.value = 0.46
			if (controlled) {
				// Keep the generated input graph alive while the test changes
				// the amplitude between phrases, including across WebKit GC.
				window.toneSource = { ac, src, level }
				window.voiceLevel = level.gain
				level.gain.value = 0
			}
			src.connect(level)
			src.start()
			return level
		}
		if (wpe) {
			// In the lab WPE build, routing the generated track back through
			// MediaStreamAudioSourceNode yields silent samples. Inject the same
			// oscillator at graph input. AudioWorklet, transport and VAD stay real.
			const source = AudioContext.prototype.createMediaStreamSource
			AudioContext.prototype.createMediaStreamSource = function (stream) {
				const input = source.call(this, stream)
				return stream === window.source?.out.stream && stream.active ? tone(this) : input
			}
		}
		const audioSource = async () => {
			stats.requested = true
			const ac = new AudioContext()
			const out = ac.createMediaStreamDestination()
			tone(ac).connect(out)
			if (ac.state === 'suspended') await ac.resume()
			const track = out.stream.getAudioTracks()[0]
			window.tracks.push(track)
			window.source = { ac, out }
			return out.stream
		}
		Object.defineProperty(navigator, 'mediaDevices', { value: { getUserMedia: audioSource } })
	},
	{ speechPath: endpoint, wpe: engine === 'webkit', controlled: flow === 'control' },
)
const page = await context.newPage()
const click = (target) => (width < 500 ? target.tap() : target.click())
const names = {
	'Manual stop': '手动停止',
	'Voice settings': '语音设置',
	'Recording settings and diagnostics': '录音选项与连接详情',
	'Stop and transcribe': '停止并识别',
	Dictate: '开始听写',
	Stop: '结束',
	Done: '完成',
}
const button = (root, name) => root.getByRole('button', { name: zh ? names[name] : name, exact: true })
const asrLabel = zh ? '语音识别' : 'Speech recognition'
const recorderLabel = zh ? '实时识别连接' : 'Live speech connection'
const draft = zh ? '这段草稿还没有发出去。' : 'Keep this draft'
const where = flow === 'control' ? '/drive' : voice ? '/ai' : '/notes/' + note + '?section=transcript'
const panel = page.locator(recording ? '.recorder' : 'dialog.voice-unit')
const partial = panel.locator(voice ? '.v-heard' : '.partial')
const input = page.locator('.ar-composer textarea')
page.setDefaultTimeout(11500)
page.on('pageerror', (e) => issues.push(e.name))
const stats = () => page.evaluate(() => window.speechStats)
const shot = (stage) =>
	page.screenshot({ path: join(output, flow + '-' + stage + '.png'), animations: 'disabled' })
try {
	await page.goto(site + where, { waitUntil: 'domcontentloaded' })
	await page.locator('input[autocomplete=username]').fill('reader')
	await page.locator('#password').fill(password)
	await click(page.locator('button[type=submit]'))
	if (flow === 'control') {
		const { sharedControl } = await import('./voice-shared-control.mjs')
		await sharedControl({ page, panel, site, shared, zh, click, stats, shot })
		assert.deepEqual(issues, [])
	} else await revokedDuringRecording()
} catch (e) {
	console.error(
		'stage',
		flow,
		await stats(),
		issues,
		await page.evaluate(() => [
			window.source?.ac.state,
			window.toneSource && [
				window.toneSource.ac.state,
				window.toneSource.ac.currentTime,
				window.toneSource.level.gain.value,
			],
			window.tracks?.map((t) => t.readyState),
			window.isSecureContext,
			typeof AudioWorkletNode,
			typeof window.AudioContext?.prototype.createMediaStreamDestination,
		]),
	)
	await shot('error').catch(() => {})
	throw e
} finally {
	await browser.close()
}

async function revokedDuringRecording() {
	if (voice) {
		await input.fill(draft)
		await click(
			page.locator('.ar-composer').getByRole('button', { name: zh ? '语音输入' : 'Dictate', exact: true }),
		)
		await expect(panel.locator('.v-mode')).toBeVisible()
		const choice = panel.getByLabel(asrLabel)
		if ((await button(panel, 'Voice settings').isVisible()) && !(await choice.isVisible()))
			await click(button(panel, 'Voice settings'))
		const saved = choice.locator('option').filter({ hasText: 'gpt-live-transcribe' })
		await expect(saved).toHaveCount(1)
		await choice.selectOption(await saved.getAttribute('value'))
		await click(button(panel, 'Manual stop'))
		await click(panel.locator('.v-start'))
	} else {
		await click(button(panel, 'Recording settings and diagnostics'))
		await page.getByLabel(recorderLabel).selectOption(shared)
		await click(button(page.getByRole('dialog'), 'Done'))
		await click(button(panel, 'Dictate'))
	}
	await expect.poll(async () => (await stats()).bytes, { timeout: 10000 }).toBeGreaterThan(15500)
	assert.ok((await stats()).signal, 'audio must include non-silent samples')
	if (flow === 'note-stop') {
		await page.evaluate(() => window.tracks[0].stop())
		await expect(panel).toContainText(zh ? '麦克风输入被中断' : 'Microphone capture was interrupted')
		await expect.poll(async () => (await stats()).closed).toBe(1)
		const { finals, sockets, error, leak } = await stats()
		assert.equal(finals, 1)
		assert.equal(sockets, 1)
		assert.ok(!error && !leak)
		assert.deepEqual(issues, [])
		await shot('stopped')
		return
	}
	await click(button(panel, voice ? 'Stop and transcribe' : 'Stop'))
	await expect(partial).toContainText('星图')
	await expect(partial).toBeVisible()
	await shot('partial')
	assert.equal((await stats()).interim, 1)
	process.stdout.write('partial\n')
	const warning = zh
		? /语音授权已失效|模型连接已变更|原连接失效/
		: /Voice access expired|connection changed|Connection no longer available/
	await expect(panel).toContainText(warning, { timeout: 8800 })
	await expect(partial).toHaveCount(0)
	await expect.poll(() => page.evaluate(() => window.tracks.map((t) => t.readyState))).toEqual(['ended'])
	await expect.poll(async () => (await stats()).closed === 1).toBe(true)
	await expect(panel).not.toContainText('星图')
	if (voice) await expect(input).toHaveValue(draft)
	const { bytes, sockets, error, finals, leak } = await stats()
	assert.equal(leak, false)
	if (error) assert.equal(error, 'authentication')
	assert.equal(sockets, 1)
	assert.equal(finals, 0)
	assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1), false)
	await expect(panel).not.toContainText('gpt-live-transcribe')
	if (voice) await expect(panel.locator('.v-start')).toHaveCount(0)
	else await expect(button(panel, 'Dictate')).toBeDisabled()
	await shot('revoked')
	if (!voice) await click(button(panel, 'Recording settings and diagnostics'))
	const choices = page.getByLabel(voice ? asrLabel : recorderLabel)
	await expect(choices).toHaveValue('')
	await expect(choices.locator('option')).toHaveCount(2)
	const alternate = choices.locator('option').filter({ hasText: 'gpt-realtime-whisper' })
	await choices.selectOption(await alternate.getAttribute('value'))
	if (!voice) await click(button(page.getByRole('dialog'), 'Done'))
	await expect(panel).not.toContainText(warning)
	await expect(voice ? panel.locator('.v-start') : button(panel, 'Dictate')).toBeEnabled()
	assert.equal((await stats()).sockets, 1)
	assert.equal(await page.evaluate(() => window.tracks.length), 1)
	assert.deepEqual(issues, [])
	console.error(
		flow,
		engine,
		width,
		bytes,
		'bytes, one partial, revoked and closed',
		error ?? 'account event',
	)
}
