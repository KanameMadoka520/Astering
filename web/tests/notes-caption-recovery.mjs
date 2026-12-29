/** Real private recognizer and database; drop one browser-side WebSocket receipt at a time. */
import assert from 'node:assert/strict'
import { createInterface } from 'node:readline'
import { join } from 'node:path'
import { chromium, expect as baseExpect, request } from '@playwright/test'

const {
	LAB_ORIGIN: home,
	LAB_LOGIN,
	BROWSER_PATH,
	CAPTION_OUT,
	CAPTION_WIDTH,
	CAPTION_LANGUAGE,
	CAPTION_CONNECTION,
} = process.env
assert.match(home, /^http:\/\/127\.0\.0\.1:\d+$/)
assert.ok(LAB_LOGIN && CAPTION_OUT && /^shared-[a-f0-9-]+$/.test(CAPTION_CONNECTION))
const width = Number(CAPTION_WIDTH)
assert.ok(width === 320 || width === 390)
const zh = CAPTION_LANGUAGE === 'zh-CN'
const expect = baseExpect.configure({ timeout: 15_000 })
const browser = await chromium.launch({ executablePath: BROWSER_PATH })
const context = await browser.newContext({
	viewport: { width, height: 844 },
	hasTouch: true,
	isMobile: true,
	locale: CAPTION_LANGUAGE,
	serviceWorkers: 'block',
	permissions: ['clipboard-read', 'clipboard-write'],
})
const api = await request.newContext({ baseURL: home + '/api/v2/' })
const episode = 'Existing article before recognition'
const finalized = '星图 meeting'
const interim = '星图'
const faults = []
let token, note, scenario, interrupted, lastSegment, browserSID

async function call(path, method = 'GET', data, status = 200) {
	const response = await api.fetch(path, {
		method,
		data,
		maxRedirects: 0,
		headers: token ? { Authorization: 'Bearer ' + token } : {},
	})
	assert.equal(response.status(), status, method + ' synthetic API ' + path)
	return response.json()
}
await context.route('**/*', (route) => {
	const req = route.request()
	const url = new URL(req.url())
	if (url.origin !== home) {
		if (!['blob:', 'data:'].includes(url.protocol)) faults.push('external HTTP request')
		return route.abort()
	}
	if (note && req.method() !== 'GET' && url.pathname.startsWith('/api/v2/notes/' + note))
		faults.push('browser wrote recovered text')
	if (req.method() === 'POST' && /\/transcribe$|\/attachments$/.test(url.pathname))
		faults.push('unexpected audio upload')
	return route.continue()
})
await context.routeWebSocket(
	(url) => url.host !== new URL(home).host,
	(socket) => {
		faults.push('external WebSocket')
		socket.close()
	},
)
await context.routeWebSocket('**/api/v2/notes/live', (socket) => {
	const upstream = socket.connectToServer()
	upstream.onMessage(async (message) => {
		if (typeof message !== 'string') return socket.send(message)
		const event = JSON.parse(message)
		const drop =
			interrupted &&
			((scenario === 'receipt' && event.type === 'segment') ||
				(scenario === 'unknown' && event.type === 'partial' && event.text === interim))
		if (!(drop && scenario === 'receipt')) socket.send(message)
		if (!drop) return
		const pending = interrupted
		interrupted = undefined
		try {
			await expect(panel.locator('.partial')).toContainText(interim)
			if (scenario === 'receipt') lastSegment = event.segment
			socket.close()
			upstream.close()
			pending.resolve()
		} catch (error) {
			pending.reject(error)
		}
	})
})
await context.addInitScript(() => {
	const input = async () => {
		const audio = new AudioContext()
		const destination = audio.createMediaStreamDestination()
		const tone = audio.createOscillator()
		const gain = audio.createGain()
		tone.type = 'triangle'
		tone.frequency.value = 270
		gain.gain.value = 0
		tone.connect(gain).connect(destination)
		tone.start()
		await audio.resume()
		window.captionSource = { audio, destination, tone, gain }
		return destination.stream
	}
	Object.defineProperty(navigator, 'mediaDevices', { value: { getUserMedia: input } })
})
const page = await context.newPage()
page.setDefaultTimeout(15_000)
page.on('pageerror', (error) => faults.push(error.name))
const panel = page.getByRole('region', { name: zh ? '录音仪' : 'Recorder', exact: true })
const review = page.getByRole('region', {
	name: zh ? '断线字幕核对' : 'Interrupted caption review',
	exact: true,
})
const field = review.getByRole('textbox', { name: zh ? '未确认的字幕' : 'Unconfirmed caption', exact: true })
const start = panel.getByRole('button', { name: zh ? '开始听写' : 'Dictate', exact: true })
const stop = panel.getByRole('button', { name: zh ? '结束' : 'Stop', exact: true })
const verify = review.getByRole('button', {
	name: zh ? '核对已保存分段' : 'Check saved segments',
	exact: true,
})
const screenshot = (name) =>
	page.screenshot({ path: join(CAPTION_OUT, width + '-' + name + '.png'), animations: 'disabled' })

