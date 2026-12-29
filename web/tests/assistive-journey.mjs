// Sequential, synthetic, no external model. Exercise the app from the point
// where a recorder or keyboard has already supplied the spoken text.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { chromium, firefox, webkit, expect as testExpect } from '@playwright/test'
import { exerciseRun } from './assistive-automation.mjs'
import { probeNotebookWidths } from './assistive-notebook.mjs'

const input = JSON.parse(readFileSync(0, 'utf8'))
const {
	origin,
	login,
	evidence,
	engine,
	width,
	weak,
	noteId,
	title,
	opening,
	tail,
	chat,
	chatId,
	planId,
	blocked,
	sample,
	sampleBytes,
	sampleSha,
	fault,
	fullTiming,
} = input
assert.match(origin, /^http:\/\/127\.0\.0\.1:[1-9]\d+$/)
assert.equal(process.env.ENGINE, engine)
assert.ok(!process.env.LAB_LOGIN && !process.env.DATABASE_URL)
const timeout = weak ? 35_000 : 15_000
const touch = width < 500
const expect = testExpect.configure({ timeout })
const notePath = '/notes/' + noteId
const browser = await { chromium, firefox, webkit }[engine].launch({
	executablePath: process.env.BROWSER_PATH,
})
const context = await browser.newContext({
	locale: 'zh-CN',
	hasTouch: touch,
	isMobile: touch && engine !== 'firefox',
	serviceWorkers: 'block',
	viewport: { width, height: width === 320 ? 672 : width === 390 ? 844 : 900 },
})
const page = await context.newPage()
page.setDefaultTimeout(timeout)
const activate = (el) => (touch ? el.tap() : el.click())
const button = (root, name) => root.getByRole('button', { name, exact: true })
const shot = (name) => page.screenshot({ path: join(evidence, name + '.png'), animations: 'disabled' })
const trace = {
	engine,
	width,
	weak,
	fault,
	fullTiming,
	checkpoints: [],
	resourceFailures: 0,
	files: [],
	documents: 0,
	outside: 0,
	errors: [],
	unexpected: [],
	apiWrites: [],
	upstream: 0,
}
let initial,
	stage = 'before-login'
const stamp = async (name) => {
	stage = name
	const stats = await page.evaluate(() => ({
		time: performance.now(),
		timeOrigin: performance.timeOrigin,
		online: navigator.onLine,
		leakage: document.documentElement.scrollWidth - innerWidth,
	}))
	if (initial === undefined) initial = stats.timeOrigin
	assert.equal(stats.timeOrigin, initial, 'same document')
	assert.ok(stats.leakage <= 1, 'horizontal overflow')
	assert.equal(trace.documents, 1, 'no reload')
	assert.equal(trace.outside, 0, 'application is local')
	trace.checkpoints.push({ name, ms: Math.round(stats.time), online: stats.online })
	console.log(name, Math.round(stats.time), 'ms', stats.online ? 'online' : 'offline')
}
const asset = (url) => url.origin === origin && url.pathname === blocked
page.on('response', (res) => {
	const url = new URL(res.url())
	if (asset(url) || (url.origin === origin && /^\/assets\/Conversations-[\w-]+\.js$/.test(url.pathname))) {
		const req = res.request()
		trace.files.push({
			path: url.pathname,
			resume: url.searchParams.has('resume'),
			method: req.method(),
			type: req.resourceType(),
			status: res.status(),
			stage,
		})
	}
})
page.on('pageerror', (error) => trace.errors.push(error.name))
page.on('request', (req) => {
	const url = new URL(req.url())
	if (url.protocol !== 'http:' && url.protocol !== 'https:') return
	if (url.origin !== origin) trace.outside++
	if (req.resourceType() === 'document') trace.documents++
	if (req.method() !== 'GET' && url.pathname.startsWith('/api/v2/')) {
		const path = url.pathname.slice(8)
		if (fault !== 'entry' && path === 'ai/conversations/' + chatId + '/read') {
			trace.apiWrites.push('read-receipt')
			return
		}
		const kind =
			path === 'ai/automations/' + planId + '/run'
				? 'manual-run'
				: path === 'notes/' + noteId + '/segments'
					? 'note-segment'
					: path === 'login'
						? 'login'
						: path === 'user/token/refresh'
							? 'refresh'
							: 'other'
		trace.apiWrites.push(kind)
		if (path.includes('navigation/intent') || path.startsWith('ai/conversations/')) trace.upstream++
	}
})
page.on('websocket', (socket) => {
	const url = new URL(socket.url())
	if (url.host !== new URL(origin).host) trace.outside++
	if (url.pathname !== '/api/v2/ws') trace.upstream++
})
let abandon
page.on('dialog', async (dialog) => {
	if (abandon === 'request' && dialog.type() === 'confirm' && dialog.message().includes('这条分段可能已保存'))
		abandon = 'dismissed'
	else trace.unexpected.push(dialog.type())
	await dialog.dismiss()
})
context.on('page', () => trace.unexpected.push('new-tab'))

