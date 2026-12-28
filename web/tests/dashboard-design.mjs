/** The isolated launcher in docs/rewrite/DASHBOARD-CHECKS.md restores
 * synthetic reference data to a new lab database before each run. */
import assert from 'node:assert/strict'
import { readdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { randomBytes } from 'node:crypto'
import { chromium, firefox, webkit, expect as playwrightExpect } from '@playwright/test'

const { LAB_DATABASE, LAB_ORIGIN: url, DASHBOARD_EVIDENCE: out, ENGINE, SUITE } = process.env
assert.ok(out && /^http:\/\/127\.0\.0\.1:\d+$/.test(url))
assert.match(LAB_DATABASE, /^rehearsal_[0-9a-f]{12}_b$/)
assert.ok(!process.env.DATABASE_URL)
const expect = playwrightExpect.configure({ timeout: 15000 })
const browser = await { chromium, firefox, webkit }[ENGINE].launch({
	executablePath: process.env.BROWSER_PATH,
	args: ENGINE === 'chromium' ? ['--enable-unsafe-swiftshader'] : [],
})
const errors = []
console.log(ENGINE, browser.version(), SUITE)

// Export the unlabelled terrain, never a screenshot of the UI. No session or project input.
async function relief() {
	assert.equal(ENGINE, 'chromium')
	const assets = join(out, '../../../board/bundles', process.env.DASHBOARD_BUNDLE, 'assets')
	const chunks = readdirSync(assets).filter((file) => /^engine-[\w-]+\.js$/.test(file))
	assert.equal(chunks.length, 1)
	const p = await browser.newPage({ serviceWorkers: 'block', deviceScaleFactor: 1 })
	await p.route('**/*', (route) => {
		const target = new URL(route.request().url())
		if (target.origin !== url) return route.abort()
		if (target.pathname === '/')
			return route.fulfill({ contentType: 'text/html', body: '<!doctype html><body>' })
		return target.pathname.startsWith('/assets/') ? route.continue() : route.abort()
	})
	await p.goto(url)
	for (const scene of ['coast', 'snow', 'red']) {
		for (const width of [1152, 576]) {
			const raster = await p.evaluate(
				async ({ engine, scene, width }) => {
					const { mount } = await import(engine)
					const element = document.createElement('div')
					element.style.cssText = 'width:' + width + 'px;height:' + width * 0.75 + 'px;'
					document.body.replaceChildren(element)
					const controller = new AbortController()
					try {
						return await new Promise((resolve, reject) => {
							let offsets
							const fail = () => reject(Error('Could not render relief'))
							setTimeout(fail, 15000)
							mount({
								element,
								signal: controller.signal,
								scene,
								detail: 'fine',
								adapt: false,
								active: -1,
								overhead: false,
								onerror: fail,
								onproject: (points) => {
									offsets = points.map(([x, y]) => [x / width - 0.5, y / width - 0.375])
								},
								onready: () => {
									const canvas = element.querySelector('canvas')
									const source = document.createElement('canvas')
									source.width = canvas.width
									source.height = canvas.height
									const ctx = source.getContext('2d')
									ctx.fillStyle = { coast: '#f4f4f1', snow: '#f0f7fb', red: '#f6eee3' }[scene]
									ctx.fillRect(0, 0, canvas.width, canvas.height)
									ctx.drawImage(canvas, 0, 0)
									resolve({ data: source.toDataURL('image/webp', 0.7), offsets })
								},
							}).catch(fail)
						})
					} finally {
						controller.abort()
					}
				},
				{ engine: '/assets/' + chunks[0], scene, width },
			)
			assert.ok(raster.data.startsWith('data:image/webp;base64,'))
			const image = Buffer.from(raster.data.split(',')[1], 'base64')
			assert.ok(image.length > width * 10)
			console.log(scene, width, image.length, raster.offsets)
			writeFileSync(join(out, scene + '-' + width + '.webp'), image)
		}
	}
	await p.close()
}

async function account(username) {
	const auth = { username, password: randomBytes(22).toString('hex') }
	let token
	async function api(path, body, method) {
		const r = await fetch(url + '/api/v2' + path, {
			redirect: 'error',
			method: method ?? (body ? 'POST' : 'GET'),
			headers: {
				'content-type': method === 'PATCH' ? 'application/merge-patch+json' : 'application/json',
				...(token && { authorization: 'Bearer ' + token }),
			},
			body: body && JSON.stringify(body),
		})
		assert.ok(r.ok, 'Fixture API ' + r.status + ' on ' + path.split('/')[1])
		const raw = await r.text()
		return raw ? JSON.parse(raw) : undefined
	}
	await api('/register', { ...auth, email: username.toLowerCase() + '@example.test', language: 'zh-CN' })
	token = (await api('/login', auth)).token
	return { api, auth, me: await api('/user') }
}

async function setup() {
	const { api, auth, me } = await account('Meridian')
	const midnight = new Date()
	midnight.setUTCHours(0, 0, 0, 0)
	const date = (hours) => new Date(+midnight + hours * 3600000).toISOString()
	const records = [],
		tasks = []
	for (const [title, identifier] of [
		['海岸高架测绘', 'CSX'],
		['雪线观测站', 'SNX'],
		['赤沙天线阵列', 'RDX'],
	]) {
		records.push(await api('/projects', { title, identifier, is_favorite: true }))
	}
	for (const [station, title, hours, priority] of [
		[0, '复核北岸引桥的三角测量记录', -9, 3],
		[1, '整理雪线样本，交接夜班记录', 11, 2],
		[0, '绘制高架桥第六段等高线', 13.5, 0],
		[2, '校准东侧天线的指向角', 16, 3],
		[0, '导出测绘图的印刷校样', 32, 0],
		[1, '确认高海拔段的运输路线', 40.5, 1],
		[2, '核对阵列观测日志', 73, 0],
		[0, '更新线路图例和比例尺', 111, 0],
		[1, 'Review the observation log with the next shift', 111, 2],
		[0, '补录交通噪声采样记录', 130, 0],
		[2, '校对中英文仪器清单', 260, 1],
		[1, 'WeatherStationCalibrationNotes'.repeat(7), null, 0],
	]) {
		tasks.push(
			await api('/projects/' + records[station].id + '/tasks', {
				title,
				priority,
				...(hours === null ? {} : { due_date: date(hours) }),
			}),
		)
	}
	return { auth, api, me, records, tasks }
}

async function open(
	person,
	width,
	height,
	{
		en = false,
		theme = 'light',
		quality,
		scene = 'coast',
		weak = false,
		block = false,
		reduced = false,
		slow = false,
		blank = false,
	} = {},
) {
	const context = await browser.newContext({
		locale: en ? 'en-US' : 'zh-CN',
		viewport: { width, height },
		hasTouch: width < 600,
		isMobile: width < 600 && ENGINE !== 'firefox',
		timezoneId: 'Asia/Shanghai',
		reducedMotion: reduced ? 'reduce' : 'no-preference',
		serviceWorkers: 'block',
		recordVideo: SUITE === 'video' ? { dir: out, size: { width, height } } : undefined,
	})
	if (SUITE === 'video')
		await context.addInitScript(() => {
			document.addEventListener('DOMContentLoaded', () => {
				const mask = document.createElement('style')
				mask.textContent = '.home .value,nav .reading,nav .bottom{visibility:hidden!important}'
				document.head.append(mask)
			})
		})
	const auth = person.auth
	const login = await context.request.post(url + '/api/v2/login', { data: auth })
	assert.equal(login.status(), 200)
	const p = await context.newPage()
	p.setDefaultTimeout(15500)
	p.encodings = new Set()
	p.on('response', (r) => {
		if (new URL(r.url()).pathname.endsWith('.js'))
			p.encodings.add(r.headers()['content-encoding'] ?? 'identity')
	})
	p.on('pageerror', (e) => {
		const category = /^[A-Za-z ]{1,40}$/.test(e.name) ? e.name : 'PageError'
		const frames = e.stack?.match(/\/assets\/[\w.-]+\.js:\d+:\d+/g)
		const endpoint = e.message?.match(/\/api\/v2\/[\w\/-]+/)?.[0]?.replace(/\d+/g, '#')
		console.log('Page error', p.stage, category, endpoint, frames?.slice(0, 10))
		errors.push(category)
	})
	if (ENGINE === 'webkit' && ['actions', 'unload'].includes(SUITE)) {
		p.on('requestfailed', (r) => {
			const path = new URL(r.url()).pathname
			const group = path.startsWith('/api/v2/') ? path.split('/')[3].replace(/[^a-z-]/g, '') : 'asset'
			console.log(
				'Interrupted request',
				p.stage,
				r.method(),
				group,
				/abort|cancel/i.test(r.failure()?.errorText) ? 'cancelled' : 'other',
			)
		})
	}
	p.on('request', (req) => {
		const target = new URL(req.url())
		if (target.origin !== url && !['data:', 'blob:'].includes(target.protocol)) errors.push('external')
	})
	await p.addInitScript(
		({ id, en, theme, quality, scene, weak, block }) => {
			if (quality) localStorage.setItem('astering.ui.terrain.' + id + '.quality', quality)
			if (scene !== 'coast') localStorage.setItem('astering.ui.terrain.' + id + '.site', scene)
			if (en)
				for (const lang of ['auto', 'en', 'zh-CN'])
					localStorage.setItem('astering.ui.person.' + id + '.lang.' + lang, 'en')
			for (const scheme of ['auto', 'light', 'dark', 'stars'])
				localStorage.setItem('astering.ui.person.' + id + '.theme.' + scheme, theme)
			window.webglDenied = block
			window.glAttempts = 0
			window.longTasks = []
			if (PerformanceObserver.supportedEntryTypes?.includes('longtask')) {
				new PerformanceObserver((list) =>
					window.longTasks.push(...list.getEntries().map((e) => Math.round(e.duration))),
				).observe({ type: 'longtask', buffered: true })
			}
			const firstMap = new MutationObserver(() => {
				if (!document.querySelector('[data-terrain="3d"] canvas, .terrain img.printed')) return
				firstMap.disconnect()
				requestAnimationFrame(() =>
					setTimeout(() => {
						window.firstMap = Math.round(performance.now())
					}, 0),
				)
			})
			firstMap.observe(document, {
				subtree: true,
				childList: true,
				attributes: true,
				attributeFilter: ['class', 'data-terrain'],
			})
			const base = HTMLCanvasElement.prototype.getContext
			HTMLCanvasElement.prototype.getContext = function (type, ...args) {
				if (type === 'webgl2') {
					window.glAttempts++
					if (window.webglDenied) return null
				}
				return base.call(this, type, ...args)
			}
			Object.defineProperty(navigator, 'connection', {
				value: Object.assign(new EventTarget(), { effectiveType: weak ? '2g' : '4g', saveData: false }),
			})
			Object.defineProperty(navigator, 'hardwareConcurrency', { value: 8 })
			Object.defineProperty(navigator, 'deviceMemory', { value: 8 })
			const seen = new MutationObserver(() => {
				if (!document.querySelector('.desk .next strong')?.textContent.trim()) return
				seen.disconnect()
				requestAnimationFrame(() =>
					setTimeout(() => {
						window.useful = Math.round(performance.now())
					}, 0),
				)
			})
			seen.observe(document, { subtree: true, childList: true })
		},
		{ id: person.me.id, en, theme, quality, scene, weak, block },
	)
	if (slow) {
		const cdp = await context.newCDPSession(p)
		await cdp.send('Emulation.setCPUThrottlingRate', { rate: 4 })
		await cdp.send('Network.enable')
		await cdp.send('Network.emulateNetworkConditions', {
			offline: false,
			latency: 180,
			downloadThroughput: 768000 / 8,
			uploadThroughput: 768000 / 8,
		})
	}
	await p.goto(url, { waitUntil: 'domcontentloaded', timeout: 45000 })
	if (blank) await expect(p.locator('.agenda .count')).toHaveText('0')
	else await p.waitForFunction(() => window.useful > 0, {}, { timeout: 30000 })
	return p
}

async function photo(p, name) {
	await p.evaluate(() => document.fonts.ready)
	await p.waitForTimeout(150)
	await p.screenshot({
		path: join(out, name + '.png'),
		mask: [p.locator('.home .value,nav .reading,nav .bottom')],
		maskColor:
			(await p.locator('html').getAttribute('data-tone')) === 'stars'
				? '#172333'
				: (await p.locator('html').getAttribute('data-tone')) === 'dark'
					? '#26292d'
					: '#ffffff',
	})
	const report = await p.evaluate(() => {
		const failed = []
		for (const el of document.querySelectorAll(
			'body,.desk,.date,.today,.summary,.cap,.welcome,.indexes,.agenda,.next,.when,.primary,.terrain,.terrain .directory,dialog[open],.desk article,.desk .scope,.desk .actions',
		)) {
			if (el.clientWidth && el.scrollWidth > el.clientWidth + 1)
				failed.push(el.tagName + '.' + el.classList[0] + ':' + (el.scrollWidth - el.clientWidth))
		}
		const active = [...document.querySelectorAll('.terrain button')]
			.map((btn) => btn.getBoundingClientRect())
			.filter((r) => r.width > 0)
		for (const [i, a] of active.entries())
			for (const b of active.slice(i + 1)) {
				if (
					Math.min(a.right, b.right) - Math.max(a.left, b.left) > 1 &&
					Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > 1
				)
					failed.push('Map controls overlap')
			}
		const map = document.querySelector('[data-terrain]')
		const first = document.querySelector('.next')
		return {
			failed,
			mode: map?.dataset.terrain,
			first: first && Math.round(first.getBoundingClientRect().top),
			viewport: [innerWidth, innerHeight],
		}
	})
	console.log(name, JSON.stringify(report))
	assert.deepEqual(report.failed, [])
}

async function visual(person) {
	for (const [width, height, opts] of [
		[1440, 900, {}],
		[390, 844, {}],
		[320, 640, { en: true, theme: 'stars', scene: 'red' }],
	]) {
		const p = await open(person, width, height, opts)
		const home = p.locator('.desk')
		const hide = home.getByRole('button', { name: opts.en ? 'Dismiss tour tip' : '收起指南提示' })
		await expect(home.locator('.summary a')).toHaveText('复核北岸引桥的三角测量记录')
		await p.locator('[data-terrain="static"] img.printed').waitFor()
		await photo(p, width + '-welcome')
		await hide.click()
		await photo(p, width + '-home')
		if (width === 1440) {
			for (const size of [125, 150, 200]) {
				await p.evaluate((size) => (document.documentElement.style.fontSize = size + '%'), size)
				await photo(p, '1440-text-' + size)
			}
			await p.evaluate(() => (document.documentElement.style.fontSize = '100%'))
			for (const [w, h] of [
				[2560, 1200],
				[1920, 1080],
				[1366, 700],
				[1280, 720],
				[1024, 768],
				[768, 960],
				[844, 390],
				[430, 860],
				[360, 740],
				[320, 640],
			]) {
				await p.setViewportSize({ width: w, height: h })
				await photo(p, w + '-fit')
			}
		}
		if (width === 390 && ENGINE === 'chromium') {
			await p.emulateMedia({ forcedColors: 'active' })
			await photo(p, '390-forced')
			await p.emulateMedia({ forcedColors: 'none' })
		}
		if (width === 320) {
			await p.evaluate(() => (document.documentElement.style.fontSize = '200%'))
			await photo(p, width + '-zoom')
			await p.evaluate(() => (document.documentElement.style.fontSize = '100%'))
		}
		await p.setViewportSize({ width, height })
		await p.getByRole('button', { name: opts.en ? 'Enable 3D' : '打开三维地图' }).click()
		await p.waitForFunction(
			() =>
				document.querySelector('[data-terrain="3d"] canvas') ||
				/unavailable|不可用/.test(document.querySelector('.legend b')?.textContent),
		)
		if (ENGINE === 'chromium') await expect(p.locator('.terrain canvas')).toHaveCount(1)
		await photo(p, width + ((await p.locator('.terrain canvas').count()) ? '-live' : '-fallback'))
		await p.context().close()
	}
}
const btn = (loc, name) => loc.getByRole('button', { name, exact: true })
async function actions(person) {
	const { api, records, tasks } = person
	const p = await open(person, 1440, 900)
	const agenda = p.locator('.agenda')
	const count = agenda.locator('.count')
	const links = agenda.locator('.next')
	const current = p.locator('.summary a')
	const primary = p.locator('.date .primary')
	const active = p.locator('.flag[aria-pressed=true]')
	const scope = agenda.locator('.scope b')
	const back = agenda.locator('.scope .action')
	const select = async (name) => btn(agenda, name).click()
	const fixture = (i) => p.locator('[data-agenda-id="' + tasks[i].id + '"]')
	await expect(count).toHaveText('12')
	await expect(links).toHaveCount(8)
	await expect(current).toHaveText(tasks[0].title)
	await expect(primary).toContainText(records[0].title)
	await expect(active).toHaveAttribute('title', records[0].title)
	await btn(agenda, '全部').press('ArrowRight')
	await expect(btn(agenda, '今天')).toBeFocused()
	await expect(count).toHaveText('12')
	await links.first().press('ArrowDown')
	await expect(links.nth(1)).toBeFocused()
	await links.nth(1).press('ArrowUp')
	await expect(links.first()).toBeFocused()
	await p.locator('[data-station-index="0"]').press('ArrowRight')
	await expect(active).toBeFocused()
	await expect(scope).toHaveText(records[1].title)
	await expect(count).toHaveText('4')
	await expect(current).toHaveText(tasks[1].title)
	await expect(primary).toContainText(records[1].title)
	await expect(p.locator('.indexes > section:first-child > header .action')).toHaveCount(1)
	await photo(p, 'station')
	await select('今天')
	await expect(count).toHaveText('1')
	await select('已逾期')
	await expect(count).toHaveText('0')
	await expect(agenda.locator('.stage')).toContainText('没有已逾期')
	await back.click()
	await expect(count).toHaveText('1')
	await expect(agenda.locator('h2')).toBeFocused()
	await expect(back).toHaveCount(0)
	await select('今天')
	await expect(count).toHaveText('3')
	await expect(links.locator('strong')).toHaveText(tasks.slice(1, 4).map((t) => t.title))
	await expect(links.nth(1).locator('.when')).toContainText('13:30')
	await p.goto(url)
	await expect(count).toHaveText('3')
	await expect(btn(agenda, '今天')).toHaveAttribute('aria-pressed', 'true')
	await select('全部')
	await expect(count).toHaveText('12')
	console.log('Scope, saved range, keyboard and account timezone OK')
	await btn(agenda, '下一页').press('Enter')
	await expect(links).toHaveCount(4)
	await expect(agenda.locator('footer span')).toHaveText('9–12 / 12')
	await expect(btn(agenda, '下一页')).toBeFocused()
	await expect(fixture(11)).toContainText('无截止时间')
	await expect(p.locator('.caption')).toContainText('本页首项')
	await p.setViewportSize({ width: 320, height: 640 })
	await fixture(11).scrollIntoViewIfNeeded()
	await photo(p, '320-page2')
	const rowBefore = await fixture(11).boundingBox()
	await fixture(11).click()
	await expect(p.locator('dialog.detail[open]')).toBeVisible()
	await p.goBack()
	await expect(fixture(11)).toBeFocused()
	assert.ok(
		Math.abs((await fixture(11).boundingBox()).y - rowBefore.y) < 8,
		'Scroll restored to selected item',
	)
	await select('上一页')
	await expect(links).toHaveCount(8)
	await p.setViewportSize({ width: 1440, height: 900 })
	const projectUrl = await primary.getAttribute('href')
	await primary.click()
	await p.waitForURL(url + projectUrl)
	await expect(p.locator('[data-board]')).toBeVisible()
	await p.goBack()
	await expect(primary).toBeFocused()
	await expect(current).toHaveText(tasks[0].title)
	await current.click()
	await expect(p.locator('dialog.detail[open]')).toBeVisible()
	await p.goBack()
	await expect(current).toBeFocused()
	await expect(count).toHaveText('12')
	console.log('Page navigation and actual project/task links OK')
	const write = (method, path) =>
		p.waitForResponse(
			(r) => r.request().method() === method && new URL(r.url()).pathname === '/api/v2' + path,
		)
	p.stage = 'complete'
	const mark = write('PATCH', '/tasks/' + tasks[0].id)
	await agenda.locator('.finish').first().press('Enter')
	assert.ok((await mark).ok())
	await expect(count).toHaveText('11')
	await expect(agenda.locator('.finish').first()).toBeFocused()
	await expect(current).toHaveText(tasks[1].title)
	assert.equal((await api('/tasks/' + tasks[0].id)).done, true)
	p.stage = 'reload'
	await p.reload()
	await expect(count).toHaveText('11')
	p.stage = 'compose'
	await agenda.locator('.add').click()
	const modal = p.locator('dialog[open]')
	await modal.locator('.composer textarea').waitFor()
	await p.keyboard.press('Escape')
	await expect(agenda.locator('.add')).toBeFocused()
	await agenda.locator('.add').click()
	const title = '夜班记录复查'
	await modal.locator('.composer select').selectOption(String(records[0].id))
	await modal.locator('.composer textarea').fill(title)
	await btn(modal, '预览任务').click()
	p.stage = 'post'
	const post = write('POST', '/projects/' + records[0].id + '/tasks')
	await modal.locator('button').filter({ hasText: '确认添加' }).click()
	const added = await (await post).json()
	assert.equal((await api('/tasks/' + added.id)).title, title)
	const confirmation = agenda.locator('.confirmation')
	await expect(confirmation.getByRole('status')).toContainText('已添加 1 项任务')
	await expect(count).toHaveText('12')
	await confirmation.getByRole('link', { name: title }).click()
	p.stage = 'added detail'
	await expect(p.locator('dialog.detail[open]')).toBeVisible()
	p.stage = 'leave detail'
	if (SUITE === 'unload') await p.goto(url)
	else await p.goBack()
	await expect(count).toHaveText('12')
	console.log('Completion and quick add roundtrips OK')
	const label = await api('/labels', { title: '夜班' })
	await api('/tasks/' + tasks[1].id + '/labels', { label_id: label.id })
	await p.goto(url + '/?labels=' + label.id)
	await expect(count).toHaveText('1')
	await expect(current).toHaveText(tasks[1].title)
	const saved = await api('/filters', { title: '优先工作', filters: { filter: 'priority >= 3' } })
	await api(
		'/user/settings/general',
		{ frontend_settings: { filter_id_used_on_overview: -saved.id - 1 } },
		'PATCH',
	)
	await p.goto(url)
	await expect(scope).toHaveText(saved.title)
	await expect(count).toHaveText('1')
	await expect(current).toHaveText(tasks[3].title)
	await select('今天')
	await expect(count).toHaveText('3')
	await expect(scope).toHaveCount(0)
	console.log('Label links and saved dashboard filters OK')
	await p.context().close()
}
async function failure(person) {
	const { records, tasks } = person
	const p = await open(person, 320, 640, { block: true, theme: 'dark' })
	const terrain = p.locator('.terrain')
	const agenda = p.locator('.agenda')
	const count = agenda.locator('.count')
	const links = agenda.locator('.next')
	const current = p.locator('.summary a')
	const first = agenda.locator('.finish').first()
	const gl = () => p.evaluate(() => window.glAttempts)
	await expect(terrain.locator('img.printed')).toBeVisible()
	assert.equal(await gl(), 0)
	const load = Promise.withResolvers()
	const chunk = '**/assets/engine-*.js'
	const queued = p.waitForRequest(chunk)
	const received = p.waitForResponse(chunk)
	await p.route(chunk, async (route) => {
		await load.promise
		await route.continue()
	})
	await btn(p, '打开三维地图').tap()
	await queued
	await btn(p, '取消加载三维地图').tap()
	await expect(p.locator('[data-terrain="static"] img.printed')).toBeVisible()
	load.resolve()
	await received
	await p.unroute(chunk)
	await p.waitForTimeout(120)
	assert.equal(await gl(), 0)
	await btn(p, '打开三维地图').tap()
	await expect(terrain.locator('.legend')).toContainText('三维不可用')
	await expect(terrain.locator('canvas')).toHaveCount(0)
	assert.ok((await gl()) > 0)
	await photo(p, '320-unavailable')
	await terrain.locator('[data-station-index="1"]').tap()
	await expect(count).toHaveText('4')
	await expect(current).toHaveText(tasks[1].title)
	await btn(terrain, '项目列表').tap()
	await expect(btn(terrain, '返回地图')).toBeFocused()
	await photo(p, '320-list')
	await btn(terrain, '返回地图').press('Enter')
	await expect(btn(terrain, '项目列表')).toBeFocused()
	await p.evaluate(() => {
		window.webglDenied = false
	})
	await btn(p, '打开三维地图').press('Enter')
	await expect(p.locator('[data-terrain="3d"] canvas')).toHaveCount(1)
	await btn(p, '切换到静态地图').press('Enter')
	await expect(terrain.locator('canvas')).toHaveCount(0)
	await expect(btn(p, '打开三维地图')).toBeFocused()
	console.log('No WebGL fallback, station selection, list and manual retry OK')
	const settings = p.getByRole('dialog', { name: '地图设置' })
	for (const choice of ['auto', 'fine', 'static']) {
		await btn(p, '地图设置').click()
		await expect(settings.locator('select').nth(1)).toBeVisible()
		await settings.locator('select').nth(1).selectOption(choice)
		if (choice === 'fine') await settings.locator('select').first().selectOption('snow')
		await btn(settings, '完成').click()
		await p.reload()
		// The init script denies WebGL on every navigation. The persisted
		// quality should try automatically, static should never try.
		await expect(terrain.locator('img.printed')).toBeVisible()
		if (choice === 'static') {
			assert.equal(await gl(), 0)
			await expect(btn(terrain, '打开三维地图')).toHaveCount(0)
		} else {
			assert.ok((await gl()) > 0)
			await expect(terrain.locator('.legend')).toContainText('三维不可用')
		}
	}
	await btn(p, '收起项目地图').click()
	await p.reload()
	await expect(count).toHaveText('4')
	await expect(terrain).toHaveCount(0)
	await photo(p, '320-folded')
	await btn(p, '展开项目地图').click()
	await expect(terrain.locator('img.printed')).toBeVisible()
	await p.goto(url)
	await expect(count).toHaveText('12')
	console.log('Persisted quality, scene and fold preferences OK')
	const block = (status) => (route) => route.fulfill({ status, json: { message: 'unavailable' } })
	const projectTasks = '**/api/v2/projects/' + records[1].id + '/tasks?*'
	await p.route(projectTasks, block(403))
	await terrain.locator('[data-station-index="1"]').tap()
	await expect(agenda.locator('.stage')).toContainText('无权')
	await expect(links).toHaveCount(0)
	await expect(current).toHaveCount(0)
	await expect(count).toHaveCount(0)
	await p.unroute(projectTasks)
	await btn(agenda, '重试').press('Enter')
	await expect(count).toHaveText('4')
	await expect(agenda.locator('h2')).toBeFocused()
	await btn(agenda, '全部待办').click()
	await expect(count).toHaveText('12')
	console.log('Permission errors clear tasks and retry restores focus OK')
	await p.context().setOffline(true)
	await expect(agenda.locator('.notice')).toContainText('离线')
	await expect(first).toHaveAttribute('aria-disabled', 'true')
	await p.context().setOffline(false)
	await expect(first).toHaveAttribute('aria-disabled', 'false')
	const item = '**/api/v2/tasks/' + tasks[0].id
	await p.route(item, block(503))
	await first.press('Enter')
	await expect(agenda.getByRole('alert')).toContainText('未能确认完成')
	await p.unroute(item)
	await btn(agenda, '重新读取').press('Enter')
	await expect(agenda.getByRole('alert')).toHaveCount(0)
	await expect(count).toHaveText('12')
	assert.equal((await person.api('/tasks/' + tasks[0].id)).done, false)
	const tasksPath = '**/api/v2/tasks?*'
	await p.route(tasksPath, block(503))
	await btn(agenda, '下一页').click()
	await expect(agenda.locator('.notice')).toContainText('翻页失败')
	await expect(links).toHaveCount(8)
	await expect(first).toHaveAttribute('aria-disabled', 'true')
	await p.unroute(tasksPath)
	await btn(agenda, '重试').press('Enter')
	await expect(links).toHaveCount(4)
	await btn(agenda, '上一页').click()
	await expect(links).toHaveCount(8)
	await p.reload()
	await expect(count).toHaveText('12')
	await p.route(tasksPath, block(403))
	await btn(agenda, '下一页').click()
	await expect(agenda.locator('.stage')).toContainText('无权')
	await expect(links).toHaveCount(0)
	await expect(count).toHaveCount(0)
	await p.unroute(tasksPath)
	await p.goto(url)
	await expect(count).toHaveText('12')
	const hold = Promise.withResolvers()
	await p.route(tasksPath, async (route) => {
		if (new URL(route.request().url()).searchParams.get('page') === '2') {
			await hold.promise
			if (route.request().failure()) return
		}
		await route.continue()
	})
	try {
		await btn(agenda, '下一页').click()
		await expect(agenda.locator('.notice')).toContainText('正在翻页')
		await expect(links).toHaveCount(8)
		await expect(first).toHaveAttribute('aria-disabled', 'true')
		await btn(agenda, '今天').click()
		await expect(count).toHaveText('3')
		await expect(current).toHaveText(tasks[1].title)
	} finally {
		hold.resolve()
	}
	await p.unroute(tasksPath)
	await expect(links).toHaveCount(3)
	let calls = 0
	await p.route(tasksPath, (route) => {
		calls++
		return route.continue()
	})
	for (const path of ['?labels=+2x', '?station=0x1', '?station=2147483647']) {
		await p.goto(url + '/' + path)
		await expect(agenda.locator('.stage')).toContainText(/无效|不在地图/)
		await expect(count).toHaveCount(0)
		await expect(links).toHaveCount(0)
	}
	assert.equal(calls, 0)
	console.log('Offline and write errors, delayed page switch, invalid links OK')
	await p.context().close()
	const q = await open(person, 390, 844, { weak: true, theme: 'dark' })
	await expect(q.locator('[data-terrain="static"]')).toBeVisible()
	await expect(q.locator('.terrain img,.terrain canvas')).toHaveCount(0)
	assert.equal(await q.evaluate(() => window.glAttempts), 0)
	await photo(q, '390-weak')
	await q.evaluate(() => {
		navigator.connection.effectiveType = '4g'
		navigator.connection.saveData = true
		navigator.connection.dispatchEvent(new Event('change'))
	})
	await expect(q.locator('.terrain img,.terrain canvas')).toHaveCount(0)
	await q.route('**/assets/coast*.webp', (route) => route.abort())
	const fail = q.waitForEvent('requestfailed', { predicate: (r) => r.url().endsWith('.webp') })
	await q.evaluate(() => {
		navigator.connection.saveData = false
		navigator.connection.dispatchEvent(new Event('change'))
	})
	await fail
	await expect(q.locator('.terrain img.printed')).toHaveCount(0)
	await q.locator('[data-station-index="1"]').tap()
	await expect(q.locator('.agenda .count')).toHaveText('4')
	await photo(q, '390-no-image')
	await q.context().close()
	console.log('Weak network, save data and unavailable image use an interactive SVG OK')
	const r = await open(person, 1024, 768, { reduced: true })
	const dialog = r.getByRole('dialog', { name: '地图设置' })
	const live = r.locator('[data-terrain="3d"] canvas')
	await btn(r, '地图设置').click()
	await dialog.locator('select').nth(1).selectOption('auto')
	await btn(dialog, '完成').click()
	await expect(r.locator('[data-terrain="static"] img.printed')).toBeVisible()
	assert.equal(await r.evaluate(() => window.glAttempts), 0)
	await r.emulateMedia({ reducedMotion: 'no-preference' })
	await expect(live).toHaveCount(1)
	await r.reload()
	await expect(live).toHaveCount(1)
	await btn(r, '地图设置').click()
	await dialog.locator('select').nth(1).selectOption('fine')
	await btn(dialog, '完成').click()
	await r.reload()
	await expect(live).toHaveCount(1)
	await r.context().close()
	console.log('Auto reduced motion and opted-in auto/fine on reload OK')
}
async function profile(person) {
	assert.equal(ENGINE, 'chromium')
	const baseline = SUITE === 'baseline'
	for (const [width, height, slow] of [
		[1440, 900, false],
		[390, 844, false],
		[390, 844, true],
	]) {
		const p = await open(person, width, height, { slow })
		for (const cold of [true, false]) {
			if (!cold) await p.reload({ waitUntil: 'domcontentloaded', timeout: 45000 })
			await p.waitForFunction(() => window.useful && window.firstMap, undefined, { timeout: 45000 })
			await p.waitForTimeout(600)
			const sample = await p.evaluate(() => {
				const entries = performance.getEntriesByType('resource')
				const match = (re) => entries.filter((e) => re.test(new URL(e.name).pathname))
				const js = match(/\.js$/)
				const total = (list, field = 'encodedBodySize') => list.reduce((sum, r) => sum + r[field], 0)
				const images = match(/\/(?:coast|snow|red)-\d+.*\.webp$/)
				const three = match(/\/(?:engine-|three\.module|terrain\.worker)/)
				const data = match(/\/api\/v2\/tasks$/)
				const css = total(match(/\.css$/))
				const fonts = total(match(/\.(?:woff2?|ttf)$/))
				const pictures = total(match(/\.(?:png|svg|jpe?g|webp|avif)$/))
				return {
					css,
					fonts,
					pictures,
					useful: window.useful,
					map: window.firstMap,
					js: total(js),
					relief: total(images),
					scripts: js.length,
					requests: data.length,
					terrainScripts: three.length,
					gl: window.glAttempts,
					transferred: total(entries, 'transferSize'),
					longTasks: window.longTasks,
				}
			})
			console.log('profile', JSON.stringify({ width, slow, cold, encoding: [...p.encodings], ...sample }))
			assert.equal(sample.requests, 1)
			if (!baseline) {
				assert.equal(sample.gl, 0)
				assert.equal(sample.terrainScripts, 0)
				if (cold) assert.ok(sample.relief > 0 && sample.relief <= (width < 600 ? 40000 : 114000))
				assert.equal(p.workers().length, 0)
			}
		}
		if (!baseline && !slow) {
			await btn(p, '打开三维地图').click()
			await p.locator('[data-terrain="3d"] canvas').waitFor()
			const increment = await p.evaluate(() =>
				performance
					.getEntriesByType('resource')
					.filter((e) => /\/(?:engine-|three\.module|terrain\.worker)/.test(e.name))
					.map((e) => [new URL(e.name).pathname.split('/').pop(), e.encodedBodySize]),
			)
			const bytes = increment.reduce((sum, [, n]) => sum + n, 0)
			assert.ok(bytes > 0 && bytes < 2 * 1024 * 1024)
			console.log('enable 3D', width, bytes, JSON.stringify(increment))
		}
		await p.context().close()
	}
}
async function video(person) {
	const p = await open(person, 1440, 900)
	const clip = p.video()
	const terrain = p.locator('.terrain')
	await expect(terrain.locator('img.printed')).toBeVisible()
	await btn(p, '收起指南提示').click()
	await p.waitForTimeout(1100)
	await terrain.locator('[data-station-index="1"]').click()
	await expect(p.locator('.agenda .count')).toHaveText('4')
	await p.waitForTimeout(850)
	await btn(p, '打开三维地图').click()
	await expect(p.locator('[data-terrain="3d"] canvas')).toBeVisible()
	await p.waitForTimeout(1000)
	await btn(p, '俯视').click()
	await p.waitForTimeout(1400)
	await btn(p, '归位').click()
	await p.waitForTimeout(1300)
	await btn(p, '切换到静态地图').click()
	await expect(terrain.locator('.printed')).toBeVisible()
	await p.waitForTimeout(700)
	await p.locator('.date .primary').click()
	await expect(p.locator('[data-board]')).toBeVisible()
	await p.waitForTimeout(1300)
	await p.goBack()
	await expect(p.locator('.agenda .count')).toHaveText('4')
	await p.waitForTimeout(850)
	await p.locator('.summary a').click()
	await expect(p.locator('dialog.detail[open]')).toBeVisible()
	await p.waitForTimeout(1600)
	await p.goBack()
	await expect(p.locator('.agenda .count')).toHaveText('4')
	await p.waitForTimeout(900)
	await p.context().close()
	await clip.saveAs(join(out, 'dashboard.webm'))
	await clip.delete()
	console.log('Recorded dashboard.webm')
}
async function stress(person) {
	assert.equal(ENGINE, 'chromium')
	const p = await open(person, 390, 844)
	await btn(p, '收起指南提示').click()
	const cdp = await p.context().newCDPSession(p)
	await p.evaluate(() => {
		const m = (window.resources = { workers: 0, buffers: 0, programs: 0, draws: 0, lost: 0 })
		window.Worker = class extends Worker {
			constructor(...args) {
				super(...args)
				m.workers++
				this.addEventListener('message', (e) => {
					if (e.data?.shadow) window.shadow = new WeakRef(e.data.shadow)
				})
			}
			terminate() {
				m.workers--
				super.terminate()
			}
		}
		const base = HTMLCanvasElement.prototype.getContext
		HTMLCanvasElement.prototype.getContext = function (name, ...args) {
			const gl = base.call(this, name, ...args)
			if (gl && name === 'webgl2') this.addEventListener('webglcontextlost', () => m.lost++)
			return gl
		}
		const proto = WebGL2RenderingContext.prototype
		for (const [name, key, delta] of [
			['clear', 'draws', 1],
			['createBuffer', 'buffers', 1],
			['deleteBuffer', 'buffers', -1],
			['createProgram', 'programs', 1],
			['deleteProgram', 'programs', -1],
		]) {
			const native = proto[name]
			proto[name] = function (...args) {
				m[key] += delta
				return native.apply(this, args)
			}
		}
	})
	const map = p.locator('[data-terrain="3d"] canvas')
	const still = p.locator('[data-terrain="static"] img.printed')
	const snap = async (label) => {
		await p.waitForTimeout(150)
		await cdp.send('HeapProfiler.collectGarbage')
		const { nodes, jsEventListeners } = await cdp.send('Memory.getDOMCounters')
		const { usedSize, backingStorageSize } = await cdp.send('Runtime.getHeapUsage')
		const state = await p.evaluate(() => ({
			...window.resources,
			contexts: window.glAttempts,
			mesh: !!window.shadow?.deref(),
		}))
		console.log(label, JSON.stringify({ ...state, nodes, jsEventListeners, usedSize, backingStorageSize }))
		assert.equal(state.workers, 0)
		assert.equal(state.buffers, 0)
		assert.equal(state.programs, 0)
		return state
	}
	const times = []
	for (let n = -5; n < 100; n++) {
		await still.waitFor()
		const t = performance.now()
		await btn(p, '打开三维地图').click()
		await map.waitFor()
		if (n >= 0) times.push(Math.round(performance.now() - t))
		if (n === 0) {
			await btn(p, '俯视').click()
			await p.waitForTimeout(900)
			const draws = await p.evaluate(() => window.resources.draws)
			await p.waitForTimeout(650)
			assert.equal(await p.evaluate(() => window.resources.draws), draws)
			await btn(p, '归位').click()
		}
		await btn(p, '切换到静态地图').click()
		await map.waitFor({ state: 'detached' })
		await still.waitFor()
		const { buffers, programs } = await p.evaluate(() => window.resources)
		assert.equal(buffers, 0)
		assert.equal(programs, 0)
		if ((n + 1) % 25 === 0) await snap(n + 1)
	}
	await p.waitForTimeout(5500)
	const state = await snap('released')
	assert.equal(state.mesh, false)
	assert.equal(state.contexts, state.lost)
	assert.equal(p.workers().length, 0)
	times.sort((a, b) => a - b)
	console.log('100 toggles, Playwright click through visible canvas (ms)', {
		p50: times[49],
		p95: times[94],
		max: times[99],
	})
	await p.context().close()
}
async function roles(person) {
	const owner = await account('Transit')
	const empty = await open(owner, 390, 844, { blank: true })
	await expect(empty.locator('.agenda .stage')).toContainText('暂时没有待办')
	await expect(empty.locator('.summary a')).toHaveCount(0)
	await expect(empty.locator('.agenda .next')).toHaveCount(0)
	await photo(empty, '390-empty')
	await empty.context().close()
	const title = '西北岸跨江桥梁结构与施工窗口联合观测项目'
	const remote = await owner.api('/projects', { title })
	const base = '/projects/' + remote.id
	const item = await owner.api(base + '/tasks', {
		title: '已共享的只读记录，核对北部引桥改造计划及观测站位置。'.repeat(4),
		due_date: '2021-08-03T15:00:00Z',
	})
	await owner.api(base + '/users', { username: person.auth.username, permission: 0 })
	const p = await open(person, 320, 640, { theme: 'dark' })
	const count = p.locator('.agenda .count')
	await expect(count).toHaveText('13')
	await expect(p.locator('.summary .origin')).toHaveText(title)
	await expect(p.locator('.summary .origin')).toBeVisible()
	await expect(p.locator('.summary .caption')).toContainText('2021')
	await expect(p.locator('.agenda .item').first().locator('.finish')).toHaveCount(0)
	await expect(p.locator('.agenda .next').first()).toHaveAttribute('data-agenda-id', String(item.id))
	await expect(p.locator('.date .primary')).not.toContainText(title)
	await photo(p, '320-readonly')
	await owner.api(base + '/users/' + encodeURIComponent(person.auth.username), undefined, 'DELETE')
	await p.reload()
	await expect(count).toHaveText('12')
	await expect(p.locator('.desk')).not.toContainText(title)
	await expect(p.locator('.desk')).not.toContainText(item.title)
	await expect(p.locator('.agenda .item').first().locator('.finish')).toHaveCount(1)
	await photo(p, '320-revoked')
	await p.context().close()
	const observer = await account('Observer')
	await owner.api(base + '/users', { username: observer.auth.username, permission: 0 })
	const q = await open(observer, 390, 844)
	await expect(q.locator('.agenda .count')).toHaveText('1')
	await expect(q.locator('.summary a')).toHaveText(item.title)
	const station = q.locator('.terrain').getByRole('button', { name: new RegExp(title) })
	await owner.api(base + '/users/' + encodeURIComponent(observer.auth.username), undefined, 'DELETE')
	await station.tap()
	await expect(q.locator('.agenda .stage')).toContainText('不在地图')
	await expect(q.locator('.desk')).not.toContainText(title)
	await btn(q.locator('.agenda'), '全部待办').click()
	await expect(q.locator('.agenda .count')).toHaveText('0')
	await expect(q.locator('.desk')).not.toContainText(item.title)
	await q.context().close()
	console.log(
		'Empty, off-map read-only project, cross-year date and revoked members with and without reload OK',
	)
}
async function interaction(person) {
	const p = await open(person, 1440, 900)
	await btn(p, '收起指南提示').click()
	const agenda = p.locator('.agenda')
	await p.evaluate(() => {
		window.times = []
		// Record a frame only after the new bucket, total and first task agree.
		// Keep the Playwright call and mouse travel outside this interval.
		document.querySelector('.agenda').addEventListener(
			'click',
			(e) => {
				if (!e.target.matches('.range')) return
				const start = performance.now()
				const expected = window.expected
				const check = () => {
					const count = document.querySelector('.agenda .count')?.textContent.trim()
					const row = document.querySelector('.agenda .next')
					if (
						count !== expected.count ||
						row?.dataset.agendaId !== expected.id ||
						!e.target.matches('[aria-pressed=true]') ||
						row.getBoundingClientRect().top >= innerHeight
					)
						return
					watcher.disconnect()
					requestAnimationFrame(() =>
						requestAnimationFrame(() => {
							if (row.isConnected && row.textContent.trim())
								window.times.push(Math.round(performance.now() - start))
						}),
					)
				}
				const watcher = new MutationObserver(check)
				watcher.observe(document.querySelector('.agenda'), {
					subtree: true,
					childList: true,
					attributes: true,
					characterData: true,
				})
			},
			true,
		)
	})
	const choices = [
		['今天', '3', 1],
		['已逾期', '1', 0],
		['全部', '12', 0],
	]
	for (let i = 0; i < 106; i++) {
		const [name, count, n] = choices[i % 3]
		await p.evaluate(
			(args) => {
				window.expected = args
			},
			{ count, id: String(person.tasks[n].id) },
		)
		await btn(agenda, name).click()
		await p.waitForFunction((n) => window.times.length === n, i + 1)
	}
	const samples = await p.evaluate(() => window.times)
	const times = samples.slice(6).sort((a, b) => a - b)
	console.log(
		'100 range clicks (ms)',
		JSON.stringify({ warmup: samples.slice(0, 6), p50: times[49], p95: times[94], max: times[99], samples }),
	)
	await p.context().close()
}
// Auxiliary trace only. Profiling perturbs timings, so keep it out of profile/interaction.
async function trace(person) {
	assert.equal(ENGINE, 'chromium')
	const p = await open(person, 1440, 900)
	await btn(p, '收起指南提示').click()
	await expect(p.locator('.terrain .printed')).toBeVisible()
	const cdp = await p.context().newCDPSession(p)
	await cdp.send('Performance.enable')
	await cdp.send('Profiler.enable')
	await cdp.send('Profiler.start')
	await p.evaluate(() => {
		window.frames = []
		const draw = (t) => {
			window.frames.push(t)
			window.frameID = requestAnimationFrame(draw)
		}
		window.frameID = requestAnimationFrame(draw)
	})
	const marks = []
	for (const title of ['打开三维地图', '俯视', '归位', '切换到静态地图']) {
		marks.push([title, await p.evaluate(() => performance.now())])
		await btn(p, title).click()
		if (title === '打开三维地图') await p.locator('[data-terrain="3d"] canvas').waitFor()
		await p.waitForTimeout(800)
	}
	const { profile } = await cdp.send('Profiler.stop')
	for (const { callFrame: f } of profile.nodes) {
		// Do not retain local origins, private routes, query parameters or evaluated scripts.
		f.url = f.url.match(/\/assets\/[\w.-]+\.js$/)?.[0] ?? ''
		if (!f.url && !/^\([\w ]+\)$/.test(f.functionName)) f.functionName = '(browser)'
	}
	writeFileSync(join(out, 'terrain.cpuprofile'), JSON.stringify(profile))
	const { metrics } = await cdp.send('Performance.getMetrics')
	const stats = Object.fromEntries(
		metrics
			.filter((m) =>
				['LayoutCount', 'LayoutDuration', 'RecalcStyleDuration', 'ScriptDuration', 'TaskDuration'].includes(
					m.name,
				),
			)
			.map((m) => [m.name, m.value]),
	)
	const { frames, resources } = await p.evaluate(() => {
		cancelAnimationFrame(window.frameID)
		const resources = performance.getEntriesByType('resource').map((e) => {
			const path = new URL(e.name).pathname
			const name =
				path.match(/^\/assets\/([\w.\-]+)$/)?.[1] ??
				(path.startsWith('/api/v2/') ? 'API ' + path.split('/')[3].replace(/[^a-z-]/g, '') : 'Other')
			return {
				name,
				start: Math.round(e.startTime),
				duration: Math.round(e.duration),
				bytes: e.encodedBodySize,
			}
		})
		return { frames: window.frames.map(Math.round), resources }
	})
	const span = Math.max(...resources.map((r) => r.start + r.duration), frames.at(-1))
	const x = (t) => Math.round((t * 950) / span) + 300
	const y = (i) => 66 + i * 20
	const base = y(resources.length) + 225
	const svg = [
		'<svg xmlns="http://www.w3.org/2000/svg" width="1300" height="' +
			(base + 75) +
			'" style="background:white;font:13px system-ui;fill:#1b222b">',
	]
	const label = (text, left, top) => svg.push('<text x="' + left + '" y="' + top + '">' + text + '</text>')
	const bar = (left, top, w, h, color) =>
		svg.push(
			'<rect x="' +
				left +
				'" y="' +
				top +
				'" width="' +
				Math.max(1, w) +
				'" height="' +
				h +
				'" fill="' +
				color +
				'"/>',
		)
	label('Astering · 工作台网络请求和动画帧间隔 · Chromium 本机采样', 16, 23)
	for (let t = 0; t < span; t += 500) {
		bar(x(t), 52, 1, base - 52, '#dadde0')
		label(t + ' ms', x(t), 44)
		label(t + ' ms', x(t), base + 22)
	}
	resources.forEach(({ name, start, duration }, i) => {
		label(name, 16, y(i))
		bar(
			x(start),
			y(i) - 10,
			x(start + duration) - x(start),
			10,
			name.startsWith('API ') ? '#118452' : '#126595',
		)
	})
	for (const level of [16, 33, 66, 100]) {
		bar(300, base - level * 1.35, 950, 1, '#c7c9cd')
		label(level + ' ms', 237, base - level * 1.35 + 4)
	}
	label('相邻帧间隔', 16, base - 148)
	for (const [name, time] of marks) {
		bar(x(time), base - 190, 1, 190, '#667685')
		label(name, x(time) + 4, base - 172)
	}
	const intervals = frames.slice(1).map((t, i) => t - frames[i])
	intervals.forEach((ms, i) => {
		const h = Math.min(ms, 100) * 1.35
		bar(x(frames[i]), base - h, 3, h, ms > 33 ? '#d44e24' : '#146996')
	})
	label('超过 33 ms 的间隔以红色标出，高度在 100 ms 封顶。计时含分析器开销。', 16, base + 53)
	svg.push('</svg>')
	writeFileSync(join(out, 'timing.svg'), svg.join('\n'))
	writeFileSync(join(out, 'timing.json'), JSON.stringify({ resources, frames, marks, stats }))
	console.log(
		'Trace',
		JSON.stringify({
			stats,
			frames: frames.length,
			over33: intervals.filter((ms) => ms > 33).length,
			max: Math.max(...intervals),
		}),
	)
	await p.context().close()
}
// Under reduced motion every camera action takes exactly one frame. Hide
// labels in this probe so a changed overlay cannot mask a stale GL image.
async function paint(person) {
	assert.ok(['chromium', 'webkit'].includes(ENGINE))
	const missed = []
	for (const [width, height, quality] of [
		[390, 844, 'eco'],
		[320, 640, 'eco'],
		[1366, 820, 'eco'],
		[1366, 820, 'standard'],
	]) {
		const p = await open(person, width, height, { quality, reduced: true })
		const region = p.locator('[data-terrain="3d"]')
		const canvas = region.locator('canvas')
		await canvas.waitFor()
		await p.addStyleTag({ content: '.terrain > :not(.surface){opacity:0!important}' })
		await p.waitForTimeout(330)
		const tag = 'terrain-' + width + '-' + quality
		const snap = (step) => canvas.screenshot({ path: join(out, tag + '-' + step + '.png') })
		const camera = await canvas.evaluate((node) => {
			const gl = node.getContext('webgl2')
			const clear = gl.clear.bind(gl)
			window.draws = 0
			gl.clear = (...args) => {
				window.draws++
				return clear(...args)
			}
			const { antialias, preserveDrawingBuffer } = gl.getContextAttributes()
			return { width: node.width, height: node.height, antialias, preserveDrawingBuffer }
		})
		const start = await snap('start')
		const act = async (node, step) => {
			const before = await p.evaluate(() => window.draws)
			if (width < 600) await node.tap()
			else await node.click()
			await p.waitForFunction((count) => window.draws > count, before)
			await p.waitForTimeout(280)
			assert.equal((await p.evaluate(() => window.draws)) - before, 1)
			return snap(step)
		}
		const top = await act(btn(region, '俯视'), 'overhead')
		const home = await act(btn(region, '归位'), 'home')
		const focus = await act(region.locator('[data-station-index="1"]'), 'focus')
		const ok = { changed: !top.equals(start), restored: home.equals(start), selected: !focus.equals(home) }
		console.log(tag, JSON.stringify({ ...camera, ...ok }))
		if (Object.values(ok).includes(false)) missed.push(tag)
		await p.context().close()
	}
	assert.deepEqual(missed, [])
}
try {
	if (SUITE === 'plates') await relief()
	else {
		const person = await setup()
		if (SUITE === 'visual') await visual(person)
		else if (['actions', 'unload'].includes(SUITE)) await actions(person)
		else if (SUITE === 'failure') await failure(person)
		else if (['profile', 'baseline'].includes(SUITE)) await profile(person)
		else if (SUITE === 'video') await video(person)
		else if (SUITE === 'stress') await stress(person)
		else if (SUITE === 'roles') await roles(person)
		else if (SUITE === 'interaction') await interaction(person)
		else if (SUITE === 'trace') await trace(person)
		else if (SUITE === 'paint') await paint(person)
		else throw Error('Unknown suite')
	}
	assert.deepEqual(errors, [])
} finally {
	await browser.close()
}
