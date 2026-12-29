import assert from 'node:assert/strict'
import { chromium, firefox, webkit, expect as baseExpect } from '@playwright/test'
import { writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
const {
	LAB_DATABASE,
	LAB_LOGIN,
	ENGINE,
	CHAT_EVIDENCE: out,
	LAB_ORIGIN: base,
	BROWSER_PATH,
	CHAT_OWNER,
	SUITE,
} = process.env
assert.ok(out && LAB_LOGIN)
assert.match(base, /^http:\/\/127\.0\.0\.1:\d+$/)
assert.match(LAB_DATABASE, /^rehearsal_[0-9a-f]{12}_b$/)
const expect = baseExpect.configure({ timeout: 18000 })
// Direct loopback for measured traffic. All other browser destinations reach
// a local rejection-only proxy, which cannot forward any requests.
const denial = SUITE === 'first-read' ? createServer((_req, res) => res.writeHead(403).end()) : undefined
if (denial) {
	denial.on('connect', (_req, socket) => socket.destroy())
	await new Promise((resolve) => denial.listen(0, '127.0.0.1', resolve))
	denial.unref()
}
const browser = await { chromium, firefox, webkit }[ENGINE].launch({
	executablePath: BROWSER_PATH,
	proxy: denial
		? { server: 'http://127.0.0.1:' + denial.address().port, bypass: '127.0.0.1' }
		: undefined,
})
const errors = []
const chat = (i) => '018cf7ac-cee6-798d-9888-' + String(i).padStart(12, '0')
const title = (i) => 'Atlas 断面 ' + String(i).padStart(5, '0')
const code = (i) => String(i).padStart(5, '0')
const round = (n) => Math.round(n * 10) / 10
function stats(samples) {
	const sorted = [...samples].sort((a, b) => a - b)
	const at = (q) => round(sorted[Math.ceil(sorted.length * q) - 1])
	return { n: samples.length, median: at(0.5), p95: at(0.95), max: at(1) }
}
const log = (event, data) => console.log(event, JSON.stringify(data))
const directory = (p) => p.locator('.ar-directory')
const link = (p, id) => directory(p).locator('a[title="' + title(id) + '"]')
const article = (p, index) => p.locator('.ar-viewport article[data-index="' + index + '"]')
const btn = (loc, name) => loc.getByRole('button', { name, exact: true })
async function open(width, direct = false, storageState, observePage) {
	const mobile = width < 500
	const en = mobile && width !== 390
	const height = SUITE === 'first-read' ? { 390: 844, 1366: 900 }[width] : mobile ? 780 : 890
	const p = await browser.newPage({
		locale: en ? 'en-US' : 'zh-CN',
		viewport: { width, height },
		isMobile: mobile && ENGINE !== 'firefox',
		hasTouch: mobile,
		serviceWorkers: 'block',
		storageState,
	})
	p.setDefaultTimeout(18000)
	p.on('pageerror', (err) => {
		const reason = /ResizeObserver loop/.test(err.message) ? 'ResizeObserver loop' : err.name || 'unnamed'
		errors.push(reason)
		log('pageerror', { width, reason })
	})
	if (!denial) {
		await p.route('**/*', (r) => {
			const u = new URL(r.request().url())
			if (u.origin === base) return r.continue()
			errors.push('external')
			return r.abort()
		})
	}
	await p.addInitScript(
		({ uid, en }) => {
			if (en) {
				for (const lang of ['auto', 'zh-CN', 'en'])
					localStorage.setItem('astering.ui.person.' + uid + '.lang.' + lang, 'en')
				for (const theme of ['auto', 'light', 'dark', 'stars'])
					localStorage.setItem('astering.ui.person.' + uid + '.theme.' + theme, 'stars')
			}
			performance.setResourceTimingBufferSize(4000)
			window.longTasks = []
			if (PerformanceObserver.supportedEntryTypes.includes('longtask'))
				new PerformanceObserver((rows) => {
					for (const r of rows.getEntries()) window.longTasks.push([r.startTime, r.duration])
				}).observe({ type: 'longtask' })
		},
		{ uid: CHAT_OWNER, en },
	)
	const counts = { list: 0, detail: 0 }
	p.on('request', (r) => {
		const address = new URL(r.url())
		if (denial && ['http:', 'https:'].includes(address.protocol) && address.origin !== base) {
			errors.push('external')
			log('rejected external request', { width, type: r.resourceType(), scheme: address.protocol })
			return
		}
		const path = address.pathname
		if (path === '/api/v2/ai/conversations') counts.list++
		if (/^\/api\/v2\/ai\/conversations\/[a-f0-9-]+$/.test(path)) counts.detail++
		else if (denial && r.method() === 'GET' && /^\/api\/v2\/ai\/conversations\/[a-f0-9-]+\//.test(path))
			counts.detail++
	})
	p.on('response', (r) => {
		if (r.status() >= 400 && new URL(r.url()).pathname.startsWith('/api/v2/ai/'))
			console.log('response', r.status(), new URL(r.url()).pathname.slice(0, 55))
	})
	if (denial) {
		p.on('requestfailed', (r) => {
			const error = r.failure()?.errorText ?? ''
			if (error !== 'net::ERR_ABORTED')
				log('transport failure', { width, type: r.resourceType(), error })
		})
		p.on('response', (r) => {
			if (r.status() === 401 || r.status() === 403 || r.status() === 429)
				log('authorization response', { width, type: r.request().resourceType(), status: r.status() })
		})
	}
	// The 430px case opens an existing named conversation with no turns.
	const empty = direct && width === 430 && SUITE === 'journey'
	observePage?.(p)
	await p.goto(base + '/ai' + (direct ? '?chat=' + chat(empty ? 6 : 1) : ''))
	if (!storageState) {
		await p.locator('input[autocomplete=username]').fill('mapper')
		await p.locator('#password').fill(LAB_LOGIN)
		await p.locator('button[type=submit]').click()
	}
	if (direct) {
		if (empty) {
			await expect(p.locator('.ar-title')).toContainText(title(6))
			await expect(p.locator('.ar-draft')).toBeVisible()
			await expect(p.locator('.ar-viewport')).toHaveCount(0)
		} else await expect(article(p, 999)).toContainText('第 1000 次近岸观测')
		await p.waitForTimeout(300)
		log('deep', { counts, metrics: empty ? 'empty' : await dims(p), network: await network(p) })
		if (SUITE === 'journey') assert.equal(counts.list, 0)
		await shot(p, 'deep')
	}
	if (mobile) await btn(p, en ? 'Conversation history' : '对话历史').click()
	const records = directory(p)
	await expect(records.locator('header .digits')).toHaveText('9000')
	await expect(records.locator('.ar-entry')).toHaveCount(30)
	assert.equal(counts.detail, direct ? 1 : 0)
	if (!denial) log('home', { width, counts, directory: await network(p) })
	return { p, records, en, counts }
}
async function network(p) {
	return p.evaluate(() =>
		performance
			.getEntriesByType('resource')
			.filter((r) => r.name.includes('/api/v2/ai/conversations'))
			.slice(-2)
			.map((r) => ({ ms: Math.round(r.duration), bytes: r.decodedBodySize })),
	)
}
async function shot(p, label) {
	const before = await p
		.locator('html,.ar-app,.ar-directory,.ar-viewport,.ar-records,.ar-desk')
		.evaluateAll((nodes) => nodes.filter((n) => n.scrollWidth > n.clientWidth + 1).map((n) => n.className))
	await p.screenshot({ path: out + '/' + p.viewportSize().width + '-' + label + '.png' })
	assert.deepEqual(before, [])
}
async function dims(p) {
	return p.locator('.ar-viewport').evaluate((v) => {
		const box = v.getBoundingClientRect()
		const rows = Array.from(v.querySelectorAll('article'))
		const visible = rows.filter(
			(el) => el.getBoundingClientRect().bottom > box.top && el.getBoundingClientRect().top < box.bottom,
		)
		const last = rows.find((n) => n.dataset.index === '999')
		return {
			nodes: document.querySelectorAll('*').length,
			items: rows.length,
			height: box.height,
			overflow: v.scrollWidth - v.clientWidth,
			first: visible[0]?.dataset.index,
			last: visible.at(-1)?.dataset.index,
			gap: last ? Math.round(box.bottom - last.getBoundingClientRect().bottom) : undefined,
		}
	})
}
async function mark(p, event, selector, text = '') {
	await p.evaluate(
		({ event, selector, text }) => {
			window.measured = null
			document.addEventListener(
				event,
				() => {
					const start = performance.now()
					const observe = () => {
						const hit = document.querySelector(selector)
						if (!hit?.textContent.includes(text) || !hit.getClientRects().length) {
							if (performance.now() - start < 60000) requestAnimationFrame(observe)
							return
						}
						const box = hit.getBoundingClientRect()
						const scroll = hit.closest('.ar-viewport')?.getBoundingClientRect()
						if (scroll && (box.bottom <= scroll.top || box.top >= scroll.bottom)) {
							requestAnimationFrame(observe)
							return
						}
						requestAnimationFrame(() => {
							window.measured = performance.now() - start
							const last = performance
								.getEntriesByType('resource')
								.filter(
									(r) =>
										r.name.includes('/api/v2/ai/conversations/') &&
										r.startTime >= start &&
										!r.name.includes('/read'),
								)
								.at(-1)
							if (last)
								(window.transitions ??= []).push(
									[
										last.startTime - start,
										last.responseStart - last.startTime,
										last.responseEnd - last.responseStart,
										performance.now() - last.responseEnd,
									].map((x) => Math.round(x)),
								)
						})
					}
					requestAnimationFrame(observe)
				},
				{ once: true, capture: true },
			)
		},
		{ event, selector, text },
	)
}
async function time(p) {
	await p.waitForFunction(() => window.measured !== null)
	return round(await p.evaluate(() => window.measured))
}
async function observeMounts(p) {
	await p.evaluate(() => {
		window.added = []
		new MutationObserver((records) => {
			for (const r of records)
				for (const n of r.addedNodes)
					if (n instanceof Element && n.matches('.ar-tape article[data-index]'))
						window.added.push(Number(n.dataset.index))
		}).observe(document.body, { childList: true, subtree: true })
	})
}
async function choose(p, i) {
	await mark(p, 'click', '.ar-viewport article[data-index="999"] > .ar-content', code(i))
	await link(p, i).click()
	const elapsed = await time(p)
	await expect(article(p, 999)).toContainText('第 1000 次近岸观测')
	return elapsed
}
async function jump(p, i) {
	await p.locator('.ar-jump .digits').click()
	const field = p.locator('.ar-jump input')
	await field.fill(String(i + 1))
	await mark(p, 'keydown', '.ar-viewport article[data-index="' + i + '"] > .ar-content', '· ' + (i + 1))
	await field.press('Enter')
	return time(p)
}
async function pages(p, n) {
	const input = directory(p).locator('.ar-pages input')
	await input.fill(String(n))
	await mark(p, 'keydown', '.ar-entry:first-child .ar-no', String((n - 1) * 30 + 1))
	await input.press('Enter')
	const ms = await time(p)
	return { ms, focus: await input.evaluate((n) => n === document.activeElement) }
}
async function scroller(p, dx) {
	const times = await p.evaluate(async (dx) => {
		const v = document.querySelector('.ar-viewport')
		const samples = []
		let old = performance.now()
		for (let n = 0; n < 240; n++) {
			const tick = await new Promise((ready) => requestAnimationFrame(ready))
			if (n > 0) samples.push(tick - old)
			old = tick
			v.scrollTop += dx
		}
		return samples
	}, dx)
	return times
}
async function memory(p, cdp, label) {
	await cdp.send('HeapProfiler.collectGarbage')
	await cdp.send('HeapProfiler.collectGarbage')
	const counters = await cdp.send('Memory.getDOMCounters')
	const heap = await cdp.send('Runtime.getHeapUsage')
	const usage = await cdp.send('Performance.getMetrics')
	const result = {
		label,
		heap: round(heap.usedSize / 1048576),
		embed: round(heap.embedderHeapUsedSize / 1048576),
		...counters,
		metrics: await dims(p),
	}
	const wanted = new Set([
		'LayoutDuration',
		'ScriptDuration',
		'TaskDuration',
		'RecalcStyleDuration',
		'LayoutCount',
		'RecalcStyleCount',
	])
	for (const m of usage.metrics)
		if (wanted.has(m.name))
			result[m.name] = m.name.endsWith('Duration') ? Math.round(m.value * 1000) : m.value
	log('memory', result)
	return result
}
async function load() {
	const { p, records, counts } = await open(1440)
	log('engine', { browser: browser.version(), viewport: p.viewportSize() })
	const cdp = await p.context().newCDPSession(p)
	await cdp.send('Performance.enable')
	await btn(records, '全部').click()
	await expect(records.locator('header .digits')).toHaveText('10000')
	await observeMounts(p)
	const browse = []
	for (let i = 0; i < 30; i++) browse.push(await pages(p, 334 - i * 9))
	log('browse', { ms: stats(browse.map((r) => r.ms)), focused: browse.filter((r) => r.focus).length, counts })
	await btn(records, '近期').click()
	await expect(records.locator('header .digits')).toHaveText('9000')
	log('start', await choose(p, 1))
	const snapshots = []
	snapshots.push(await memory(p, cdp, 0))
	const motion = []
	await cdp.send('Profiler.enable')
	await cdp.send('Profiler.setSamplingInterval', { interval: 1500 })
	await cdp.send('Profiler.start')
	for (const dx of [-360, 360, -360]) motion.push(await scroller(p, dx))
	const { profile } = await cdp.send('Profiler.stop')
	await cdp.send('Profiler.disable')
	const active = profile.nodes
		.map((n) => [n.callFrame.functionName, n.hitCount])
		.filter(([k, n]) => n && k !== '(idle)')
		.sort((a, b) => b[1] - a[1])
	log('motion', {
		frames: motion.map((a) => ({ ...stats(a), over50: a.filter((t) => t > 50).length })),
		samples: profile.samples.length,
		hot: active.slice(0, 14),
	})
	writeFileSync(out + '/scroll.cpuprofile', JSON.stringify(profile))
	snapshots.push(await memory(p, cdp, 'scrolled'))
	const jumps = []
	for (let i = 1; i <= 50; i++) jumps.push(await jump(p, (i * 183) % 1000))
	log('jump', stats(jumps))
	snapshots.push(await memory(p, cdp, 'jumped'))
	await p.evaluate(() => {
		window.added.length = 0
		window.transitions = []
		window.longTasks = []
	})
	const opened = []
	for (let i = 1; i <= 100; i++) {
		opened.push(await choose(p, 1 + (i % 4)))
		if (i % 20 === 0) {
			snapshots.push(await memory(p, cdp, i))
			log('progress', { count: i, opened: stats(opened), requests: counts })
		}
	}
	const net = await p.evaluate(() => {
		const rows = performance
			.getEntriesByType('resource')
			.filter((r) => r.name.includes('/api/v2/ai/conversations'))
		const details = rows.filter((r) => r.name.includes('/conversations/') && !r.name.includes('/read'))
		return {
			list: rows.filter((r) => !r.name.includes('/conversations/')).map((r) => r.duration),
			details: details.map((r) => r.duration),
			decoded: details.map((r) => r.decodedBodySize),
			longTasks: window.longTasks.map(([, d]) => d),
		}
	})
	const transitions = await p.evaluate(() => window.transitions)
	log(
		'pipeline',
		[0, 1, 2, 3].map((i) => stats(transitions.map((m) => m[i]))),
	)
	const inserted = await p.evaluate(() => ({
		first: window.added.filter((n) => n < 5).length,
		all: window.added.length,
	}))
	log('inserted', inserted)
	assert.equal(opened.length, 100)
	assert.equal(counts.detail, 101)
	assert.equal(transitions.length, 100)
	for (const point of snapshots) {
		assert.ok(point.metrics.items > 0 && point.metrics.items < 18)
		assert.equal(point.metrics.overflow, 0)
	}
	assert.equal(Math.abs(snapshots.at(-1).metrics.gap), 0)
	const report = { net, motion, jumps, browse, snapshots, opened, transitions, inserted }
	writeFileSync(out + '/metrics.json', JSON.stringify(report))
	log('timing', {
		lists: stats(net.list),
		details: stats(net.details),
		payload: stats(net.decoded),
		long: net.longTasks.length && stats(net.longTasks),
	})
	await cdp.detach()
	await p.close()
}
async function weak() {
	const { p, records, counts } = await open(390)
	p.setDefaultTimeout(60000)
	const cdp = await p.context().newCDPSession(p)
	await cdp.send('Network.enable')
	const shape = (slow) =>
		cdp.send('Network.emulateNetworkConditions', {
			offline: false,
			latency: slow ? 180 : 0,
			downloadThroughput: slow ? 768000 / 8 : -1,
			uploadThroughput: slow ? 768000 / 8 : -1,
		})
	await shape(true)
	await btn(records, '全部').click()
	await expect(records.locator('header .digits')).toHaveText('10000')
	const browse = []
	for (const n of [334, 121, 254, 59, 126]) browse.push(await pages(p, n))
	assert.ok(browse.every((r) => r.focus))
	await btn(records, '近期').click()
	await expect(link(p, 1)).toBeVisible()
	log('slow-directory', { browse, counts })
	// Switch during a large read. No response substitution or OS shaping.
	const path = '/api/v2/ai/conversations/' + chat(1)
	let aborted = false
	p.on('requestfailed', (r) => {
		if (new URL(r.url()).pathname === path) aborted = true
	})
	const started = p.waitForRequest((r) => new URL(r.url()).pathname === path)
	await mark(p, 'click', '.ar-desk .stage', '正在读取这段对话')
	await link(p, 1).click()
	await started
	const loading = await time(p)
	await shot(p, 'loading')
	await btn(p, '对话历史').click()
	await expect(link(p, 2)).toBeVisible()
	const opened = await choose(p, 2)
	await expect(p.locator('.ar-title')).toContainText(title(2))
	await shot(p, 'slow-ready')
	const result = await p.evaluate(() => ({
		net: performance
			.getEntriesByType('resource')
			.filter((r) => r.name.includes('/api/v2/ai/conversations/'))
			.map((r) => ({
				ms: Math.round(r.duration),
				decoded: r.decodedBodySize,
				wire: r.encodedBodySize,
			})),
		transitions: window.transitions,
	}))
	log('slow-history', { loading, opened, aborted, result, counts, metrics: await dims(p) })
	assert.equal(counts.detail, 2)
	assert.ok(aborted, 'previous reader request not cancelled')
	await shape(false)
	await cdp.send('Emulation.setCPUThrottlingRate', { rate: 4 })
	await p.evaluate(() => {
		window.longTasks = []
	})
	const jumps = []
	for (let i = 1; i <= 16; i++) jumps.push(await jump(p, (i * 183) % 1000))
	const frames = await scroller(p, -360)
	const longTasks = await p.evaluate(() => window.longTasks.map(([, d]) => d))
	const final = await dims(p)
	log('cpu4', {
		jump: stats(jumps),
		frames: stats(frames),
		over50: frames.filter((t) => t > 50).length,
		long: longTasks.length && stats(longTasks),
		final,
	})
	assert.ok(final.items > 0 && final.items < 18 && !final.overflow)
	await cdp.send('Emulation.setCPUThrottlingRate', { rate: 1 })
	await cdp.detach()
	writeFileSync(
		out + '/weak.json',
		JSON.stringify({ browse, loading, opened, aborted, result, counts, jumps, frames, longTasks, final }),
	)
	await p.close()
}
async function journey(width) {
	const mobile = width < 500
	const { p, records, counts, en: english } = await open(width, mobile)
	const b = (cn, en) => btn(records, english ? en : cn)
	const amount = async (total) => expect(records.locator('header .digits')).toHaveText(String(total))
	await b('全部', 'All').click()
	await amount(10000)
	const turn = await pages(p, 334)
	log('page334', turn)
	if (SUITE === 'journey') assert.equal(turn.focus, true)
	await expect(records.locator('.ar-entry')).toHaveCount(10)
	await shot(p, 'last-page')
	if (SUITE === 'journey') {
		const previous = b('上一页', 'Previous page'),
			next = b('下一页', 'Next page')
		await expect(next).toBeDisabled()
		await previous.focus()
		await previous.press('Enter')
		await expect(records.locator('.ar-entry')).toHaveCount(30)
		await expect(previous).toBeFocused()
		await next.focus()
		await next.press('Enter')
		await expect(records.locator('.ar-entry')).toHaveCount(10)
		await expect(next).toBeFocused()
		await expect(next).toBeDisabled()
	}
	await b('已归档', 'Archived').click()
	await amount(1000)
	const q = records.locator('.ar-search input')
	await b('近期', 'Recent').click()
	await amount(9000)
	await q.fill('北岸沉降证据')
	await amount(1)
	await expect(link(p, 1)).toBeVisible()
	await shot(p, 'matched')
	await q.fill('')
	await amount(9000)
	if (SUITE === 'journey') {
		await p.route(
			(u) => u.pathname === '/api/v2/ai/conversations' && u.searchParams.get('q') === '00003',
			(r) => r.fulfill({ status: 503, contentType: 'application/json', body: '{}' }),
			{ times: 1 },
		)
		await q.fill('00003')
		await b('重试', 'Retry').waitFor()
		await expect(q).toHaveValue('00003')
		await expect(records.locator('.ar-entry')).toHaveCount(0)
		await shot(p, 'retry')
		await b('重试', 'Retry').click()
		await expect(link(p, 3)).toBeVisible()
		await expect(q).toBeFocused()
		await q.fill('')
		await amount(9000)
	}
	// Read only the two canaries in the page. A large response may already
	// have left the DevTools body buffer when the last turn becomes visible.
	await p.evaluate(
		(path) => {
			const request = window.fetch
			window.fetch = async (...args) => {
				const response = await request(...args)
				if (new URL(response.url).pathname === path) {
					window.fetch = request
					window.canaries = response
						.clone()
						.text()
						.then((text) => [
							text.includes('fixture-preview-prompts'),
							text.includes('fixture-private-context'),
						])
				}
				return response
			}
		},
		'/api/v2/ai/conversations/' + chat(2),
	)
	await observeMounts(p)
	const samples = []
	for (let i = 0; i < (mobile ? 1 : 5); i++) samples.push(await choose(p, 2 + (i % 3)))
	const added = await p.evaluate(() => window.added)
	log('open', { samples, added, timing: await p.evaluate(() => window.transitions), counts })
	if (SUITE === 'journey') assert.ok(!added.includes(0), 'transcript mounted first turn before latest reply')
	assert.deepEqual(await p.evaluate(() => window.canaries), [true, false])
	await p.waitForTimeout(250)
	const ready = await dims(p)
	log('ready', ready)
	assert.ok(ready.items < 18 && ready.overflow === 0 && Math.abs(ready.gap) < 5)
	await shot(p, 'long')
	for (const pos of [0, 500, 745, 999]) {
		const ms = await jump(p, pos)
		await p.waitForTimeout(150)
		const metrics = await dims(p)
		assert.ok(+metrics.first <= pos && +metrics.last >= pos && metrics.overflow === 0 && metrics.items < 18)
		if (pos === 500) await shot(p, 'middle')
		log('jump', { pos, ms, metrics })
	}
	await expect(p.locator('.ar-waiting')).toContainText(english ? 'turn limit' : '轮数上限')
	await btn(p.locator('.ar-waiting'), english ? 'New chat' : '新建对话').click()
	const modal = p.locator('dialog[open]')
	const name = modal.locator('input[type="text"]')
	await name.fill('保留输入')
	const denied = p.waitForResponse(
		(r) => r.request().method() === 'POST' && new URL(r.url()).pathname === '/api/v2/ai/conversations',
	)
	await btn(modal, english ? 'Create' : '创建').click()
	assert.equal((await denied).status(), 400)
	await expect(modal.getByRole('alert')).toContainText(english ? 'conversation limit' : '会话上限')
	await expect(name).toHaveValue('保留输入')
	await shot(p, 'limit')
	await p.keyboard.press('Escape')
	await expect(modal).toHaveCount(0)
	await expect(article(p, 999)).toContainText('第 1000 次近岸观测')
	if (mobile) await btn(p, english ? 'Conversation history' : '对话历史').click()
	await link(p, 5).click()
	await expect(article(p, 0)).toContainText('站点 00005 · 第 1 次近岸观测')
	await expect(p.locator('.ar-viewport article')).toHaveCount(1)
	await expect(p.locator('.ar-jump')).toHaveCount(0)
	assert.equal((await dims(p)).first, '0')
	await shot(p, 'single')
	await p.close()
}
try {
	if (SUITE === 'load') await load()
	else if (SUITE === 'weak') await weak()
	else if (SUITE === 'first-read') {
		const { firstRead } = await import('../tools/rewrite/conversation-scale/first-read.mjs')
		await firstRead({ browser, expect, open, link, btn, chat, title, code, dims, stats, round, out, base, log })
	} else {
		await journey(320)
		await journey(390)
		await journey(430)
		await journey(1440)
	}
	assert.deepEqual(errors, [])
} catch (e) {
	console.error(e.message.replaceAll(LAB_LOGIN, '[masked]').slice(0, 420))
	process.exitCode = 1
} finally {
	await browser.close()
	denial?.close()
}