async function go(path) {
	let region = page.locator('#rail')
	if (touch) {
		await activate(page.locator('[data-open-navigation]:visible').first())
		region = page.locator('#mobile-menu')
	}
	await activate(region.locator('a[href="' + path + '"]'))
}
async function calibrate() {
	const fetch = async (method) => {
		const began = performance.now()
		const res = await context.request.fetch(origin + sample, {
			method,
			headers: { 'Cache-Control': 'no-store' },
		})
		const data = await res.body()
		const elapsed = performance.now() - began
		assert.equal(res.status(), 200)
		if (method === 'GET') {
			assert.equal(data.length, sampleBytes)
			assert.equal(createHash('sha256').update(data).digest('hex'), sampleSha)
		}
		await res.dispose()
		return elapsed
	}
	await fetch('HEAD')
	const rtts = []
	for (let i = 0; i < 3; i++) rtts.push(await fetch('HEAD'))
	const median = rtts.slice().sort((a, b) => a - b)[1]
	const elapsed = await fetch('GET')
	const rate = weak && elapsed > median ? Math.round((sampleBytes * 1000) / (elapsed - median)) : null
	if (weak) {
		assert.ok(median >= 165 && median < 500, 'verify added RTT ' + median)
		assert.ok(rate <= 104000 && rate >= 70000, 'verify shared downlink ' + rate)
	}
	trace.calibration = {
		head: rtts.map(Math.round),
		median: Math.round(median),
		bytes: sampleBytes,
		elapsed: Math.round(elapsed),
		bytesPerSecond: rate,
	}
	console.log('probe', trace.calibration)
}

const article = page.locator('.article textarea')
const startSegment = button(page, '手动添加分段')
const transcript = page.locator('[data-voice-section="transcript"]')
const write = page.locator('[data-voice-section="article"]')
async function appendTail() {
	await expect(article).toHaveValue(opening)
	await activate(transcript)
	await activate(startSegment)
	const modal = page.getByRole('dialog', { name: '手动添加分段' })
	const text = modal.getByRole('textbox', { name: '分段内容' })
	await text.fill(tail)
	await modal.getByRole('checkbox', { name: '同时追加到正文' }).check()
	const url = origin + '/api/v2' + notePath + '/segments'
	const posts = []
	let stored
	const intercept = async (route) => {
		if (route.request().method() !== 'POST') return route.continue()
		posts.push(route.request().postDataJSON())
		if (posts.length === 1) {
			const response = await route.fetch({ maxRedirects: 0, maxRetries: 0, timeout })
			assert.equal(response.status(), 201)
			stored = await response.json()
			await response.dispose()
			await route.abort('failed')
		} else await route.continue()
	}
	await page.route(url, intercept)
	try {
		await activate(button(modal, '保存分段'))
		const retry = button(modal, '重试')
		await expect(retry).toBeVisible()
		await expect(text).toHaveValue(tail)
		const notice = modal.getByRole('alert').filter({ hasText: '未能确认保存，重试将沿用原分段编号。' })
		const close = button(modal, '关闭表单')
		for (const part of [notice, close, retry]) await expect(part).toBeInViewport({ ratio: 0.96 })
		assert.equal(posts.length, 1)
		await shot('unconfirmed-segment')
		abandon = 'request'
		await activate(close)
		await expect.poll(() => abandon).toBe('dismissed')
		await expect(text).toHaveValue(tail)
		await expect(modal).toBeVisible()
		assert.equal(posts.length, 1)
		const [response] = await Promise.all([
			page.waitForResponse((response) => response.url() === url && response.request().method() === 'POST'),
			activate(retry),
		])
		assert.equal(response.status(), 201)
		const saved = await response.json()
		assert.equal(saved.id, stored.id)
		assert.equal(saved.client_id, stored.client_id)
		assert.equal(saved.client_id, posts[0].client_id)
		assert.equal(posts.length, 2)
		assert.deepEqual(posts[0], posts[1])
		trace.segment = { id: saved.id, clientId: saved.client_id }
		await expect(modal).toBeHidden()
		await expect(page.getByText(tail, { exact: true })).toHaveCount(1)
		await activate(write)
		await expect(article).toHaveValue(new RegExp(tail))
		const value = await article.inputValue()
		assert.equal(value.split(tail).length, 2)
		assert.ok(value.startsWith(opening))
		return value
	} finally {
		await page.unroute(url, intercept)
	}
}

