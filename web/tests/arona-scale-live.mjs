import assert from 'node:assert/strict'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { expect as baseExpect } from '@playwright/test'
import { base, browser, chats, engine, english, evidence, login, sameOrigin, users } from './arona-flow-lab.mjs'

const expect = baseExpect.configure({ timeout: 14_000 })
const width = engine === 'webkit' ? 320 : 390
const options = {
	baseURL: base, locale: 'en', viewport: { width, height: 844 },
	isMobile: true, hasTouch: true, serviceWorkers: 'block',
}
const context = await browser.newContext(options)
const viewer = await context.newPage()
const mode = process.env.ARONA_PRIVATE_MODE
assert.ok(mode?.endsWith('/peer/mode'))

const user = users[0]
const id = user.conversation
const path = chats + '/' + id
const url = base + '/ai?chat=' + id
const prompt = 'Write the final paced survey report.'
const start = 'The paced survey report has begun.'
const end = 'The paced survey report has reached its final line.'
const draft = 'Keep this draft separate from the recovered turn.'
const issues = []
const receipts = []
const button = (page, name) => page.getByRole('button', { name, exact: true })
const input = (page) => page.locator('.ar-composer textarea')
const reader = viewer.getByRole('region', { name: 'Conversation transcript', exact: true })
const historic = viewer.getByRole('article', { name: 'Turn 99', exact: true })
const cdp = engine === 'chromium' ? await context.newCDPSession(viewer) : null
let detailReads = 0
let connected = 0
let rejected = 0

viewer.setDefaultTimeout(13_000)
viewer.on('pageerror', (error) => issues.push(error.name))
function captureReceipt(request) {
	if (request.method() === 'POST' && request.url() === base + path + '/read')
		receipts.push(request.postDataJSON().through_reply_id)
}
context.on('request', captureReceipt)
viewer.on('request', (request) => {
	if (request.method() === 'GET' && request.url() === base + path) detailReads++
})
viewer.on('response', (response) => {
	if (response.url() === base + path + '/events' && response.headers()['content-type']?.startsWith('text/event-stream'))
		connected++
})
// Drop the first stream connection for the foreground reader only. The
// independent model stream and real server keep running during reconnect.
await viewer.route((incoming) => incoming.pathname === path + '/events', (route) => {
	if (rejected) return route.continue()
	rejected++
	return route.abort('connectionreset')
})

async function open(page) {
	await page.goto(url, { waitUntil: 'domcontentloaded' })
	const username = page.locator('input[autocomplete=username]')
	await username.or(input(page)).first().waitFor()
	if (await username.isVisible()) {
		await username.fill(user.username)
		await page.locator('#password').fill(user.password)
		await page.locator('button[type=submit]').click()
	}
	await expect(input(page)).toBeVisible()
}

async function visible(state) {
	await viewer.evaluate((state) => {
		Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => state })
		document.dispatchEvent(new Event('visibilitychange', { bubbles: true }))
	}, state)
}

async function startFrames() {
	await viewer.evaluate(() => {
		const log = { frames: [], taskDurations: [], frame: 0, observer: undefined }
		let previous
		const sample = (now) => {
			if (previous !== undefined) log.frames.push(now - previous)
			previous = now
			log.frame = requestAnimationFrame(sample)
		}
		log.frame = requestAnimationFrame(sample)
		if (PerformanceObserver.supportedEntryTypes.includes('longtask')) {
			log.observer = new PerformanceObserver((list) => {
				for (const item of list.getEntries()) log.taskDurations.push(item.duration)
			})
			log.observer.observe({ type: 'longtask' })
		}
		window.__aronaScaleFrames = log
	})
}

