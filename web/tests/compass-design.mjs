/** The isolated launcher in docs/rewrite/COMPASS-CHECKS.md restores
 * synthetic reference data to a new lab database before each run. */
import assert from 'node:assert/strict'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { randomBytes } from 'node:crypto'
import { chromium, firefox, webkit, expect as playwrightExpect } from '@playwright/test'

const { LAB_DATABASE, LAB_ORIGIN: url, COMPASS_EVIDENCE: out, ENGINE, SUITE } = process.env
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

const btn = (loc, name) => loc.getByRole('button', { name, exact: true })
const kinds = ['principle', 'vision', 'action', 'memory', 'note']
const captions = ['原则', '理想', '行动纲领', '记忆', '札记']
const specimens = [
	['衡量距离的三条原则', '看清方向，也要给误差留下余地。'],
	['修一座夜间观测站', '屋顶留一席位置，给每个初次望向星空的人。'],
	['搭建山口的双筒望远镜', '先找平支架，然后调整两侧目镜的焦距。'],
	['那晚的雪线和火车', '列车离开隧道，窗上第一次映出整条银河。'],
	['月光藏在潮汐表里', '把每次潮水抵达的石阶重新编号。'],
	['如何校准旧地图', '每个标记都要注明观测时刻。'],
	['沿海岸线建一座图书馆', '把旅行的故事送到下一个港口。'],
	['重新走一遍桥下的路', '带上记录仪和一卷测距绳。'],
	['南岸渡船的最后一班', '汽笛响过三次，船离开灯塔。'],
	['星历与早潮的关系', '这页只记下亲眼见到的事。'],
	['交接观测记录', '先核对时间，再检查仪器状态。'],
]
async function setup() {
	const person = await account('Meridian')
	const { api } = person
	const title = '夜航手册'
	const main = await api('/compass/spaces', {
		title,
		theme: 'aurora',
		motto: '从北岸灯塔到雪线，记下每一次观测与选择。',
		introduction: '<p>写给现在和未来的自己。</p>',
	})
	const path = '/compass/spaces/' + main.id
	const rows = []
	for (const [i, [name, quote]] of specimens.entries()) {
		const row = await api(path + '/entries', {
			title: name,
			quote,
			pinned: i === 0,
			kind: kinds[i % 5],
			theme: i < 5 ? 'inherit' : ['aurora', 'solar', 'nebula', 'ink'][i % 4],
			state: 'active',
			category: i % 2 ? '观测记录' : '航行',
			tags: ['札本', '冬季'],
			content:
				'<h2>沿岸观测</h2><p>' +
				quote +
				'</p><p>沿着桥墩的刻度从低处向上读数，把风向、潮位和出发时间写在同一页。</p>',
		})
		rows.push(row)
	}
	return { ...person, path, main, rows }
}
// Reuse a single in-memory login per synthetic actor, including the viewport matrix.
const sessions = new WeakMap()
async function open(
	person,
	width,
	height,
	{ en = false, tone = 'light', block = false, mode, weak = false, reduced = false, record = false } = {},
) {
	const context = await browser.newContext({
		storageState: sessions.get(person.auth),
		locale: en ? 'en-US' : 'zh-CN',
		viewport: { width, height },
		hasTouch: width < 600,
		isMobile: width < 600 && ENGINE !== 'firefox',
		timezoneId: 'Asia/Shanghai',
		serviceWorkers: 'block',
		reducedMotion: reduced ? 'reduce' : 'no-preference',
		recordVideo: record ? { dir: out, size: { width, height } } : undefined,
	})
	if (!sessions.has(person.auth)) {
		const login = await context.request.post(url + '/api/v2/login', { data: person.auth })
		assert.equal(login.status(), 200)
	}
	const p = await context.newPage()
	p.setDefaultTimeout(20000)
	p.on('pageerror', (e) => errors.push(/^[A-Za-z ]{1,40}$/.test(e.name) ? e.name : 'PageError'))
	p.on('request', (req) => {
		const target = new URL(req.url())
		if (target.origin !== url && !['data:', 'blob:'].includes(target.protocol)) errors.push('external')
	})
	await p.addInitScript(
		({ id, tone, mode, block, weak, en, natural }) => {
			if (natural) return
			if (mode) localStorage.setItem('astering.ui.terrain.' + id + '.quality', mode)
			if (en)
				for (const lang of ['auto', 'en', 'zh-CN'])
					localStorage.setItem('astering.ui.person.' + id + '.lang.' + lang, 'en')
			for (const theme of ['auto', 'light', 'dark', 'stars'])
				localStorage.setItem('astering.ui.person.' + id + '.theme.' + theme, tone)
			const connection = Object.assign(new EventTarget(), {
				effectiveType: weak ? '2g' : '4g',
				saveData: false,
			})
			Object.defineProperty(navigator, 'connection', { value: connection })
			Object.defineProperty(navigator, 'hardwareConcurrency', { value: 8 })
			Object.defineProperty(navigator, 'deviceMemory', { value: 8 })
			window.webglDenied = block
			window.glAttempts = 0
			window.metrics = {
				draws: 0,
				programs: 0,
				buffers: 0,
				chartUploads: 0,
				chartReleases: 0,
				contexts: 0,
				lost: 0,
			}
			const m = window.metrics
			const seen = new WeakSet()
			const maps = new WeakSet()
			const base = HTMLCanvasElement.prototype.getContext
			HTMLCanvasElement.prototype.getContext = function (name, ...args) {
				if (name === 'webgl2') {
					window.glAttempts++
					if (window.webglDenied) return null
				}
				const gl = base.call(this, name, ...args)
				if (name === 'webgl2' && gl && !seen.has(gl)) {
					seen.add(gl)
					m.contexts++
					this.addEventListener('webglcontextlost', () => m.lost++)
				}
				return gl
			}
			if (typeof WebGL2RenderingContext !== 'undefined') {
				const gl = WebGL2RenderingContext.prototype
				for (const [name, key, delta] of [
					['clear', 'draws', 1],
					['createBuffer', 'buffers', 1],
					['deleteBuffer', 'buffers', -1],
					['createProgram', 'programs', 1],
					['deleteProgram', 'programs', -1],
				]) {
					const next = gl[name]
					gl[name] = function (...args) {
						m[key] += delta
						return next.apply(this, args)
					}
				}
				for (const name of ['texSubImage2D', 'texImage2D']) {
					const upload = gl[name]
					gl[name] = function (...args) {
						if (args.some((a) => a instanceof HTMLCanvasElement)) {
							const map = this.getParameter(this.TEXTURE_BINDING_2D)
							if (map && !maps.has(map)) {
								maps.add(map)
								m.chartUploads++
							}
						}
						return upload.apply(this, args)
					}
				}
				const release = gl.deleteTexture
				gl.deleteTexture = function (map) {
					if (maps.delete(map)) m.chartReleases++
					return release.call(this, map)
				}
			}
		},
		{ id: person.me.id, tone, mode, block, weak, en, natural: SUITE === 'touch-video' },
	)
	await p.goto(url + person.path, { waitUntil: 'domcontentloaded' })
	await p.locator('.poster .launch').waitFor()
	await expect(p.locator('.cs .archive [data-entry]')).toHaveCount(person.rows.length)
	// The initial navigation refreshes the session cookie.
	sessions.set(person.auth, { cookies: await context.cookies(), origins: [] })
	return p
}
async function shot(p, tag, strict = true) {
	await p.evaluate(() => document.fonts.ready)
	await p.waitForTimeout(140)
	await p.screenshot({ path: join(out, tag + '.png') })
	const info = await p.evaluate(() => {
		const failed = []
		for (const e of document.querySelectorAll(
			'body,.cs,.cs-page,.cs-inner,.poster,.instrument,.scope,.selectors,.tools,.archive,.rail,.key,.find,.type,.results,.feature,.cs .item,.cs .body',
		)) {
			if (e.clientWidth > 0 && e.scrollWidth - e.clientWidth > 2)
				failed.push(e.classList[0] + ':' + (e.scrollWidth - e.clientWidth))
		}
		const first = (s) => document.querySelector(s)?.getBoundingClientRect()
		const map = first('.instrument canvas.ready,.instrument .still')
		const tools = first('.instrument .tools')
		if (map && tools && innerWidth <= 680 && map.bottom > tools.top + 1)
			failed.push('Map touch tools overlap')
		return {
			failed,
			mode: document.querySelector('.instrument')
				? document.querySelector('canvas.ready')
					? '3d'
					: 'static'
				: 'poster',
			field: map && [Math.round(map.width), Math.round(map.height)],
			preview: Math.round(first('[data-lens-entry] strong')?.top ?? 0),
			entry: Math.round(first('[data-entry]')?.top ?? 0),
			viewport: [innerWidth, innerHeight],
		}
	})
	console.log(tag, JSON.stringify(info))
	if (strict) assert.deepEqual(info.failed, [])
}
async function expand(p, en = false) {
	await p.locator('.poster .launch').click()
	await p.locator('.instrument').waitFor()
	const live = p.locator('.instrument canvas.ready')
	await live
		.or(btn(p, en ? 'Enable 3D' : '打开三维星图仪'))
		.first()
		.waitFor()
	return !!(await live.count())
}
async function visual(person, baseline = false) {
	for (const [width, height, opts] of [
		[1440, 900, {}],
		[390, 844, {}],
		[320, 640, { en: true, tone: 'stars' }],
	]) {
		const p = await open(person, width, height, opts)
		const atlas = p.locator('.instrument')
		await shot(p, width + '-poster', !baseline)
		assert.equal(await p.evaluate(() => window.glAttempts), 0)
		const live = await expand(p, opts.en)
		if (ENGINE === 'chromium') assert.equal(live, true)
		await shot(p, width + '-initial', !baseline)
		await atlas.evaluate((n) => n.scrollIntoView({ block: 'center' }))
		if (live) {
			await btn(atlas, opts.en ? 'Explode' : '拆解').click()
			await p.waitForTimeout(750)
			await shot(p, width + '-explode', !baseline)
		}
		await atlas.locator('.selectors button').first().click()
		await expect(p.locator('[data-entry]')).toHaveCount(3)
		await p.waitForTimeout(450)
		await shot(p, width + '-selected', !baseline)
		await p.context().close()
	}
}
async function verifyPreview(p, person, kind, index = 0) {
	const count = kind ? person.rows.filter((r) => r.kind === kind).length : person.rows.length
	const rows = p.locator('.cs .archive [data-entry]')
	await expect(rows).toHaveCount(count)
	const selected = p.locator('.instrument .selectors button[aria-pressed=true]')
	await expect(selected).toHaveCount(1)
	await expect(selected).toContainText(kind ? captions[kinds.indexOf(kind)] : '全部')
	const id = Number(await rows.nth(index).getAttribute('data-entry'))
	const match = person.rows.find((row) => row.id === id)
	assert.ok(match)
	if (kind) assert.equal(match.kind, kind)
	const preview = p.locator('[data-lens-entry]')
	await expect(preview).toHaveAttribute('data-lens-entry', String(id))
	await expect(preview.locator('strong')).toHaveText(match.title)
	await expect(preview.locator('.excerpt')).toContainText(match.quote)
	await expect(p.locator('.instrument .heading span')).toContainText(count + ' 篇匹配')
	assert.equal(new URL(p.url()).searchParams.get('kind') || '', kind)
	return match
}
async function dragScene(p) {
	const canvas = p.locator('.instrument canvas.ready')
	const box = await canvas.boundingBox()
	assert.ok(box)
	const x = box.x + box.width * 0.42,
		y = box.y + box.height * 0.52
	await p.mouse.move(x, y)
	await p.mouse.down()
	await p.mouse.move(x + box.width * 0.23, y + box.height * 0.11, { steps: 9 })
	await p.mouse.up()
	await p.waitForTimeout(540)
}
async function chooseLabel(p, i) {
	const svg = p.locator('.leaders g').nth(i)
	await expect(svg).toBeVisible()
	const label = svg.locator('rect')
	const rect = await label.boundingBox()
	assert.ok(rect)
	await p.mouse.click(rect.x + rect.width / 2, rect.y + rect.height / 2)
}
async function actions(person) {
	const p = await open(person, 1440, 900)
	const atlas = p.locator('.instrument')
	const choices = atlas.locator('.selectors button')
	const details = []
	const lists = []
	p.on('request', (req) => {
		const path = new URL(req.url()).pathname
		if (/\/compass\/entries\/\d+$/.test(path)) details.push(path)
		if (/\/compass\/spaces\/\d+\/entries$/.test(path)) lists.push(path)
	})
	const live = await expand(p)
	if (ENGINE === 'chromium') assert.equal(live, true)
	await verifyPreview(p, person, '')
	await expect(atlas.getByRole('button', { name: /原则/ })).toHaveCount(1)
	await choices.first().focus()
	await p.keyboard.press('ArrowLeft')
	await expect(choices.last()).toBeFocused()
	await p.keyboard.press('ArrowRight')
	await expect(choices.first()).toBeFocused()
	await p.keyboard.press('Enter')
	await verifyPreview(p, person, 'principle')
	for (let i = 1; i < kinds.length; i++) {
		await choices.nth(i).click()
		await verifyPreview(p, person, kinds[i])
	}
	await choices.last().click()
	await verifyPreview(p, person, '')
	if (live) {
		for (let i = 0; i < 5; i++) {
			await chooseLabel(p, i)
			await verifyPreview(p, person, kinds[i])
		}
		await btn(atlas, '拆解').click()
		await btn(atlas, '合拢').click()
		await btn(atlas, '拆解').click()
		await btn(atlas, '放大').click()
		await btn(atlas, '放大').press('ArrowRight')
		await dragScene(p)
		await shot(p, 'dragged')
		await chooseLabel(p, 2)
		await verifyPreview(p, person, 'action')
		await btn(atlas, '缩小').click()
		await btn(atlas, '复位').click()
		await btn(atlas, '拆解').click()
	}
	await choices.first().click()
	await verifyPreview(p, person, 'principle')
	const count = lists.length
	const nearby = atlas.locator('[data-lens-option]')
	await expect(nearby).toHaveCount(2)
	await nearby.last().click()
	await verifyPreview(p, person, 'principle', 2)
	await nearby.first().press('Enter')
	await verifyPreview(p, person, 'principle')
	await btn(atlas, '下一篇预览').click()
	await verifyPreview(p, person, 'principle', 1)
	await btn(atlas, '下一篇预览').click()
	await verifyPreview(p, person, 'principle', 2)
	await expect(btn(atlas, '下一篇预览')).toHaveAttribute('aria-disabled', 'true')
	await btn(atlas, '上一篇预览').click()
	const row = await verifyPreview(p, person, 'principle', 1)
	assert.equal(lists.length, count)
	assert.equal(details.length, 0)
	await btn(atlas, '阅读全文').click()
	await expect(p.locator('article')).toContainText(row.quote)
	assert.equal(details.at(-1), '/api/v2/compass/entries/' + row.id)
	await shot(p, 'reading')
	await btn(p, '书库').click()
	await verifyPreview(p, person, 'principle', 1)
	if (live) await expect(btn(atlas, '合拢')).toHaveAttribute('aria-pressed', 'true')
	await shot(p, 'back')
	if (live) {
		await btn(atlas, '切换到平面').click()
		await expect(atlas.locator('canvas')).toHaveCount(0)
		await expect(atlas.locator('.still')).toBeVisible()
		await verifyPreview(p, person, 'principle', 1)
	}
	await choices.last().click()
	await verifyPreview(p, person, '')
	const search = p.locator('.find [type=search]')
	await search.fill('不可能存在的观测笔记')
	await expect(atlas.locator('.preview')).toContainText('没有匹配的条目')
	await expect(atlas.locator('[data-lens-entry]')).toHaveCount(0)
	await expect(p.locator('[data-entry]')).toHaveCount(0)
	await shot(p, 'empty')
	await search.fill('')
	await verifyPreview(p, person, '')
	await p.locator('.kind button').last().click()
	await verifyPreview(p, person, 'note')
	await btn(p.locator('.layout'), '列表').click()
	await expect(p.locator('.archive [data-print]')).toHaveCount(0)
	await verifyPreview(p, person, 'note')
	await btn(p.locator('.layout'), '图册').click()
	await expect(p.locator('.archive [data-print]')).toHaveCount(2)
	await p.locator('.poster .launch').click()
	await expect(atlas).toHaveCount(0)
	const active = await expand(p)
	assert.equal(active, live)
	if (live) await expect(btn(atlas, '拆解')).toBeVisible()
	await p.context().close()
	console.log(
		'actions',
		JSON.stringify({ live, layerCount: 5, detailRequests: details.length, listRequests: lists.length }),
	)
}
const measures = (p) => p.evaluate(() => ({ ...window.metrics, glAttempts: window.glAttempts }))
async function fallback(person) {
	for (const [name, opts] of [
		['offline-device', { weak: true }],
		['quiet', { reduced: true }],
		['disabled', { mode: 'static' }],
		['no-gl', { block: true }],
	]) {
		const p = await open(person, name === 'quiet' ? 320 : 1366, name === 'quiet' ? 640 : 820, opts)
		const atlas = p.locator('.instrument')
		await p.locator('.poster .launch').click()
		await atlas.locator('.still').waitFor()
		await atlas.locator('.still button').nth(1).click()
		await verifyPreview(p, person, 'vision')
		const enable = btn(atlas, '打开三维星图仪')
		if (name === 'disabled') await expect(enable).toHaveCount(0)
		else await enable.waitFor()
		await shot(p, name)
		const m = await measures(p)
		assert.equal(m.contexts, 0)
		if (!opts.block) {
			assert.equal(m.glAttempts, 0)
			const loaded = await p.evaluate(
				() =>
					performance
						.getEntriesByType('resource')
						.filter((item) => /\/(three\.module|orrery)-/.test(item.name)).length,
			)
			assert.equal(loaded, 0)
		}
		await btn(atlas, '下一篇预览').click()
		await verifyPreview(p, person, 'vision', 1)
		if (name !== 'disabled' && ENGINE === 'chromium') {
			await p.evaluate(() => (window.webglDenied = false))
			await enable.click()
			await atlas.locator('canvas.ready').waitFor()
			await verifyPreview(p, person, 'vision', 1)
			if (opts.reduced) {
				await p.waitForTimeout(500)
				const start = (await measures(p)).draws
				await btn(atlas, '拆解').click()
				await p.waitForTimeout(650)
				assert.equal((await measures(p)).draws - start, 1)
			}
			if (opts.block) {
				await atlas
					.locator('canvas.ready')
					.evaluate((el) => el.getContext('webgl2').getExtension('WEBGL_lose_context').loseContext())
				await enable.waitFor()
				await verifyPreview(p, person, 'vision', 1)
				await enable.click()
				await atlas.locator('canvas.ready').waitFor()
				await verifyPreview(p, person, 'vision', 1)
				await shot(p, 'recovered')
			}
		}
		await p.context().close()
	}
	for (const chunk of ['StarLens', 'orrery']) {
		const p = await open(person, 320, 640)
		await p.route('**/assets/' + chunk + '-*.js', (route) => route.abort('failed'))
		await p.locator('.poster .launch').click()
		if (chunk === 'StarLens') {
			await expect(p.locator('.cs .issue')).toContainText('星图仪加载失败')
			await p.locator('.kind button').last().click()
			await expect(p.locator('[data-entry]')).toHaveCount(2)
		} else {
			await btn(p.locator('.instrument'), '打开三维星图仪').waitFor()
			await p.locator('.instrument .selectors button').last().click()
			await verifyPreview(p, person, '')
		}
		await shot(p, chunk + '-failed')
		await p.context().close()
	}
}
async function setHidden(p, value) {
	await p.evaluate((hidden) => {
		Object.defineProperty(document, 'hidden', { value: hidden, configurable: true })
		document.dispatchEvent(new Event('visibilitychange'))
	}, value)
}
async function release(p) {
	await p.waitForFunction(() => window.metrics.contexts === window.metrics.lost)
	const m = await measures(p)
	assert.equal(m.buffers, 0)
	assert.equal(m.programs, 0)
	assert.equal(m.chartUploads, m.chartReleases)
	return m
}
async function lifecycle(person) {
	assert.equal(ENGINE, 'chromium')
	const p = await open(person, 1366, 820)
	const atlas = p.locator('.instrument'),
		live = atlas.locator('canvas.ready')
	assert.equal(await expand(p), true)
	await btn(atlas, '拆解').click()
	await btn(atlas, '放大').click()
	await p.waitForTimeout(820)
	const start = await measures(p)
	assert.equal(start.contexts, 1)
	assert.equal(start.chartUploads, 1)
	await p.waitForTimeout(920)
	assert.equal((await measures(p)).draws, start.draws)
	await setHidden(p, true)
	await expect(live).toHaveCount(0)
	await expect(atlas.locator('.still')).toBeVisible()
	console.log('hidden', JSON.stringify(await release(p)))
	await setHidden(p, false)
	await live.waitFor()
	await expect(btn(atlas, '合拢')).toHaveAttribute('aria-pressed', 'true')
	await p.locator('.cs-page').evaluate((el) => (el.scrollTop = el.scrollHeight))
	await expect(live).toHaveCount(0)
	console.log('offscreen', JSON.stringify(await release(p)))
	await p.locator('.cs-page').evaluate((el) => (el.scrollTop = 0))
	await live.waitFor()
	for (const speed of ['3g', '4g']) {
		await p.evaluate((effectiveType) => {
			navigator.connection.effectiveType = effectiveType
			navigator.connection.dispatchEvent(new Event('change'))
		}, speed)
		if (speed === '3g') {
			await btn(atlas, '打开三维星图仪').waitFor()
			await release(p)
		} else await live.waitFor()
	}
	await btn(atlas, '切换到平面').press('Enter')
	await expect(btn(atlas, '打开三维星图仪')).toBeFocused()
	await expect(live).toHaveCount(0)
	console.log('flat', JSON.stringify(await release(p)))
	await btn(atlas, '打开三维星图仪').press('Enter')
	await live.waitFor()
	await expect(btn(atlas, '切换到平面')).toBeFocused()
	await p.locator('.poster .launch').click()
	await expect(atlas).toHaveCount(0)
	console.log('closed', JSON.stringify(await release(p)))
	await p.context().close()
}
async function layouts(person) {
	const cases = [
		[2560, 1440, 100, 'light', 'aurora'],
		[1920, 1080, 100, 'stars', 'ink'],
		[1366, 768, 125, 'light', 'solar'],
		[1280, 720, 150, 'dark', 'aurora'],
		[1024, 768, 100, 'stars', 'nebula'],
		[844, 390, 100, 'light', 'aurora'],
		[768, 1024, 125, 'light', 'solar'],
		[430, 932, 100, 'dark', 'aurora'],
		[390, 844, 150, 'light', 'ink'],
		[360, 780, 100, 'light', 'nebula'],
		[320, 568, 200, 'stars', 'aurora'],
		[320, 640, 100, 'light', 'solar'],
	]
	const presets = { aurora: person }
	for (const theme of ['ink', 'nebula', 'solar']) {
		const main = await person.api('/compass/spaces', {
			title: theme === 'ink' ? '从海岸线到北极圈的日常观测档案'.repeat(3) : '沿岸观测计划',
			motto: '从北岸灯塔到雪线，记下每一次观测与选择。',
			theme,
		})
		const path = '/compass/spaces/' + main.id
		const rows = [
			await person.api(path + '/entries', {
				title: theme === 'ink' ? 'CoastalObservation_0745'.repeat(8) : '远行前的观测笔记',
				kind: 'principle',
				theme: 'inherit',
				state: 'active',
				category: '冰川与山川观测'.repeat(8),
				content: '<p>一截闪烁的光，指向山谷的北方。'.repeat(10) + '</p>',
			}),
		]
		presets[theme] = { ...person, main, path, rows }
	}
	for (const [width, height, zoom, tone, theme] of cases) {
		const tag = 'layout-' + width + '-' + height + '-' + zoom + '-' + theme
		const p = await open(presets[theme], width, height, { mode: 'static', tone, en: true })
		if (zoom !== 100) await p.addStyleTag({ content: 'html {font-size:' + zoom + '%!important}' })
		const atlas = p.locator('.instrument')
		await shot(p, tag + '-poster')
		await p.locator('.poster .launch').click()
		await atlas.locator('.still button').first().waitFor()
		await atlas.locator('.still button').first().click()
		await expect(atlas.locator('.selectors button').first()).toHaveAttribute('aria-pressed', 'true')
		await expect(atlas.locator('.preview strong')).toBeVisible()
		await shot(p, tag)
		if (width <= 430) {
			const targets = await atlas.locator('.selectors button,.still button').evaluateAll((buttons) =>
				buttons.map((button) => {
					const rect = button.getBoundingClientRect()
					const r = document.createRange()
					r.selectNodeContents(button.querySelector('span') ?? button)
					return { width: rect.width, height: rect.height, line: r.getBoundingClientRect().height }
				}),
			)
			assert.ok(targets.every((t) => t.width >= 44 && t.height >= 44))
			if (zoom === 100) assert.ok(targets.every((t) => t.line < 26))
			const clipped = await atlas
				.locator('.still button span')
				.evaluateAll((labels) =>
					labels.some(
						(node) => node.scrollHeight > node.clientHeight + 1 || node.scrollWidth > node.clientWidth + 1,
					),
				)
			assert.equal(clipped, false)
		}
		await btn(atlas, 'Read entry').scrollIntoViewIfNeeded()
		await shot(p, tag + '-detail')
		if (width === 1280 && ENGINE === 'chromium') {
			await p.emulateMedia({ forcedColors: 'active' })
			await shot(p, tag + '-contrast')
		}
		await p.context().close()
	}
}
async function permissions(owner) {
	const visitor = await account('Watcher')
	const team = await owner.api('/teams', { name: '近岸观测组' })
	const roster = '/teams/' + team.id + '/members'
	await owner.api(roster, { username: visitor.me.username })
	const main = await owner.api('/compass/spaces', { team_id: team.id, theme: 'ink', title: '近岸观测记录' })
	const path = '/compass/spaces/' + main.id
	const rows = [
		await owner.api(path + '/entries', {
			title: '堤岸刻度记录',
			theme: 'inherit',
			kind: 'principle',
			state: 'active',
			content: '<p>第三根标杆下的水位仍需复核。</p>',
		}),
	]
	const p = await open({ ...visitor, path, rows }, 1366, 820)
	const atlas = p.locator('.instrument')
	const live = await expand(p)
	await expect(atlas.locator('.preview strong')).toHaveText(rows[0].title)
	await expect(atlas.locator('.excerpt')).toContainText('标杆下的水位')
	await owner.api(roster + '/' + visitor.me.username, undefined, 'DELETE')
	const denied = p.waitForResponse(
		(r) => new URL(r.url()).pathname === '/api/v2' + path + '/entries' && [403, 404].includes(r.status()),
	)
	await atlas.locator('.selectors button').first().click()
	console.log('membership revoked', (await denied).status())
	await expect(p.locator('.instrument,.archive,[data-lens-entry],[data-entry]')).toHaveCount(0)
	await expect(p.locator('.cs')).not.toContainText('堤岸刻度记录')
	await expect(p.locator('.cs')).not.toContainText('标杆下的水位')
	await expect(p.locator('.cs')).not.toContainText(main.title)
	await expect(btn(p, '写条目')).toHaveCount(0)
	await shot(p, 'revoked')
	if (live) await release(p)
	await owner.api(roster, { username: visitor.me.username })
	await btn(p.locator('.cs'), '重试').click()
	await expect(p.locator('.cs')).toContainText(main.title)
	await expect(btn(p, '写条目')).toBeVisible()
	await expect(p.locator('.instrument')).toHaveCount(0)
	await expect(p.locator('[data-entry]')).toHaveCount(1)
	await shot(p, 'restored')
	await p.context().close()
}
// Auxiliary trace only. Profiling perturbs timings, so keep it out of journeys.
async function trace(person) {
	assert.equal(ENGINE, 'chromium')
	const p = await open(person, 1440, 900)
	await expect(p.locator('.poster .launch')).toBeVisible()
	const cdp = await p.context().newCDPSession(p)
	await cdp.send('Performance.enable')
	await cdp.send('Profiler.enable')
	await cdp.send('Profiler.start')
	await p.evaluate(() => {
		window.samples = []
		const draw = (t) => {
			window.samples.push(t)
			window.frameID = requestAnimationFrame(draw)
		}
		window.frameID = requestAnimationFrame(draw)
	})
	const marks = []
	for (const title of ['星图仪', '拆解', '放大', '复位', '切换到平面']) {
		marks.push([title, await p.evaluate(() => performance.now())])
		await btn(p, title).click()
		if (title === '星图仪') await p.locator('.instrument canvas.ready').waitFor()
		await p.waitForTimeout(800)
	}
	const { profile } = await cdp.send('Profiler.stop')
	for (const { callFrame: f } of profile.nodes) {
		// Do not retain local origins, private routes, query parameters or evaluated scripts.
		f.url = f.url.match(/\/assets\/[\w.-]+\.js$/)?.[0] ?? ''
		if (!f.url && !/^\([\w ]+\)$/.test(f.functionName)) f.functionName = '(browser)'
	}
	writeFileSync(join(out, 'orrery.cpuprofile'), JSON.stringify(profile))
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
		return { frames: window.samples.map(Math.round), resources }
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
	label('Astering · 星图网络请求和动画帧间隔 · Chromium 本机采样', 16, 23)
	for (let t = 0; t < span; t += Math.ceil(span / 7500) * 500) {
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
async function touchVideo(person) {
	assert.equal(ENGINE, 'chromium')
	const width = Number(process.env.COMPASS_WIDTH)
	assert.ok([320, 390].includes(width))
	const p = await open(person, width, width === 320 ? 640 : 844, { record: true })
	const atlas = p.locator('.instrument')
	const trigger = p.locator('.poster .launch')
	const canvas = atlas.locator('canvas.ready')
	const clip = p.video()
	const log = []
	const navigations = []
	const writes = []
	p.on('framenavigated', (frame) => {
		if (frame === p.mainFrame()) navigations.push(new URL(frame.url()).pathname)
	})
	p.on('request', (req) => {
		if (req.isNavigationRequest() || !['HEAD', 'GET', 'OPTIONS'].includes(req.method()))
			writes.push(req.method())
	})
	const doc = await p.evaluateHandle(() => document)
	async function mark(tag) {
		await p.waitForTimeout(720)
		await shot(p, String(log.length + 1).padStart(2, '0') + '-' + tag)
		const state = await p.evaluate(() => ({
			width: document.documentElement.clientWidth,
			total: document.documentElement.scrollWidth,
			offset: scrollY,
			canvas: document.querySelectorAll('.instrument canvas.ready').length,
			step: document.querySelector('[data-lens-entry]')?.getAttribute('data-lens-entry') ?? null,
			touches: window.asteringStarTouches ?? 0,
		}))
		assert.ok(state.total <= state.width + 1)
		log.push({ tag, ...state })
		console.log(tag, state.touches)
	}
	await p.evaluate(() => {
		window.asteringStarTouches = 0
		document.addEventListener(
			'pointerdown',
			(event) => {
				if (event.isTrusted && event.pointerType === 'touch') window.asteringStarTouches++
			},
			{ capture: true },
		)
	})
	try {
		await mark('library')
		await trigger.tap()
		await atlas.waitFor()
		await canvas.or(btn(atlas, '打开三维星图仪')).first().waitFor()
		if (!(await canvas.count())) await btn(atlas, '打开三维星图仪').tap()
		await canvas.waitFor()
		await mark('instrument')
		await atlas.locator('.selectors button').nth(2).tap()
		await verifyPreview(p, person, 'action')
		await mark('selected')
		await btn(atlas, '拆解').tap()
		await expect(btn(atlas, '合拢')).toHaveAttribute('aria-pressed', 'true')
		await mark('expanded')
		const area = await canvas.boundingBox()
		assert.ok(area && area.width > 126)
		const cdp = await p.context().newCDPSession(p)
		const move = async (type, fraction) =>
			cdp.send('Input.dispatchTouchEvent', {
				type,
				touchPoints:
					type === 'touchEnd'
						? []
						: [
								{
									x: area.x + area.width * fraction,
									y: area.y + area.height * 0.49,
									id: 1,
								},
							],
			})
		const original = await canvas.screenshot()
		await move('touchStart', 0.28)
		for (let i = 1; i <= 14; i++) {
			await move('touchMove', 0.28 + i * 0.03)
			await p.waitForTimeout(25)
		}
		await move('touchEnd', 0)
		await cdp.detach()
		await mark('turned')
		assert.ok(!(await canvas.screenshot()).equals(original), 'touch drag changes the projected scene')
		await btn(atlas, '下一篇预览').tap()
		const selected = await verifyPreview(p, person, 'action', 1)
		await mark('next')
		const beforeRead = p.url()
		await btn(atlas, '阅读全文').tap()
		const article = p.locator('[data-print-entry]')
		await expect(article).toContainText(selected.title)
		await expect(article).toContainText('沿着桥墩的刻度从低处向上读数')
		const header = p.locator('.cs-head')
		await expect(btn(header, '书库')).toBeVisible()
		await expect(btn(header, '返回')).toHaveCount(0)
		await mark('reading')
		await p.waitForTimeout(1300)
		await btn(p, '书库').tap()
		await verifyPreview(p, person, 'action', 1)
		assert.equal(p.url(), beforeRead)
		await expect(btn(atlas, '合拢')).toHaveAttribute('aria-pressed', 'true')
		await mark('returned')
		await btn(atlas, '复位').tap()
		await mark('reset')
		await btn(atlas, '切换到平面').tap()
		await atlas.locator('.still').waitFor()
		await expect(canvas).toHaveCount(0)
		await mark('static')
		await atlas.locator('.still button').nth(3).tap()
		await verifyPreview(p, person, 'memory')
		await mark('memory')
		await btn(atlas, '打开三维星图仪').tap()
		await canvas.waitFor()
		await mark('restored')
		assert.ok(log.at(-1).touches >= 11)
		assert.equal(await doc.evaluate((d) => d === document), true)
		assert.deepEqual(writes, [])
		assert.deepEqual(errors, [])
		writeFileSync(join(out, 'steps.json'), JSON.stringify({ log, navigations, writes }, null, 2))
	} catch (error) {
		await p.screenshot({ path: join(out, 'stop.png') }).catch(() => {})
		throw error
	} finally {
		await p.context().close()
	}
	await clip.saveAs(join(out, 'compass.webm'))
	await clip.delete()
}
async function video(person) {
	assert.equal(ENGINE, 'chromium')
	const p = await open(person, 1440, 900, { record: true })
	const clip = p.video()
	const atlas = p.locator('.instrument')
	await p.waitForTimeout(1000)
	assert.equal(await expand(p), true)
	await p.waitForTimeout(920)
	await chooseLabel(p, 2)
	await verifyPreview(p, person, 'action')
	await p.waitForTimeout(800)
	await btn(atlas, '拆解').click()
	await p.waitForTimeout(960)
	await btn(atlas, '放大').click()
	await p.waitForTimeout(720)
	await dragScene(p)
	await p.waitForTimeout(480)
	await atlas.locator('[data-lens-option]').first().click()
	await verifyPreview(p, person, 'action', 1)
	await p.waitForTimeout(740)
	await btn(atlas, '阅读全文').click()
	await expect(p.locator('article')).toBeVisible()
	await p.waitForTimeout(1120)
	await btn(p, '书库').click()
	await verifyPreview(p, person, 'action', 1)
	await expect(btn(atlas, '合拢')).toHaveAttribute('aria-pressed', 'true')
	await p.waitForTimeout(850)
	await btn(atlas, '复位').click()
	await p.waitForTimeout(940)
	await btn(atlas, '切换到平面').click()
	await p.waitForTimeout(850)
	await atlas.locator('.still button').nth(3).click()
	await verifyPreview(p, person, 'memory')
	await p.waitForTimeout(920)
	await btn(atlas, '打开三维星图仪').click()
	await atlas.locator('canvas.ready').waitFor()
	await p.waitForTimeout(830)
	await p.locator('.poster .launch').click()
	await p.locator('.archive').scrollIntoViewIfNeeded()
	await p.waitForTimeout(920)
	await p.context().close()
	await clip.saveAs(join(out, 'compass.webm'))
	await clip.delete()
	console.log('Recorded compass.webm')
}
async function stress(person) {
	assert.equal(ENGINE, 'chromium')
	const p = await open(person, 390, 844)
	const atlas = p.locator('.instrument')
	const trigger = p.locator('.poster .launch')
	const cdp = await p.context().newCDPSession(p)
	const snapshot = async (label) => {
		const m = await measures(p)
		await cdp.send('HeapProfiler.collectGarbage')
		const { nodes, jsEventListeners } = await cdp.send('Memory.getDOMCounters')
		const { usedSize, backingStorageSize } = await cdp.send('Runtime.getHeapUsage')
		console.log(label, JSON.stringify({ ...m, nodes, jsEventListeners, usedSize, backingStorageSize }))
	}
	await p.evaluate(() => {
		const samples = (window.samples = { instrument: [], preview: [] })
		let start = 0,
			kind = ''
		document.addEventListener(
			'click',
			(event) => {
				if (event.target.closest('.poster .launch[aria-expanded=false]')) {
					start = performance.now()
					kind = 'instrument'
				}
				if (event.target.closest('.instrument .selectors button')) {
					start = performance.now()
					kind = 'preview'
				}
			},
			true,
		)
		const monitor = new MutationObserver(() => {
			if (!kind) return
			if (kind === 'instrument' && !document.querySelector('.instrument canvas.ready')) return
			if (kind === 'preview') {
				const paper = document.querySelector('[data-lens-entry]')
				const first = document.querySelector('.archive [data-entry]')
				if (!paper || !first || paper.dataset.lensEntry !== first.dataset.entry) return
				const selected = document.querySelector('.selectors button[aria-pressed=true] i')
				if (
					!selected ||
					!paper.querySelector('i') ||
					paper.querySelector('i').textContent !== selected.textContent
				)
					return
			}
			samples[kind].push(Math.round(performance.now() - start))
			kind = ''
		})
		monitor.observe(document.querySelector('.cs-inner'), { subtree: true, attributes: true, childList: true })
	})
	for (let i = 1; i <= 100; i++) {
		assert.equal(await expand(p), true)
		if (i === 1) {
			for (let j = 0; j < 100; j++) {
				await atlas
					.locator('.selectors button')
					.nth(j % 5)
					.click()
				await p.waitForFunction((n) => window.samples.preview.length === n, j + 1)
			}
			await verifyPreview(p, person, 'note')
		}
		await trigger.click()
		await expect(atlas).toHaveCount(0)
		const closed = await measures(p)
		assert.equal(closed.contexts, 1)
		assert.equal(closed.lost, 0)
		assert.equal(closed.buffers, 0)
		assert.equal(closed.programs, 0)
		assert.equal(closed.chartUploads, closed.chartReleases)
		if (i === 1 || i % 20 === 0) await snapshot('cycle-' + i)
	}
	const samples = await p.evaluate(() => window.samples)
	for (const [name, values] of Object.entries(samples)) {
		assert.equal(values.length, 100)
		const sorted = [...values].sort((a, b) => a - b)
		console.log(name, JSON.stringify({ n: values.length, p50: sorted[49], p95: sorted[94], max: sorted[99] }))
	}
	const m = await release(p)
	assert.equal(m.contexts, 1)
	assert.equal(m.lost, 1)
	assert.equal(m.chartUploads, 100)
	writeFileSync(join(out, 'stress.json'), JSON.stringify(samples))
	await p.context().close()
}
async function mobile(person) {
	for (const [width, height] of [
		[390, 844],
		[320, 640],
		[1366, 820],
	]) {
		const p = await open(person, width, height, width > 600 ? { mode: 'eco' } : {})
		const touch = (loc) => (width < 600 ? loc.tap() : loc.click())
		const atlas = p.locator('.instrument')
		const live = await expand(p)
		if (live) {
			await btn(atlas, '拆解').click()
			await p.waitForTimeout(900)
		}
		const canvas = atlas.locator('canvas.ready')
		const before = live ? await canvas.screenshot() : undefined
		const base = await measures(p)
		await touch(atlas.locator('.selectors button').first())
		await verifyPreview(p, person, 'principle')
		await shot(p, 'tap-' + width)
		await p.waitForTimeout(1300)
		const settled = await measures(p)
		await shot(p, 'settled-' + width)
		console.log('tap', width, JSON.stringify({ live, before: base.draws, after: settled.draws }))
		if (live) {
			assert.ok(settled.draws > base.draws)
			const after = await canvas.screenshot()
			assert.ok(!after.equals(before), 'Single update must reach the visible canvas')
		}
		await touch(atlas.locator('.selectors button').nth(3))
		await verifyPreview(p, person, 'memory')
		await p.waitForTimeout(650)
		await shot(p, 'second-' + width)
		if (live) {
			await touch(btn(atlas, '复位'))
			await p.waitForTimeout(660)
			await shot(p, 'reset-' + width)
		}
		await p.context().close()
	}
	await mobileHeader(person)
}
async function mobileHeader(person) {
	for (const [width, height, en, prefix, suffixes] of [
		[
			320,
			640,
			true,
			'Coastal observations and instrumentation field notes · ',
			['West headland', 'East headland'],
		],
		[
			390,
			844,
			false,
			'海岸观测与跨站仪器校准长期记录·北方灯塔至南部航道调查·',
			['西岬站站务手册', '东岬站站务手册'],
		],
	]) {
		const titles = suffixes.map((suffix) => prefix + suffix)
		const spaces = []
		for (const title of titles) spaces.push(await person.api('/compass/spaces', { title, theme: 'aurora' }))
		const article = await person.api('/compass/spaces/' + spaces[0].id + '/entries', {
			title: 'Field instructions',
			kind: 'note',
			theme: 'inherit',
			state: 'active',
			content: '<p>Record the tide before asserting the measurement.</p>',
		})
		const p = await open(person, width, height, { en, mode: 'eco' })
		await p.goto(url + '/compass/entries/' + article.id)
		const trigger = btn(p, titles[0])
		const back = btn(p, en ? 'Library' : '书库')
		await expect(trigger).toHaveAccessibleName(titles[0])
		await expect(trigger).toHaveAttribute('aria-haspopup', 'dialog')
		const fullText = (locator) =>
			locator.evaluate((node) => {
				const range = document.createRange()
				range.selectNodeContents(node)
				const bounds = node.getBoundingClientRect()
				return [...range.getClientRects()].every(
					(line) => line.left >= bounds.left - 1 && line.right <= bounds.right + 1,
				)
			})
		assert.ok(await fullText(trigger.locator('span')), 'The reader header must show the entire space title')
		await back.tap()
		await expect(p).toHaveURL(new RegExp('/compass/spaces/' + spaces[0].id + '(?:\\?|$)'))
		await p.goto(url + '/compass/entries/' + article.id)
		await trigger.press('Enter')
		const picker = p.getByRole('dialog', { name: en ? 'My spaces' : '我的空间' })
		const search = picker.getByRole('searchbox', { name: en ? 'Find a space' : '查找空间' })
		const close = btn(picker, en ? 'Close' : '关闭')
		await expect(trigger).toHaveAttribute('aria-expanded', 'true')
		await expect(search).toBeVisible()
		await p.keyboard.press('Escape')
		await expect(trigger).toBeFocused()
		await trigger.tap()
		await close.tap()
		await expect(trigger).toHaveAttribute('aria-expanded', 'false')
		await trigger.tap()
		await search.fill(suffixes[1])
		await expect(picker.getByRole('button', { name: new RegExp(titles[0]) })).toHaveCount(0)
		const target = picker.getByRole('button', { name: new RegExp(titles[1]) })
		assert.ok(
			await fullText(target.locator('strong')),
			'The picker must show the distinct suffix of each space',
		)
		await target.tap()
		await expect(p).toHaveURL(new RegExp('/compass/spaces/' + spaces[1].id + '$'))
		await expect(btn(p, titles[1])).toBeVisible()
		await expect(btn(p, en ? 'Write' : '写条目')).toBeVisible()
		await expect(btn(p, en ? 'Space settings' : '空间设置')).toBeVisible()
		// The two full navigations to the reader also refreshed the session.
		// Carry its latest cookie into the next viewport, as open() does.
		sessions.set(person.auth, { cookies: await p.context().cookies(), origins: [] })
		console.log('space title, picker and focus', width, en ? 'en' : 'zh-CN')
		await p.context().close()
	}
}
try {
	const person = await setup()
	if (['visual', 'baseline'].includes(SUITE)) await visual(person, SUITE === 'baseline')
	else if (SUITE === 'actions') await actions(person)
	else if (SUITE === 'fallback') await fallback(person)
	else if (SUITE === 'lifecycle') await lifecycle(person)
	else if (SUITE === 'layouts') await layouts(person)
	else if (SUITE === 'permissions') await permissions(person)
	else if (SUITE === 'trace') await trace(person)
	else if (SUITE === 'video') await video(person)
	else if (SUITE === 'touch-video') await touchVideo(person)
	else if (SUITE === 'stress') await stress(person)
	else if (SUITE === 'mobile') await mobile(person)
	else if (SUITE === 'mobile-header') await mobileHeader(person)
	else throw new Error('Unknown suite')
	assert.deepEqual(errors, [])
} finally {
	await browser.close()
}