async function commands(value) {
	const panel = page.locator('dialog.voice-unit')
	const field = panel.getByRole('textbox', { name: '输入指令' })
	const interactions = (trace.commands = [])
	async function say(command) {
		if (!(await panel.isVisible())) await activate(button(page, '语音控制'))
		if (!(await field.isVisible()) && (await button(panel, '展开').isVisible()))
			await activate(button(panel, '展开'))
		await expect(field).toBeEditable()
		const watch = await field.evaluateHandle((input) => {
			const events = []
			const controller = new AbortController()
			const sample = (type) =>
				events.push({
					type,
					focused: input === document.activeElement,
					editable: !input.disabled && !input.readOnly,
					attached: input.isConnected,
					length: input.value.length,
				})
			for (const type of ['focus', 'blur', 'beforeinput', 'input', 'change'])
				input.addEventListener(type, () => sample(type), { signal: controller.signal })
			sample('initial')
			return () => {
				controller.abort()
				sample('final')
				return events
			}
		})
		try {
			await activate(field)
			await expect(field).toBeFocused()
			await expect(field).toHaveValue('')
			await page.keyboard.insertText(command)
			await expect(field).toHaveValue(command)
		} finally {
			interactions.push(await watch.evaluate((finish) => finish()))
			await watch.dispose()
		}
		assert.ok(interactions.at(-1).some((event) => event.type === 'input' && event.focused && event.editable))
		const submit = button(panel, '执行指令')
		await expect(submit).toBeEnabled()
		if (touch) await activate(submit)
		else await field.press('Enter')
	}
	await say('打开日历')
	await expect(page).toHaveURL((url) => url.pathname === '/calendar')
	await expect(page.locator('main button.new:visible').first()).toHaveText('新建安排')
	await expect(panel).toContainText('已打开 日历')
	await stamp('calendar')
	await say('进入笔记然后打开《' + title + '》')
	await expect(page).toHaveURL((url) => url.pathname === notePath)
	await expect(article).toHaveValue(value)
	if (await panel.isVisible()) await activate(button(panel, '关闭语音面板'))
	await expect(panel).not.toBeVisible()
	await shot('note-return')
	await stamp('same-note')
}

const fail = async (route) => {
	trace.resourceFailures++
	await route.fulfill({
		status: 503,
		body: '',
		headers: { 'cache-control': 'no-store', 'content-type': 'text/javascript' },
	})
}
async function recoverPreview(value) {
	const preview = page.locator('.article')
	const retry = button(preview, '重试')
	await page.route(asset, fail)
	try {
		await activate(page.locator('[data-voice-section="preview"]'))
		await expect(preview.getByRole('alert')).toHaveText('预览暂时无法加载，原文仍保留。')
		await expect(retry).toBeVisible()
		assert.ok(trace.resourceFailures > 0)
		await stamp('text-intact')
		await shot('interrupted-preview')
	} finally {
		await page.unroute(asset, fail)
	}
	if (touch) await activate(retry)
	else await retry.press('Enter')
	await expect(preview.locator('.read')).toContainText(opening)
	await expect(preview.locator('.read')).toContainText(tail)
	if (!touch) await expect(preview.locator('.reading')).toBeFocused()
	await shot('preview-recovered')
	await activate(write)
	await expect(article).toHaveValue(value)
	await stamp('returned-editor')
}

