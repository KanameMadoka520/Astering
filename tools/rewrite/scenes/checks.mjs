import assert from 'node:assert/strict'
import { chromium, firefox, webkit, expect as baseExpect } from '@playwright/test'
const {
	LAB_DATABASE,
	LAB_LOGIN,
	ENGINE,
	SUITE,
	SCENE_EVIDENCE: out,
	LAB_ORIGIN: base,
	BROWSER_PATH,
} = process.env
assert.ok(out && LAB_LOGIN && /^http:\/\/127\.0\.0\.1:\d+$/.test(base))
assert.match(LAB_DATABASE, /^rehearsal_[0-9a-f]{12}_b$/)
const expect = baseExpect.configure({ timeout: 12500 })
const login = { username: 'mapper', password: LAB_LOGIN }
let token
async function api(path, body) {
	const res = await fetch(base + '/api/v2' + path, {
		method: body ? 'POST' : 'GET',
		redirect: 'error',
		headers: { 'content-type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}) },
		body: body && JSON.stringify(body),
	})
	assert.ok(res.ok, path + ' returned ' + res.status)
	return res.json()
}
token = (await api('/login', login)).token
const { id } = await api('/user')
for (const title of [
	'沿岸环境观测',
	'Review northern infrastructure and equipment inventory',
	'赤沙站观测记录',
]) {
	const project = await api('/projects', { title, is_favorite: true })
	await api('/projects/' + project.id + '/tasks', { title: '示例工作 · ' + title })
}
const space = await api('/compass/spaces', { title: '夜航观测', theme: 'aurora', motto: '依山临海' })
const key = '/compass/spaces/' + space.id
const principleTitle = 'Harbor observation notebook · 北岸设备和长时观测记录'
for (const kind of ['principle', 'note', 'memory'])
	await api(key + '/entries', {
		title: kind === 'principle' ? principleTitle : kind,
		kind,
		theme: 'inherit',
		state: 'active',
		content: '<p>合成记录</p>',
	})
const browser = await { chromium, firefox, webkit }[ENGINE].launch({
	executablePath: BROWSER_PATH,
	args: ENGINE === 'chromium' ? ['--enable-unsafe-swiftshader'] : [],
})
console.log(ENGINE, browser.version(), SUITE)
const errors = []
const shots = async (p, name) => {
	await p.evaluate(() => document.fonts.ready)
	await p.screenshot({ path: out + '/' + name + '.png' })
}
const btn = (p, name) => p.getByRole('button', { name, exact: true })
const map = (p) => p.locator('[data-terrain]')
const live = (p) => p.locator('[data-terrain="3d"] canvas')
const stars = (p) => p.locator('.instrument')
const orbit = (p) => stars(p).locator('canvas.ready')
const atlas = (p) => p.locator('.poster .launch')
async function read(p) {
	return p.evaluate(() => ({
		...window.metric,
		w: document.querySelector('canvas')?.width,
		state: document.querySelector('[data-terrain]')?.dataset.terrain,
		ready: !!document.querySelector('canvas.ready'),
		focus: document.activeElement?.getAttribute('aria-label'),
	}))
}
async function open({
	width = 1366,
	height = 820,
	quality = 'auto',
	scene = 'coast',
	en = false,
	reduced = false,
	connection = '4g',
	block = false,
	compass = false,
} = {}) {
	const p = await browser.newPage({
		viewport: { width, height },
		locale: en ? 'en-US' : 'zh-CN',
		hasTouch: width < 600,
		isMobile: width < 600 && ENGINE !== 'firefox',
		serviceWorkers: 'block',
		reducedMotion: reduced ? 'reduce' : 'no-preference',
		deviceScaleFactor: width < 600 ? 2 : 1,
	})
	p.setDefaultTimeout(15000)
	p.on('pageerror', (e) => errors.push(e.name))
	p.on('response', (r) => {
		if (r.status() >= 400 && new URL(r.url()).pathname.startsWith('/assets/'))
			console.log('asset status', r.status(), new URL(r.url()).pathname)
	})
	await p.route('**/*', (route) => {
		const url = new URL(route.request().url())
		if (url.origin === base) return route.continue()
		errors.push('external')
		return route.abort()
	})
	await p.addInitScript(
		({ id, quality, scene, en, connection, block, trace, share }) => {
			const qualityKey = 'astering.ui.terrain.' + id + '.quality'
			if (quality !== null && localStorage.getItem(qualityKey) === null)
				localStorage.setItem(qualityKey, quality)
			localStorage.setItem('astering.ui.terrain.' + id + '.site', scene)
			if (en) {
				for (const lang of ['auto', 'en', 'zh-CN'])
					localStorage.setItem('astering.ui.person.' + id + '.lang.' + lang, 'en')
				for (const theme of ['auto', 'light', 'dark', 'stars'])
					localStorage.setItem('astering.ui.person.' + id + '.theme.' + theme, 'stars')
			}
			const net = Object.assign(new EventTarget(), { effectiveType: connection, saveData: false })
			Object.defineProperty(navigator, 'connection', { value: net })
			Object.defineProperty(navigator, 'hardwareConcurrency', { value: 8 })
			Object.defineProperty(navigator, 'deviceMemory', { value: 8 })
			window.metric = { workers: 0, finished: 0, draws: 0, contexts: 0, lost: 0, buffers: 0, programs: 0 }
			const m = window.metric
			if (trace) {
				window.sceneFrames = []
				document.addEventListener(
					'click',
					() => {
						window.sceneStart = performance.now()
						window.sceneFrames.length = 0
					},
					true,
				)
			}
			window.Worker = class extends Worker {
				constructor(...args) {
					super(...args)
					m.workers++
					this.addEventListener('message', (e) => {
						if (e.data?.shadow) window.mesh = new WeakRef(e.data.shadow)
					})
				}
				terminate() {
					m.finished++
					super.terminate()
				}
			}
			const native = HTMLCanvasElement.prototype.getContext
			const seen = new WeakSet()
			window.blockGL = block
			HTMLCanvasElement.prototype.getContext = function (name, ...args) {
				if (name === 'webgl2' && window.blockGL) return null
				const gl = native.call(this, name, ...args)
				if (name === 'webgl2' && gl && !seen.has(gl)) {
					m.contexts++
					seen.add(gl)
					this.addEventListener('webglcontextlost', () => m.lost++)
				}
				return gl
			}
			if (typeof WebGL2RenderingContext !== 'undefined') {
				for (const [name, key, delta] of [
					['clear', 'draws', 1],
					['createBuffer', 'buffers', 1],
					['deleteBuffer', 'buffers', -1],
					['createProgram', 'programs', 1],
					['deleteProgram', 'programs', -1],
				]) {
					const proto = WebGL2RenderingContext.prototype,
						native = proto[name]
					proto[name] = function (...args) {
						m[key] += delta
						if (trace && key === 'draws' && window.sceneStart && window.sceneFrames.length < 60)
							window.sceneFrames.push(Math.round(performance.now() - window.sceneStart))
						return native.apply(this, args)
					}
				}
			}
			if (share) {
				const raf = window.requestAnimationFrame
				window.requestAnimationFrame = (callback) =>
					raf.call(window, (t) => {
						const before = m.draws
						callback(t)
						if (m.draws === before || !window.paintScene) return
						const canvas = document.querySelector(window.paintScene)
						const gl = canvas?.getContext('webgl2')
						if (!gl || canvas.width <= 1) return
						const width = gl.drawingBufferWidth
						const height = gl.drawingBufferHeight
						const rgba = new Uint8Array(width * height * 4)
						gl.readPixels(0, 0, width, height, gl.RGBA, gl.UNSIGNED_BYTE, rgba)
						let lit = 0
						let signature = 1
						for (let at = 0; at < rgba.length; at += 4 * 13) {
							if (rgba[at + 3] && (rgba[at] || rgba[at + 1] || rgba[at + 2])) lit++
							for (let channel = 0; channel < 4; channel++)
								signature = (Math.imul(signature, 31) + rgba[at + channel]) | 0
						}
						window.scenePaint = { width, height, lit, signature }
						window.paintScene = ''
					})
			}
		},
		{
			id,
			quality,
			scene,
			en,
			connection,
			block,
			trace: SUITE === 'function' || SUITE === 'stress',
			share: SUITE === 'share',
		},
	)
	await p.goto(base + (compass ? key : '/'))
	await p.locator('input[autocomplete=username]').fill(login.username)
	await p.locator('#password').fill(login.password)
	await p.locator('button[type=submit]').click()
	if (compass) await atlas(p).waitFor()
	else {
		if (width <= 430 && height <= 700) {
			const expand = btn(p, en ? 'Show project map' : '展开项目地图')
			await expect(expand).toHaveAttribute('aria-expanded', 'false')
			await expand.click()
		}
		await p.locator('[data-station-index="2"]').waitFor()
	}
	return p
}
async function network(p, effectiveType) {
	await p.evaluate((t) => {
		navigator.connection.effectiveType = t
		navigator.connection.dispatchEvent(new Event('change'))
	}, effectiveType)
}
async function expand(p) {
	await atlas(p).click()
	await stars(p).waitFor()
	await stars(p).evaluate((node) => node.scrollIntoView({ block: 'center' }))
}
async function setHidden(p, hidden) {
	await p.evaluate((value) => {
		if (value)
			Object.defineProperty(document, 'hidden', {
				value: true,
				configurable: true,
			})
		else delete document.hidden
		document.dispatchEvent(new Event('visibilitychange'))
	}, hidden)
}
async function report(p, name) {
	await p.waitForTimeout(380)
	console.log(name, JSON.stringify(await read(p)))
	await shots(p, name)
}
async function probe() {
	const p = await open()
	await live(p).waitFor()
	await report(p, 'coast')
	await btn(p, '项目列表').click()
	await report(p, 'list')
	await btn(p, '返回地图').click()
	await live(p).waitFor()
	await report(p, 'return')
	await network(p, '2g')
	await report(p, 'weak')
	await network(p, '4g')
	await p.goto(base + key)
	await expand(p)
	await orbit(p).waitFor()
	await report(p, 'atlas')
	await p.emulateMedia({ reducedMotion: 'reduce' })
	await report(p, 'reduce')
	await p.close()
	const q = await open({ quality: 'fine', block: true })
	await btn(q, '打开三维地图').waitFor()
	await report(q, 'gl-disabled')
	const cdp = await q.context().newCDPSession(q)
	await q.waitForTimeout(5300)
	await cdp.send('HeapProfiler.collectGarbage')
	console.log(
		'Retained geometry after unavailable GL and five seconds',
		await q.evaluate(() => !!window.mesh?.deref()),
	)
	await q.close()
}
async function stress() {
	for (const compass of [false, true]) {
		const p = await open({ width: 1024, height: 740, quality: 'eco', compass })
		const name = compass ? 'atlas' : 'terrain'
		const ready = compass ? orbit(p) : live(p)
		await p.addStyleTag({
			content:
				'.instrument .scope,.desk .map {height:245px!important; min-height:245px!important;width:460px!important;align-self:start}',
		})
		const cdp = await p.context().newCDPSession(p)
		let warmContexts
		const sample = async (n) => {
			await p.waitForTimeout(100)
			await cdp.send('HeapProfiler.collectGarbage')
			const { nodes, jsEventListeners } = await cdp.send('Memory.getDOMCounters')
			const { usedSize, backingStorageSize } = await cdp.send('Runtime.getHeapUsage')
			const state = await read(p)
			console.log(
				name,
				n,
				JSON.stringify({ ...state, nodes, jsEventListeners, usedSize, backingStorageSize }),
			)
			assert.equal(state.workers, state.finished)
			assert.equal(state.contexts - state.lost, n === 'released' ? 0 : 1)
			if (n === 0) warmContexts = state.contexts
			assert.equal(state.contexts, warmContexts)
			return { nodes, jsEventListeners, usedSize, backingStorageSize }
		}
		if (compass) await expand(p)
		await ready.waitFor()
		await report(p, 'stress-' + name)
		const hide = compass ? atlas(p) : btn(p, '项目列表')
		const show = compass ? atlas(p) : btn(p, '返回地图')
		const close = async () => {
			await hide.click()
			await (compass ? stars(p) : live(p)).waitFor({ state: 'detached' })
			const { buffers, programs } = await read(p)
			assert.equal(buffers, 0)
			assert.equal(programs, 0)
		}
		await close()
		const timings = []
		const firstDraws = []
		let baseline
		for (let i = -5; i < 100; i++) {
			if (i === 0) baseline = await sample(i)
			const start = performance.now()
			await show.click()
			await ready.waitFor()
			if (i >= 0) timings.push(performance.now() - start)
			if (i >= 0) {
				// Separate the browser's own click-to-first-clear interval from
				// Playwright's actionability and visibility polling overhead.
				const first = await p.evaluate(() => window.sceneFrames[0])
				assert.ok(Number.isFinite(first) && first >= 0)
				firstDraws.push(first)
			}
			await close()
			if (i >= 0 && (i + 1) % 25 === 0) await sample(i + 1)
		}
		await p.waitForTimeout(5400)
		const end = await sample('released')
		timings.sort((a, b) => a - b)
		firstDraws.sort((a, b) => a - b)
		console.log(name, 'DOM click to first WebGL clear, ms', { p50: firstDraws[49], p95: firstDraws[94] })
		console.log(name, 'click to ready including Playwright, ms', { p50: timings[49], p95: timings[94] })
		console.log(
			name,
			'final minus warm',
			Object.fromEntries(Object.keys(end).map((k) => [k, end[k] - baseline[k]])),
		)
		assert.equal(await p.evaluate(() => !!window.mesh?.deref()), false)
		assert.equal(p.workers().length, 0)
		await p.close()
	}
}

const screen = async (p, tag) => {
	const overflow = await p.evaluate(() =>
		Array.from(document.querySelectorAll('body,.desk,.instrument,.selectors,.scope,.cs,.tools'))
			.filter((e) => e.scrollWidth - e.clientWidth > 1)
			.map((e) => [e.className, e.scrollWidth - e.clientWidth]),
	)
	await shots(p, tag)
	assert.deepEqual(overflow, [])
}
const graphicsBundle = /\/(?:engine-|orrery-|webgl-|three[.-]|terrain\.worker)/
const noEngine = async (p) => {
	const paths = await p.evaluate(() =>
		performance.getEntriesByType('resource').map((e) => new URL(e.name).pathname),
	)
	assert.deepEqual(
		paths.filter((path) => graphicsBundle.test(path)),
		[],
	)
	const { workers, contexts } = await read(p)
	assert.equal(workers, 0)
	assert.equal(contexts, 0)
}

async function targetInViewport(p, target) {
	await p.evaluate(() => document.fonts.ready)
	const point = await target.evaluate((button) => {
		const { left, top, right, bottom, width, height } = button.getBoundingClientRect()
		const viewport = window.visualViewport
		const x = (left + right) / 2,
			y = (top + bottom) / 2
		return {
			x,
			y,
			width,
			height,
			inView:
				left >= viewport.offsetLeft &&
				top >= viewport.offsetTop &&
				right <= viewport.offsetLeft + viewport.width &&
				bottom <= viewport.offsetTop + viewport.height,
			hits: [top + 2, y, bottom - 2].every((row) => button.contains(document.elementFromPoint(x, row))),
		}
	})
	assert.ok(point.inView && point.hits && point.width >= 44 && point.height >= 44, JSON.stringify(point))
	return point
}

async function onDemand() {
	for (const en of [true, false]) {
		const p = await open({
			width: 320,
			height: 640,
			en,
			compass: !en,
			quality: en ? 'static' : null,
		})
		const requests = []
		p.on('request', (request) => {
			const path = new URL(request.url()).pathname
			if (graphicsBundle.test(path)) requests.push(path)
		})
		if (en) {
			await btn(p, 'Map settings').click()
			const settings = p.getByRole('dialog', { name: 'Map settings' })
			await settings.getByLabel('Quality').selectOption({ label: '3D on demand' })
			await btn(settings, 'Done').click()
			await expect
				.poll(() => p.evaluate((id) => localStorage.getItem('astering.ui.terrain.' + id + '.quality'), id))
				.toBe('preview')
			await p.goto(base + key)
		}
		const ui = (scope, cn, english) => btn(scope, en ? english : cn)
		const lens = stars(p)
		const enable = ui(lens, '打开三维星图仪', 'Enable 3D')
		const select = lens.locator('.selectors button').first()
		const entry = ui(lens, '阅读全文', 'Read entry')
		const back = ui(p.locator('.cs-head'), '书库', 'Library')
		await ui(p, '星图仪', 'Open atlas').tap()
		await expect(enable).toBeVisible()
		await expect(lens.locator('.still')).toBeVisible()
		await lens.locator('.still button').first().tap()
		await expect(select).toHaveAttribute('aria-pressed', 'true')
		await expect(lens.locator('.preview strong')).toHaveText(principleTitle)
		await expect(entry).toHaveAccessibleDescription(principleTitle)
		await expect(lens.locator('.jump')).toHaveCount(0)
		const filtered = p.url()
		const point = await targetInViewport(p, entry)
		await screen(p, en ? '320-on-demand-en' : '320-on-demand-zh')
		await noEngine(p)
		assert.deepEqual(requests, [])
		await p.touchscreen.tap(point.x, point.y)
		const article = p.locator('[data-print-entry]')
		await expect(article).toContainText(principleTitle)
		await expect(article).toContainText('合成记录')
		await back.press('Enter')
		await expect(p).toHaveURL(filtered)
		await expect(select).toHaveAttribute('aria-pressed', 'true')
		await expect(entry).toBeFocused()
		await targetInViewport(p, entry)
		await expect(enable).toBeVisible()
		await noEngine(p)
		assert.deepEqual(requests, [])
		await enable.press('Enter')
		await orbit(p)
			.or(lens.getByText(en ? '3D unavailable' : '三维不可用', { exact: true }))
			.first()
			.waitFor()
		assert.ok(
			requests.some((path) => /\/orrery-/.test(path)),
			'Explicit activation should load the instrument',
		)
		if (ENGINE === 'chromium') await expect(orbit(p)).toHaveCount(1)
		if (await orbit(p).count()) {
			const plane = ui(lens, '切换到平面', 'Use flat projection')
			await expect(plane).toBeFocused()
			await ui(lens, '拆解', 'Explode').press('Enter')
			await entry.press('Enter')
			await expect(article).toContainText(principleTitle)
			await back.press('Enter')
			await expect(p).toHaveURL(filtered)
			await expect(entry).toBeFocused()
			await expect(ui(lens, '合拢', 'Assemble')).toHaveAttribute('aria-pressed', 'true')
			await plane.press('Enter')
			await expect(enable).toBeFocused()
			await expect(orbit(p)).toHaveCount(0)
		}
		await atlas(p).tap()
		await expect(lens).toHaveCount(0)
		await atlas(p).tap()
		await expect(enable).toBeVisible()
		await expect(orbit(p)).toHaveCount(0)
		console.log('320 on-demand', en ? 'en' : 'zh-CN', JSON.stringify(point))
		await p.close()
	}
}

async function verify() {
	const themes = [
		{ width: 1366, height: 850, quality: 'auto', scene: 'coast' },
		{ width: 320, height: 640, quality: 'auto', scene: 'red', en: true },
		{ width: 390, height: 844, quality: 'fine', scene: 'snow' },
		{ width: 768, height: 960, quality: 'standard', scene: 'snow' },
		{ width: 430, height: 860, quality: 'eco', scene: 'red' },
	]
	const idle = async (p) => {
		await p.waitForTimeout(700)
		const before = await read(p)
		await p.waitForTimeout(600)
		console.log(
			'buffer width and clear times after click (ms)',
			before.w,
			JSON.stringify(await p.evaluate(() => window.sceneFrames)),
		)
		assert.equal((await read(p)).draws, before.draws)
	}
	for (const seed of themes) {
		const p = await open(seed)
		const { width, en } = seed
		const ui = (cn, english) => btn(p, en ? english : cn)
		if (en) await expect(p.locator('html')).toHaveAttribute('data-tone', 'stars')
		const fallback = ui('打开三维地图', 'Enable 3D')
		await live(p).or(fallback).first().waitFor()
		const gl = await live(p).count()
		if (ENGINE === 'chromium') assert.equal(gl, 1)
		const initial = await read(p)
		console.log(width, seed.quality, 'map', JSON.stringify(initial))
		await screen(p, width + '-terrain')
		const station = p.locator('[data-station-index="0"]')
		await station.press('ArrowRight')
		await expect(p.locator('[data-station-index="1"]')).toBeFocused()
		await expect(p.locator('.desk .summary a')).toContainText('示例工作')
		if (gl) {
			const box = await live(p).boundingBox()
			const cap = width < 600 ? 1.15 : 1.5
			assert.ok(initial.w <= box.width * cap + 1)
			await ui('俯视', 'Overhead').click()
			await idle(p)
			await screen(p, width + '-overhead')
			await ui('归位', 'Reset view').click()
			if (width === 1366) {
				await idle(p)
				const x = box.x + box.width * 0.5,
					y = box.y + box.height * 0.52
				const original = await station.boundingBox()
				await p.mouse.move(x, y)
				await p.mouse.down()
				await p.mouse.move(x + box.width * 0.25, y + 12, { steps: 10 })
				await p.mouse.up()
				await idle(p)
				assert.ok(Math.abs((await station.boundingBox()).x - original.x) > 2)
				await screen(p, 'rotated')
				await network(p, '2g')
				await expect(map(p)).toHaveAttribute('data-terrain', 'static')
				assert.equal((await read(p)).buffers, 0)
				await network(p, '4g')
				await live(p).waitFor()
				await setHidden(p, true)
				await expect(map(p)).toHaveAttribute('data-terrain', 'static')
				await idle(p)
				await setHidden(p, false)
				await live(p).waitFor()
				const shifted = await p.addStyleTag({ content: '.desk .map{transform:translateY(200vh)}' })
				await expect(map(p)).toHaveAttribute('data-terrain', 'static')
				await shifted.evaluate((e) => e.remove())
				await live(p).waitFor()
				await p.emulateMedia({ reducedMotion: 'reduce' })
				await expect(map(p)).toHaveAttribute('data-terrain', 'static')
				await fallback.click()
				await live(p).waitFor()
				await idle(p)
				const calls = (await read(p)).draws
				await ui('俯视', 'Overhead').click()
				await idle(p)
				assert.equal((await read(p)).draws, calls + 1)
				await p.emulateMedia({ reducedMotion: 'no-preference' })
			}
		}
		await ui('项目列表', 'Project list').press('Enter')
		await expect(ui('返回地图', 'Back to map')).toBeFocused()
		await screen(p, width + '-list')
		await ui('返回地图', 'Back to map').press('Enter')
		await expect(ui('项目列表', 'Project list')).toBeFocused()
		if (gl) await live(p).waitFor()
		if (width === 1366 || width === 320) {
			await p.goto(base + key)
			await expand(p)
			const enable = ui('打开三维星图仪', 'Enable 3D')
			await orbit(p).or(enable).first().waitFor()
			const available = await orbit(p).count()
			if (ENGINE === 'chromium') assert.equal(available, 1)
			console.log(width, 'atlas', JSON.stringify(await read(p)))
			await stars(p).locator('.selectors button').first().click()
			await expect(p.locator('[data-entry]')).toHaveCount(1)
			await expect(p.getByRole('region', { name: en ? 'Orrery' : '星图仪' })).toBeVisible()
			if (available) {
				await orbit(p).evaluate((canvas) => {
					const box = canvas.getBoundingClientRect()
					const parent = canvas.parentElement.getBoundingClientRect()
					if (
						box.width < 1 ||
						box.height < 1 ||
						['top', 'left', 'width', 'height'].some((key) => Math.abs(box[key] - parent[key]) > 1)
					)
						throw new Error('The rendered globe no longer matches the pointer surface')
				})
			}
			if (width === 320) {
				const report = await stars(p).evaluate((panel) => {
					const field = panel.querySelector('canvas.ready,.still').getBoundingClientRect()
					const tools = panel.querySelector('.tools').getBoundingClientRect()
					const buttons = Array.from(panel.querySelectorAll('.selectors button'))
					return {
						clear: field.bottom <= tools.top || tools.bottom <= field.top,
						tappable: buttons.every((b) => b.clientHeight + 2 >= 44),
						lines: buttons.map((b) => {
							const r = document.createRange()
							r.selectNodeContents(b)
							return Math.round(r.getBoundingClientRect().height)
						}),
					}
				})
				console.log('320 layout', report)
				assert.ok(report.clear && report.tappable && report.lines.every((h) => h < 26))
				await targetInViewport(p, ui('阅读全文', 'Read entry'))
			}
			await screen(p, width + '-selected')
			if (available) {
				await ui('拆解', 'Explode').click()
				await idle(p)
				await screen(p, width + '-exploded')
				await ui('放大', 'Zoom in').click()
				await idle(p)
				await setHidden(p, true)
				await expect(orbit(p)).toHaveCount(0)
				await expect(stars(p).locator('.still')).toBeVisible()
				assert.equal((await read(p)).buffers, 0)
				await setHidden(p, false)
				await orbit(p).waitFor()
				await expect(ui('合拢', 'Assemble')).toHaveAttribute('aria-pressed', 'true')
				await btn(stars(p), en ? 'Reset' : '复位').click()
				await idle(p)
				await network(p, '3g')
				await enable.waitFor()
				await expect(orbit(p)).toHaveCount(0)
				await network(p, '4g')
				await orbit(p).waitFor()
				await p.emulateMedia({ reducedMotion: 'reduce' })
				await enable.waitFor()
				await expect(orbit(p)).toHaveCount(0)
				const paused = await read(p)
				assert.equal(paused.buffers, 0)
				assert.equal(paused.programs, 0)
				await screen(p, width + '-reduced')
				await enable.click()
				await orbit(p).waitFor()
				await idle(p)
				const calls = (await read(p)).draws
				await ui('拆解', 'Explode').click()
				await idle(p)
				assert.equal((await read(p)).draws, calls + 1)
			}
			await atlas(p).click()
			await expect(stars(p)).toHaveCount(0)
		}
		assert.deepEqual(errors, [])
		await p.close()
	}
	if (ENGINE !== 'chromium') await recovery()
}

async function automaticTerrain() {
	const p = await open({ connection: '2g', en: true })
	try {
		const terrain = map(p)
		const enable = btn(terrain, 'Enable 3D')
		const cancel = btn(terrain, 'Cancel loading 3D')
		const flatten = btn(terrain, 'Use static map')
		await expect(terrain).toHaveAttribute('data-terrain', 'static')
		await noEngine(p)

		const engine = base + '/assets/engine-*.js'
		const hold = Promise.withResolvers()
		await p.route(
			engine,
			async (route) => {
				await hold.promise
				await route.continue()
			},
			{ times: 1 },
		)
		const requested = p.waitForRequest(engine)
		const response = p.waitForResponse(engine)
		void requested.catch(() => {})
		void response.catch(() => {})
		try {
			await enable.press('Enter')
			await requested
			await expect(terrain).toHaveAttribute('data-terrain', 'loading')
			await expect(cancel).toBeFocused()
			await cancel.press('Enter')
			await expect(terrain).toHaveAttribute('data-terrain', 'static')
			await expect(enable).toBeFocused()
		} finally {
			hold.resolve()
		}
		// After the canceled import has resolved, the old attempt still owns no graphics work.
		const module = await response
		assert.ok(module.ok())
		await p.evaluate(async (url) => {
			await import(url)
		}, module.url())
		const afterCancel = await read(p)
		assert.equal(afterCancel.contexts, 0)
		assert.equal(afterCancel.workers, 0)
		assert.equal(afterCancel.draws, 0)

		await enable.press('Enter')
		await expect(live(p)).toBeVisible()
		await expect(flatten).toBeFocused()
		await setHidden(p, true)
		await expect(terrain.locator('canvas')).toHaveCount(0)
		await setHidden(p, false)
		await expect(live(p)).toBeVisible()
		await flatten.press('Enter')
		await expect(terrain).toHaveAttribute('data-terrain', 'static')
		await expect(enable).toBeFocused()
		await network(p, '4g')
		await setHidden(p, true)
		await setHidden(p, false)
		await expect(terrain).toHaveAttribute('data-terrain', 'static')
		await expect(terrain.locator('canvas')).toHaveCount(0)
		const qualityKey = 'astering.ui.terrain.' + id + '.quality'
		assert.equal(await p.evaluate((key) => localStorage.getItem(key), qualityKey), 'auto')

		await btn(p, 'Map settings').click()
		const settings = p.getByRole('dialog', { name: 'Map settings' })
		const quality = settings.getByLabel('Quality')
		await quality.selectOption('static')
		await expect(terrain.locator('.dimension')).toHaveCount(0)
		await quality.selectOption('auto')
		await btn(settings, 'Done').click()
		await expect(live(p)).toBeVisible()
		await network(p, '2g')
		await expect(terrain).toHaveAttribute('data-terrain', 'static')
		await network(p, '4g')
		await expect(live(p)).toBeVisible()
		console.log('Auto terrain cancellation, static return, visibility and quality selection passed')
	} finally {
		await p.close()
	}
}

async function recovery() {
	if (ENGINE === 'chromium') await automaticTerrain()
	for (const seed of [{ quality: 'static' }, { connection: '2g' }, { reduced: true }]) {
		const p = await open(seed)
		await expect(map(p)).toHaveAttribute('data-terrain', 'static')
		await p.locator('[data-station-index="2"]').click()
		await expect(p.locator('.desk .summary a')).toContainText('示例工作')
		await noEngine(p)
		await screen(p, (seed.quality || seed.connection || 'motion') + '-static')
		await p.goto(base + key)
		await expand(p)
		await stars(p).locator('.selectors button').first().click()
		await expect(p.locator('[data-entry]')).toHaveCount(1)
		await noEngine(p)
		await p.close()
	}
	const blocked = await open({ quality: 'fine', block: true })
	await btn(blocked, '打开三维地图').waitFor()
	assert.equal((await read(blocked)).workers, 0)
	await screen(blocked, 'webgl-off')
	await blocked.evaluate(() => (window.blockGL = false))
	await btn(blocked, '打开三维地图').click()
	if (ENGINE === 'chromium') {
		await live(blocked).waitFor()
		await live(blocked).evaluate((el) =>
			el.getContext('webgl2').getExtension('WEBGL_lose_context').loseContext(),
		)
		await btn(blocked, '打开三维地图').waitFor()
		await btn(blocked, '打开三维地图').click()
		await live(blocked).waitFor()
		await screen(blocked, 'terrain-recovered')
		const before = await read(blocked)
		await blocked.route(base + '/assets/terrain.worker-*.js', (route) => route.abort('failed'), { times: 1 })
		await btn(blocked, '地图设置').click()
		await blocked.locator('dialog[open] select').first().selectOption('snow')
		await blocked.keyboard.press('Escape')
		await blocked.waitForFunction((count) => window.metric.finished === count + 1, before.finished)
		await btn(blocked, '打开三维地图').waitFor()
		await screen(blocked, 'worker-off')
		await btn(blocked, '打开三维地图').click()
		await live(blocked).waitFor()
		const m = await read(blocked)
		assert.equal(m.workers, before.workers + 2)
		assert.equal(m.finished, before.finished + 2)
		await screen(blocked, 'worker-recovered')
		await blocked.goto(base + key)
		await expand(blocked)
		const enable = btn(blocked, '打开三维星图仪')
		await enable.waitFor()
		await blocked.evaluate(() => (window.blockGL = false))
		await enable.click()
		await orbit(blocked).waitFor()
		await orbit(blocked).evaluate((el) =>
			el.getContext('webgl2').getExtension('WEBGL_lose_context').loseContext(),
		)
		await enable.waitFor()
		await enable.click()
		await orbit(blocked).waitFor()
		await screen(blocked, 'atlas-recovered')
	}
	await blocked.close()
}

async function share() {
	for (const width of [1366, 390]) {
		const p = await open({ width, quality: 'standard', compass: true })
		const lens = stars(p)
		const canvas = lens.locator('canvas.ready')
		const home = () => p.getByRole('link', { name: 'Astering', exact: true }).click()
		const orrery = async () => {
			if (width < 600) await p.locator('[data-open-navigation]').click()
			await p.locator('a[href="/compass"]:visible').first().click()
			await expand(p)
		}
		const target = {
			map: '.terrain .surface canvas',
			stars: '.instrument .orbit-canvas canvas',
		}
		const watch = (scene) =>
			p.evaluate((selector) => {
				window.scenePaint = undefined
				window.paintScene = selector
			}, target[scene])
		const pixels = async () => {
			await p.waitForFunction(() => window.scenePaint)
			const paint = await p.evaluate(() => window.scenePaint)
			assert.ok(paint.lit > 500, 'The framebuffer must contain a lit scene')
			return paint
		}
		const shared = async (scene) => {
			const state = await p.evaluate(
				({ next, other }) => {
					const active = document.querySelector(next)
					return {
						contexts: window.metric.contexts,
						lost: window.metric.lost,
						sameCanvas: active === window.initialCanvas,
						sameContext: active?.getContext('webgl2') === window.initialContext,
						otherScene: !!document.querySelector(other),
						workers: window.metric.workers - window.metric.finished,
					}
				},
				{
					next: target[scene],
					other: target[scene === 'map' ? 'stars' : 'map'],
				},
			)
			assert.deepEqual(state, {
				contexts: 1,
				lost: 0,
				sameCanvas: true,
				sameContext: true,
				otherScene: false,
				workers: 0,
			})
		}
		await watch('stars')
		await expand(p)
		await canvas.waitFor()
		const initialStars = await pixels()
		await canvas.evaluate((el) => {
			window.initialCanvas = el
			window.initialContext = el.getContext('webgl2')
		})
		await shots(p, width + '-atlas-initial')
		await watch('stars')
		await btn(lens, '拆解').click()
		const spread = await pixels()
		assert.notEqual(spread.signature, initialStars.signature)

		await watch('map')
		await home()
		await live(p).waitFor()
		const initialMap = await pixels()
		await shared('map')
		await watch('map')
		await btn(map(p), '俯视').click()
		assert.notEqual((await pixels()).signature, initialMap.signature)

		await watch('stars')
		await orrery()
		await canvas.waitFor()
		await shared('stars')
		assert.deepEqual(await pixels(), initialStars, 'Star chart, geometry and lighting after terrain')
		await expect(btn(lens, '拆解')).toHaveAttribute('aria-pressed', 'false')
		await shots(p, width + '-atlas-reused')

		await watch('map')
		await home()
		await live(p).waitFor()
		await shared('map')
		assert.deepEqual(await pixels(), initialMap, 'Terrain shader and lighting after orrery')
		await shots(p, width + '-terrain-reused')

		await btn(map(p), '项目列表').press('Enter')
		await expect(btn(map(p), '返回地图')).toBeFocused()
		await expect(live(p)).toHaveCount(0)
		const parked = await read(p)
		assert.equal(parked.contexts - parked.lost, 1)
		assert.equal(parked.buffers, 0)
		assert.equal(parked.programs, 0)
		await p.waitForFunction(() => window.initialContext.isContextLost(), undefined, { timeout: 7000 })
		assert.equal((await read(p)).draws, parked.draws)
		await btn(map(p), '返回地图').press('Enter')
		await live(p).waitFor()
		await expect(btn(map(p), '项目列表')).toBeFocused()

		await orrery()
		await canvas.waitFor()
		await btn(lens, '拆解').click()
		await setHidden(p, true)
		await expect(canvas).toHaveCount(0)
		await p.waitForFunction(() => window.metric.contexts === window.metric.lost)
		const hidden = await read(p)
		assert.equal(hidden.buffers, 0)
		assert.equal(hidden.programs, 0)
		await setHidden(p, false)
		await canvas.waitFor()
		await expect(btn(lens, '合拢')).toHaveAttribute('aria-pressed', 'true')

		await canvas.evaluate((el) => el.getContext('webgl2').getExtension('WEBGL_lose_context').loseContext())
		const enable = btn(lens, '打开三维星图仪')
		await expect(enable).toBeVisible()
		await expect(canvas).toHaveCount(0)
		await enable.press('Enter')
		await canvas.waitFor()
		await expect(btn(lens, '切换到平面')).toBeFocused()
		await expect(btn(lens, '合拢')).toHaveAttribute('aria-pressed', 'true')
		console.log(
			width,
			JSON.stringify({
				initialStars,
				initialMap,
				spread,
				parked,
				hidden,
				recovered: await read(p),
			}),
		)
		await p.close()
	}
	const p = await open({ quality: 'static', compass: true })
	await expand(p)
	await expect(stars(p).locator('.still')).toBeVisible()
	await expect(btn(stars(p), '打开三维星图仪')).toHaveCount(0)
	await noEngine(p)
	await p.close()
}

try {
	if (SUITE === 'probe') await probe()
	else if (SUITE === 'ondemand') await onDemand()
	else if (SUITE === 'function') await verify()
	else if (SUITE === 'recovery') await recovery()
	else if (SUITE === 'share') await share()
	else await stress()
	assert.deepEqual(errors, [])
} catch (e) {
	for (const context of browser.contexts()) for (const p of context.pages()) await shots(p, 'error')
	throw e
} finally {
	await browser.close()
}