async function opening() {
	token = (await call('login', 'POST', { username: 'reader', password: LAB_LOGIN })).token
	note = (await call('notes', 'POST', { title: 'Private caption fixture ' + width, content: episode }, 201))
		.id
	await page.goto(home + '/notes/' + note + '?section=transcript')
	await page.locator('input[autocomplete=username]').fill('reader')
	await page.locator('#password').fill(LAB_LOGIN)
	const login = page.waitForResponse(
		(response) =>
			new URL(response.url()).pathname === '/api/v2/login' && response.request().method() === 'POST',
	)
	await page.locator('button[type=submit]').tap()
	const response = await login
	assert.equal(response.status(), 200)
	browserSID = JSON.parse(Buffer.from((await response.json()).token.split('.')[1], 'base64url')).sid
	assert.ok(browserSID)
	const settingsName = zh ? '录音选项与连接详情' : 'Recording settings and diagnostics'
	await panel.getByRole('button', { name: settingsName, exact: true }).tap()
	const settings = page.getByRole('dialog', { name: settingsName })
	await settings.getByLabel(zh ? '实时识别连接' : 'Live speech connection').selectOption(CAPTION_CONNECTION)
	await settings.getByRole('button', { name: zh ? '完成' : 'Done', exact: true }).tap()
}

async function captureAndDisconnect(count = 1) {
	const pending = (interrupted = Promise.withResolvers())
	pending.promise.catch(() => {})
	await start.tap()
	await expect(panel.locator('[data-phase=recording]')).toBeVisible()
	await page.evaluate(
		() =>
			new Promise((done) => {
				window.captionSource.gain.gain.value = 0.46
				setTimeout(() => {
					window.captionSource.gain.gain.value = 0
					done()
				}, 900)
			}),
	)
	await expect(review).toHaveCount(count)
	await expect.poll(() => interrupted === undefined).toBe(true)
	await pending.promise
	const caption = review.last()
	const draft = caption.getByRole('textbox')
	await expect(draft).toHaveValue(interim)
	await expect(draft).toHaveAttribute('readonly', '')
	await expect(caption.getByRole('heading')).toHaveText(zh ? '未确认的字幕草稿' : 'Unconfirmed caption draft')
	await expect(panel.locator('[data-phase=recording]')).toBeVisible()
	await stop.tap()
	await expect(start).toBeVisible()
}

async function checkUsingKeyboard() {
	await field.focus()
	await page.keyboard.press('Tab')
	await expect(verify).toBeFocused()
	await page.keyboard.press('Enter')
}

async function verifyArticle() {
	const { items } = await call('notes/' + note + '/segments')
	assert.equal(items.length, 1)
	assert.equal(items[0].id, lastSegment.id)
	assert.equal(items[0].client_id, lastSegment.client_id)
	const { content } = await call('notes/' + note)
	assert.ok(content.startsWith(episode))
	assert.equal(content.split(finalized).length - 1, 1)
}

async function known() {
	await opening()
	await captureAndDisconnect()
	await verifyArticle()
	await checkUsingKeyboard()
	await expect(review.getByRole('status')).toHaveText(zh ? '已核对到保存的分段。' : 'Saved segment verified.')
	await expect(review.getByText(finalized, { exact: true })).toBeVisible()
	await expect(field).toHaveCount(0)
	const dismiss = review.getByRole('button', { name: zh ? '关闭核对结果' : 'Dismiss result' })
	await expect(dismiss).toBeFocused()
	await screenshot('verified-written-before-ack-loss')
	await page.keyboard.press('Enter')
	await expect(review).toHaveCount(0)
	await verifyArticle()
}