async function finishFrames() {
	return viewer.evaluate(() => {
		const log = window.__aronaScaleFrames
		cancelAnimationFrame(log.frame)
		log.observer?.disconnect()
		delete window.__aronaScaleFrames
		const frames = log.frames.sort((a, b) => a - b)
		return {
			frames: frames.length,
			frameP95: Math.round(frames[Math.ceil(frames.length * 0.95) - 1] * 10) / 10,
			framesOver50: frames.filter((time) => time > 50).length,
			longTasks: log.taskDurations.length,
		}
	})
}

try {
	await sameOrigin(context, issues)
	await english(viewer, user.uid)
	const headers = await login(context, user)
	const record = async () => {
		const response = await context.request.get(path, { headers })
		try {
			assert.equal(response.status(), 200)
			return await response.json()
		} finally {
			await response.dispose()
		}
	}
	const previous = await record().then(({ turns, latest_reply_id }) => ({
		ids: turns.map(({ id }) => id), reply: latest_reply_id,
	}))
	assert.equal(previous.ids.length, 199)
	assert.ok(previous.reply)
	await open(viewer)
	await visible('visible')
	await button(viewer, 'Latest turn').click()
	await expect.poll(async () => (await record()).unread).toBe(false)
	assert.deepEqual(receipts, [previous.reply])

	await input(viewer).fill(draft)
	await button(viewer, 'Jump to turn').click()
	const number = viewer.getByRole('spinbutton', { name: 'Turn number', exact: true })
	await expect(number).toBeFocused()
	await number.fill('99')
	await number.press('Enter')
	await expect(historic).toBeInViewport()
	await expect(reader).toBeFocused()
	const anchor = () => historic.evaluate((node) =>
		node.getBoundingClientRect().top - node.closest('.ar-viewport').getBoundingClientRect().top)
	const initialTop = await anchor()

	const senderContext = await browser.newContext(options)
	await sameOrigin(senderContext, issues)
	senderContext.on('request', captureReceipt)
	const sender = await senderContext.newPage()
	sender.setDefaultTimeout(13_000)
	sender.on('pageerror', (error) => issues.push(error.name))
	let failed
	try {
		await english(sender, user.uid)
		await sender.bringToFront()
		await visible('hidden')
		await open(sender)
		await writeFile(mode, 'first-503')
		await input(sender).fill(prompt)
		await button(sender, 'Send').click()
		await expect.poll(async () => (await record()).turns.at(-1)?.status).toBe('failed')
		failed = (await record()).turns.at(-1)
		assert.equal(failed.result.error_code, 'PROVIDER_HTTP_503')
		assert.equal(failed.retryable, true)
		await writeFile(mode, 'begin-scale')
		await button(sender, 'Retry').click()
		await expect(button(sender, 'Stop')).toBeVisible()
		await button(sender, 'Latest turn').click()
		await expect(sender.getByText(start, { exact: true }).last()).toBeVisible()
	} catch (error) {
		await sender.screenshot({ path: join(evidence, 'scale-live-sender-failure.png') }).catch(() => {})
		throw error
	} finally {
		await senderContext.close()
	}
	await viewer.bringToFront()
	await visible('visible')
	await expect.poll(() => rejected).toBe(1)
	await expect.poll(() => connected).toBe(1)
	await expect(historic).toBeInViewport()
	await expect(input(viewer)).toHaveValue(draft)
	assert.equal((await record()).turns.at(-1).status, 'running')
	assert.equal((await record()).turns.at(-1).request_id, failed.request_id)

	if (cdp) {
		await cdp.send('Profiler.enable')
		await cdp.send('Profiler.startPreciseCoverage', { callCount: true, detailed: true })
	}
	await startFrames()
	const readsAtStreamStart = detailReads
	await expect(button(viewer, 'Stop')).toBeVisible()
	await writeFile(mode, 'finish-scale')
	await expect(button(viewer, 'Stop')).toHaveCount(0)
	await expect(historic).toBeInViewport()
	const frames = await finishFrames()
	let keyCalls = null
	if (cdp) {
		const { result } = await cdp.send('Profiler.takePreciseCoverage')
		keyCalls = result.filter(({ url }) => url.startsWith(base + '/')).flatMap(({ functions }) => functions)
			.filter(({ functionName }) => functionName === 'getItemKey')
			.reduce((count, { ranges }) => count + ranges[0].count, 0)
		await cdp.send('Profiler.stopPreciseCoverage')
		await cdp.send('Profiler.disable')
	}
	await expect.poll(async () => (await record()).turns.at(-1).status).toBe('completed')
	const completed = await record()
	const latest = completed.turns.at(-1)
	assert.equal(completed.turns.length, 200)
	assert.equal(latest.id, failed.id)
	assert.equal(latest.request_id, failed.request_id)
	assert.ok(latest.result.reply.endsWith(end))
	assert.ok(latest.result.reply.length >= 7_000)
	assert.deepEqual(completed.turns.slice(0, -1).map(({ id }) => id), previous.ids)
	assert.equal(completed.unread, true)
	assert.deepEqual(receipts, [previous.reply])
	assert.ok(Math.abs((await anchor()) - initialTop) <= 2)
	await expect(viewer.getByText('This conversation reached its turn limit.', { exact: true })).toBeVisible()
	const metrics = { engine, width, ...frames, keyCalls, detailReads, connected, rejected }
	assert.ok(metrics.frames >= 40)
	await writeFile(join(evidence, 'measurements.json'), JSON.stringify(metrics, null, 2))
	console.log('Isolated live transcript measurements', JSON.stringify(metrics))
	if (process.env.ARONA_SCALE_EXPECT === 'baseline') {
		await expect(input(viewer)).toHaveCount(0)
		if (cdp) assert.ok(keyCalls >= 1_000, JSON.stringify(metrics))
	} else {
		const retained = viewer.getByRole('textbox', { name: 'Unsent draft', exact: true })
		await expect(retained).toHaveValue(draft)
		await expect(retained).not.toBeEditable()
		await expect(button(viewer, 'Send')).toHaveCount(0)
		await expect(button(viewer, 'New chat')).toBeVisible()
		if (cdp) {
			await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: base })
			await button(viewer, 'Copy draft').click()
			await expect(viewer.getByText('Draft copied.', { exact: true })).toBeVisible()
			assert.equal(await viewer.evaluate(() => navigator.clipboard.readText()), draft)
		}
	}
	await expect(viewer.getByText(end, { exact: true })).toHaveCount(0)
	assert.ok(await reader.locator('article').count() <= 12)
	assert.ok(detailReads - readsAtStreamStart <= 2, 'steady stream reads one active document')
	await viewer.screenshot({ path: join(evidence, 'older-turn-after-stream.png') })

	await button(viewer, 'Conversation history').click()
	const directory = viewer.getByRole('dialog', { name: 'History', exact: true })
	await expect(directory.locator(`a[href*="chat=${id}"] .ar-unread`)).toHaveText('Unread')
	await viewer.keyboard.press('Escape')
	await expect(directory).toBeHidden()
	await button(viewer, 'Latest turn').click()
	await expect(viewer.getByText(end, { exact: true }).last()).toBeInViewport()
	await expect(reader).toBeFocused()
	await expect.poll(async () => (await record()).unread).toBe(false)
	assert.deepEqual(receipts, [previous.reply, completed.latest_reply_id])
	assert.deepEqual(issues, [])
	assert.ok(await viewer.evaluate(() => document.documentElement.scrollWidth <= innerWidth))

	if (cdp && process.env.ARONA_SCALE_EXPECT === 'stable') assert.ok(keyCalls < 1_000, JSON.stringify(metrics))
	console.log('PASS 199 historical turns, real retry and reconnect, stable old reading position and exact unread receipt')
} catch (error) {
	await viewer.screenshot({ path: join(evidence, 'scale-live-failure.png') }).catch(() => {})
	throw error
} finally {
	await writeFile(mode, 'stop')
	await browser.close()
}