async function recoverChat() {
	const gate = page.locator('[data-navigation-state="failed"]')
	const recent = page.locator('main button.ar-recent').filter({ hasText: chat })
	const composer = page.locator('.ar-composer textarea')
	const asText = ['format', 'renderer', 'empty-image'].includes(fault)
	const reread = button(page, asText ? '查看原文' : '重新加载记录')
	const prompt = '保留这段内容，暂不发送。'
	let pendingTop
	const message = fault !== 'entry'
	const reused = fault === 'preview'
	const count = trace.resourceFailures
	if (fault !== 'empty-image') await page.route(asset, fail)
	try {
		await go('/ai')
		if (message) {
			await expect(page).toHaveURL(origin + '/ai')
			await expect(recent).toBeVisible()
			await expect(composer).toBeEditable()
			await expect(gate).toHaveCount(0)
			await stamp('chat-directory')
			if (!reused) {
				await activate(recent)
				await expect(page).toHaveURL((url) => url.searchParams.get('chat') === chatId)
				await expect(reread).toBeVisible()
				await expect(composer).toBeEditable()
				await composer.fill(prompt)
				pendingTop = (await composer.boundingBox()).y
				await expect(reread).toBeInViewport()
				// Let the normal read-receipt dwell elapse while no reply can be read.
				await page.waitForTimeout(1000)
				assert.ok(!trace.apiWrites.includes('read-receipt'))
			}
			trace.timing = await page.evaluate(
				(path) =>
					performance
						.getEntriesByName(location.origin + path, 'resource')
						.map(({ initiatorType, responseStatus, redirectStart }) => [
							initiatorType,
							responseStatus,
							redirectStart,
						]),
				blocked,
			)
			if (!reused) await stamp('retained-composer')
		} else {
			await expect(gate).toBeVisible()
			assert.equal(new URL(page.url()).pathname, '/automations')
			await expect(page.locator('main .dispatch')).toBeVisible()
			await stamp('retained-automations')
		}
		if (!reused) {
			if (fault === 'empty-image') {
				assert.equal(trace.resourceFailures, 0)
				await expect(page.getByText('没有可预览的文字。', { exact: true })).toBeVisible()
				await expect(page.locator('.ar-content img')).toHaveCount(0)
				assert.equal(trace.outside, 0)
			} else assert.ok(trace.resourceFailures > 0)
			await shot('interrupted-chat')
		}
	} finally {
		await page.unroute(asset, fail)
	}
	if (message) {
		const [read] = await Promise.all([
			page.waitForResponse(
				(response) => response.url() === origin + '/api/v2/ai/conversations/' + chatId + '/read',
			),
			reused ? activate(recent) : touch ? activate(reread) : reread.press('Enter'),
		])
		assert.ok(read.ok())
		if (asText) {
			const original = page.locator('.ar-content .source')
			await expect(original).toContainText(
				fault === 'empty-image' ? '![](https://example.invalid/fixture.png)' : '## 高程复核 00002 · 1',
			)
			if (!touch) await expect(original).toBeFocused()
			await expect(page.locator('.ar-content img, .ar-content a')).toHaveCount(0)
		} else {
			await expect(page.locator('.ar-content h2')).toHaveText('高程复核 00002 · 1')
			await expect(page.locator('.ar-content strong').first()).toHaveText('记录')
		}
		await expect(reread).toHaveCount(0)
		if (!reused) {
			await expect(composer).toHaveValue(prompt)
			const recoveredTop = (await composer.boundingBox()).y
			trace.inputY = [pendingTop, recoveredTop]
			assert.ok(Math.abs(recoveredTop - pendingTop) <= 2, 'movement of composer during transcript recovery')
			if (!touch && !asText) {
				await expect(page.locator('.ar-reading-slot')).toBeFocused()
				await page.keyboard.press('Tab')
				await expect(page.locator('.ar-viewport')).toBeFocused()
			}
		}
		assert.equal(trace.apiWrites.filter((v) => v === 'read-receipt').length, 1)
		if (reused) {
			assert.equal(trace.resourceFailures, count)
			assert.equal(
				trace.files.filter((file) => file.path === blocked && file.type === 'script' && file.status === 200)
					.length,
				1,
			)
		}
	} else {
		await activate(button(gate, '重试打开页面'))
		await expect(page).toHaveURL(origin + '/ai')
		await expect(recent).toBeVisible()
	}
	await expect(gate).not.toBeVisible()
	await expect(composer).toBeEditable()
	if (!message || reused) await composer.fill(prompt)
	await shot('chat-recovered')
	await stamp('chat-ready')
	if (fault === 'renderer' || fault === 'format') {
		const restore = button(page, '重试排版')
		const original = page.locator('.ar-content .source')
		const raw = await original.textContent()
		await page.route(asset, fail)
		try {
			await activate(restore)
			await expect(page.getByText('仍无法排版，已保留原文。', { exact: true })).toBeVisible()
			await expect(original).toHaveText(raw)
			await expect(composer).toHaveValue(prompt)
			await shot('source-retained')
		} finally {
			await page.unroute(asset, fail)
		}
		if (fault === 'renderer') {
			if (touch) await activate(restore)
			else await restore.press('Enter')
			await expect(page.locator('.ar-content h2')).toHaveText('高程复核 00002 · 1')
			await expect(page.locator('.ar-content strong').first()).toHaveText('记录')
			await expect(original).toHaveCount(0)
			await expect(composer).toHaveValue(prompt)
			await stamp('format-recovered')
		}
	}
	// Exercise the real context event at the end of the journey. No fabricated
	// navigator.onLine or synthetic online/offline events.
	const reachable = () =>
		page.evaluate(async () => {
			try {
				const response = await fetch('/api/v2/info', {
					cache: 'no-store',
					credentials: 'omit',
					redirect: 'error',
					signal: AbortSignal.timeout(3500),
				})
				return response.ok && typeof (await response.json()).version === 'string'
			} catch {
				return false
			}
		})
	assert.equal(await reachable(), true)
	const reported = await page.evaluate(() => navigator.onLine)
	await context.setOffline(true)
	try {
		assert.equal(await reachable(), false)
		if (reported) await page.waitForFunction(() => !navigator.onLine, undefined, { timeout: 5000 })
		await expect(composer).toHaveValue(prompt)
		await stamp('offline-draft')
	} finally {
		await context.setOffline(false)
	}
	assert.equal(await reachable(), true)
	if (reported) await page.waitForFunction(() => navigator.onLine, undefined, { timeout: 5000 })
	await expect(composer).toHaveValue(prompt)
	await stamp('online-draft')
	assert.equal(trace.apiWrites.filter((v) => v === 'read-receipt').length, message ? 1 : 0)
	await composer.fill('')
}