async function unknown() {
	await captureAndDisconnect()
	await checkUsingKeyboard()
	await expect(review.getByRole('status')).toHaveText(
		zh ? '还不能确认这段文字是否已保存。' : 'Could not confirm whether this caption was saved.',
	)
	await screenshot('unknown-no-matching-segment')
	await page.keyboard.press('Tab')
	const copy = review.getByRole('button', { name: zh ? '复制未确认字幕' : 'Copy unconfirmed caption' })
	await expect(copy).toBeFocused()
	await page.keyboard.press('Enter')
	await expect(review.getByRole('status')).toHaveText(
		zh ? '已复制未确认的字幕。' : 'Unconfirmed caption copied.',
	)
	assert.equal(await page.evaluate(() => navigator.clipboard.readText()), interim)
	const navigatorWidth = await page.evaluate(() => [document.documentElement.scrollWidth, innerWidth])
	assert.ok(navigatorWidth[0] <= navigatorWidth[1] + 1, navigatorWidth)
	await screenshot('unknown-and-user-copied')
	assert.equal(
		await page.evaluate(
			(text) =>
				[localStorage, sessionStorage].some((storage) =>
					Object.keys(storage).some((key) => storage.getItem(key).includes(text)),
				),
			interim,
		),
		false,
	)
	await verifyArticle()
	const other = await context.newPage()
	await other.goto(page.url())
	await expect(other.getByRole('region', { name: zh ? '录音仪' : 'Recorder', exact: true })).toBeVisible()
	await expect(
		other.getByRole('region', { name: zh ? '断线字幕核对' : 'Interrupted caption review' }),
	).toHaveCount(0)
	await other.close()
	await expect(field).toHaveValue(interim)
	const limit = page.locator('.caption-limit')
	await expect(limit).toHaveCount(0)
	if (width === 320) {
		await captureAndDisconnect(2)
		await expect(limit).toContainText('最多保留最近 5 条未确认字幕')
		await screenshot('two-drafts-with-limit')
		await review.first().getByRole('button', { name: '舍弃字幕草稿' }).tap()
		await expect(field).toHaveValue(interim)
		await expect(limit).toHaveCount(0)
	}
	await verifyArticle()
}

async function revoked() {
	await expect(review).toHaveCount(0, { timeout: 40_000 })
	await expect(panel).not.toContainText(interim)
	assert.deepEqual(await call('notes/live-connections'), [])
	await verifyArticle()
	await screenshot('revocation-cleared-caption')
}

async function changedAccount() {
	await expect(field).toHaveValue(interim)
	const originalNote = page.url()
	const revoked = await api.delete('user/sessions/' + encodeURIComponent(browserSID), {
		headers: { Authorization: 'Bearer ' + token },
	})
	assert.equal(revoked.status(), 204)
	const username = page.locator('input[autocomplete=username]')
	await expect(username).toBeVisible({ timeout: 35_000 })
	await expect(review).toHaveCount(0)
	await username.fill('visitor')
	await page.locator('#password').fill(LAB_LOGIN)
	await page.locator('button[type=submit]').tap()
	await expect(username).toBeHidden()
	const denied = page.waitForResponse(
		(response) =>
			new URL(response.url()).pathname === '/api/v2/notes/' + note && [403, 404].includes(response.status()),
	)
	await page.goto(originalNote)
	await denied
	await expect(review).toHaveCount(0)
	await expect(page.getByRole('heading', { name: 'Private caption fixture ' + width })).toHaveCount(0)
	await verifyArticle()
	await screenshot('old-session-and-note-unavailable')
}

const lines = createInterface({ input: process.stdin, terminal: false })
try {
	for await (const step of lines) {
		scenario = step
		console.error('Recovery stage', width, step)
		if (step === 'receipt') await known()
		else if (step === 'unknown') await unknown()
		else if (step === 'changed-account') await changedAccount()
		else {
			assert.equal(step, 'revoked')
			await revoked()
		}
		assert.deepEqual(faults, [])
		console.log('ok')
		if (step === 'revoked' || step === 'changed-account') break
	}
} catch (error) {
	console.error('Failed recovery phase', width, scenario, faults)
	await screenshot('failure').catch(() => {})
	throw error
} finally {
	lines.close()
	await api.dispose()
	await browser.close()
}