try {
	await calibrate()
	await page.goto(origin + notePath, { waitUntil: 'domcontentloaded' })
	await page.locator('input[autocomplete=username]:visible').fill(login.username)
	await page.locator('#password').fill(login.password)
	await page.locator('button[type=submit]').click()
	await expect(page).toHaveURL((url) => url.pathname === notePath)
	await expect(article).toBeEditable()
	await stamp('notes')
	const articleText = await appendTail()
	await stamp('segment')
	await commands(articleText)
	if (fullTiming) {
		await page.evaluate(() => {
			if (performance.getEntriesByType('resource').length < 1) throw new Error('Empty timing buffer')
			performance.setResourceTimingBufferSize(1)
		})
	}
	if (fault === 'preview') {
		await recoverPreview(articleText)
		await go('/notes')
		await probeNotebookWidths({ page, width, height: page.viewportSize().height, title, trace })
		await stamp('notebook-widths')
	}
	await go('/automations')
	await expect(page).toHaveURL(origin + '/automations')
	await stamp('automation')
	trace.run = await exerciseRun({ page, origin, planId, touch, evidence })
	await stamp('automation-receipt')
	await recoverChat()
	assert.equal(trace.upstream, 0)
	assert.deepEqual(trace.errors, [])
	assert.deepEqual(trace.unexpected, [])
	assert.equal(trace.apiWrites.filter((v) => v === 'manual-run').length, 2)
	assert.equal(trace.apiWrites.filter((v) => v === 'note-segment').length, 2)
	assert.equal(trace.apiWrites.filter((v) => v === 'other').length, 0)
	writeFileSync(join(evidence, 'journey.json'), JSON.stringify(trace, null, 2) + '\n')
	console.log('PASS one document, one segment, exact note, manual receipt, asset recovery and offline draft')
} catch (error) {
	console.error(
		'stage',
		stage,
		'name',
		error.name,
		'status',
		trace.checkpoints.length,
		'failure',
		error.stack
			?.split('\n')
			.filter((line) => /assistive-(journey|automation)\.mjs/.test(line))
			.join(' '),
	)
	writeFileSync(join(evidence, 'interrupted.json'), JSON.stringify(trace, null, 2) + '\n')
	await shot('interrupted').catch(() => {})
	process.exitCode = 1
} finally {
	await context.close()
	await browser.close()
}
