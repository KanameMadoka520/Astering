import { build } from 'vite'
import { svelte } from '@sveltejs/vite-plugin-svelte'
import { chromium } from '@playwright/test'
import { readFileSync, mkdirSync, mkdtempSync } from 'node:fs'
import { createServer } from 'node:http'
import assert from 'node:assert/strict'
import path from 'node:path'
const root = process.cwd(),
	src = path.resolve('../tools/rewrite/board')
const lab = process.env.BOARD_EVIDENCE ?? mkdtempSync('/tmp/astering-board-')
mkdirSync(lab, { recursive: true })
console.log('Saving board views in', lab)
const { LAB_OLD, LAB_LOGIN } = process.env
assert.ok(LAB_OLD && LAB_LOGIN)
const api = LAB_OLD + '/api/v2'
const fixtureCache = new Map()
async function seed(id) {
	if (fixtureCache.has(id)) return fixtureCache.get(id)
	const name = { 9: 'SEA', 10: 'LINE', 11: 'ICE', 12: 'ATLAS' }[id]
	const login = await fetch(api + '/login', {
		method: 'POST',
		redirect: 'error',
		body: JSON.stringify({ username: 'mapper', password: LAB_LOGIN }),
		headers: { 'Content-Type': 'application/json' },
	})
	assert.equal(login.status, 200)
	const { token } = await login.json()
	const client = async (path) => {
		const response = await fetch(api + path, {
			redirect: 'error',
			headers: { Authorization: 'Bearer ' + token },
		})
		assert.equal(response.status, 200)
		return response.json()
	}
	try {
		const projects = (await client('/projects')).items
		const projectId = projects.find((p) => p.identifier === name)?.id
		assert.ok(projectId)
		const project = await client('/projects/' + projectId)
		const view = project.views.find((v) => v.view_kind === 'kanban')
		const viewId = view.id
		const { items: buckets } = await client('/projects/' + projectId + '/views/' + viewId + '/buckets/tasks')
		for (let page = 2; buckets.some((b) => (b.tasks?.length ?? 0) < b.count) && page < 30; page++) {
			const r = await client('/projects/' + projectId + '/views/' + viewId + '/buckets/tasks?page=' + page)
			for (const bucket of buckets)
				bucket.tasks = (bucket.tasks ?? []).concat(r.items.find((item) => item.id === bucket.id)?.tasks ?? [])
		}
		const count = buckets.reduce((sum, b) => sum + (b.tasks?.length ?? 0), 0)
		assert.equal(count, { 9: 12, 10: 24, 11: 1000, 12: 10000 }[id])
		console.log(name, buckets.length, count, 'tasks')
		const seed = { lang: 'zh-CN', userId: project.owner.id, project, view, buckets }
		fixtureCache.set(id, seed)
		return seed
	} finally {
		await fetch(api + '/logout', {
			method: 'POST',
			redirect: 'error',
			headers: { Authorization: 'Bearer ' + token },
		})
	}
}
const harness = path.resolve('src/board/Harness.svelte')
const entry = path.resolve('src/board/entry.js')
const { output } = await build({
	configFile: false,
	resolve: { alias: { '@sdk': path.resolve('../frontend/src/client/generated') } },
	logLevel: 'error',
	root,
	plugins: [
		{
			name: 'fixture',
			enforce: 'pre',
			resolveId(id) {
				if (id === harness || id === entry) return id
			},
			load(id) {
				if (id === harness) return readFileSync(src + '/Harness.svelte', 'utf8')
				if (id === entry)
					return (
						'import "../shell/base.css"; import {mount} from "svelte"; import Harness from "' +
						harness +
						'"; mount(Harness,{target:document.getElementById("app")})'
					)
			},
		},
		svelte(),
	],
	build: { write: false, target: 'es2022', rollupOptions: { input: entry }, cssCodeSplit: false },
})
const resources = new Map(
	output.map((file) => ['/' + file.fileName, file.type === 'chunk' ? file.code : file.source]),
)
const script = output.find((f) => f.type === 'chunk' && f.isEntry).fileName
const css = output.find((f) => f.fileName.endsWith('.css')).fileName
const server = createServer((req, res) => {
	if (resources.has(req.url)) {
		res.setHeader(
			'content-type',
			req.url.endsWith('.js')
				? 'application/javascript'
				: req.url.endsWith('.css')
					? 'text/css'
					: 'font/woff2',
		)
		return res.end(resources.get(req.url))
	}
	res.setHeader('content-type', 'text/html;charset=utf-8')
	res.end(`<!doctype html><html lang="zh-CN"><head><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/${css}"><style>
 *{box-sizing:border-box}
 body{padding:44px 0 0 64px;}
 #app {height:calc(100dvh - 44px);display:flex}
 @media(max-width:700px){body{padding-left:0}}
 </style></head><body><main id="app"></main><script type=module src="/${script}"></script></body></html>`)
})
await new Promise((y) => server.listen(0, '127.0.0.1', y))
const base = 'http://127.0.0.1:' + server.address().port
const browser = await chromium.launch()
const errors = []
async function open({
	width = 1440,
	height = 900,
	id = 10,
	layout = 'rail',
	lang = 'zh-CN',
	readOnly = false,
} = {}) {
	const page = await browser.newPage({
		viewport: { width, height },
		isMobile: width < 550,
		hasTouch: width < 550,
		timezoneId: 'Asia/Shanghai',
	})
	page.setDefaultTimeout(4500)
	page.on('pageerror', (err) => {
		errors.push(err.message)
		console.log('pageerror', err.stack?.slice(0, 600))
	})
	page.on('console', (msg) => {
		if (msg.type() === 'error') console.log('console', msg.text().slice(0, 400))
	})
	const fixture = structuredClone(await seed(id))
	fixture.lang = lang
	if (readOnly) fixture.project.max_permission = 0
	await page.addInitScript((data) => {
		window.seed = data
	}, fixture)
	await page.goto(base + '/?layout=' + layout)
	await page.locator('[data-card]').first().waitFor()
	await page.waitForTimeout(120)
	return page
}
async function shot(page, name) {
	await page.waitForTimeout(210)
	await page.screenshot({ path: lab + '/' + name + '.png' })
	const measured = await page.evaluate(() => {
		const cols = [...document.querySelectorAll('[data-lane]')]
		const tasks = [...document.querySelectorAll('[data-card]')]
		const first = tasks[0]
		const clip = tasks.filter((el) => el.clientWidth < el.scrollWidth - 1)
		const vh = innerHeight
		const visible = tasks.filter((el) => {
			const b = el.getBoundingClientRect()
			return b.left >= 0 && b.right <= innerWidth && b.top >= 0 && b.bottom <= vh
		})
		return {
			cols: cols.length,
			width: cols[0].clientWidth,
			dom: tasks.length,
			visible: visible.length,
			first: first.getBoundingClientRect().top,
			clips: clip.length,
			pageOverflow: document.documentElement.scrollWidth - innerWidth,
		}
	})
	console.log(name, measured)
	assert.equal(measured.pageOverflow, 0)
	assert.equal(measured.clips, 0)
}
try {
	const viewer = await open({ width: 320, height: 680, readOnly: true, lang: 'en' })
	assert.equal(await viewer.locator('[data-add],[data-move],.ba-primary').count(), 0)
	await viewer.locator('[data-open]').first().tap()
	await shot(viewer, 'mobile-read')
	await viewer.close()
	const big = await open({ width: 320, height: 640, lang: 'en' })
	await big.addStyleTag({ content: 'html{font-size:200%}' })
	await shot(big, 'mobile-zoom')
	await big.close()
	const basic = await open({ width: 1440, height: 900 })
	await basic.getByRole('button', { name: '分组', exact: true }).click()
	await basic.getByRole('button', { name: '聚焦这组任务' }).first().click()
	await shot(basic, 'focused')
	await basic.keyboard.press('Escape')
	assert.equal(await basic.locator('.ba-banner').count(), 0)
	await basic.locator('[data-station]').first().focus()
	await basic.keyboard.press('ArrowRight')
	await basic.waitForTimeout(100)
	assert.equal(
		await basic
			.locator('[data-station][aria-current=true]')
			.innerText()
			.then((x) => x.includes('进行中')),
		true,
	)
	await basic.locator('.ba-search input').fill('绘制')
	await basic.waitForTimeout(100)
	await shot(basic, 'filter')
	await basic.getByRole('button', { name: '清除筛选' }).click()
	await basic.getByRole('button', { name: '显示设置' }).click()
	await basic.getByRole('button', { name: '栏目目录' }).click()
	await basic.keyboard.press('Escape')
	await basic.getByRole('button', { name: '卡片', exact: true }).click()
	await shot(basic, 'ledger-1440')
	await basic.close()
	for (const tone of ['dark', 'stars']) {
		const themed = await open()
		await themed.evaluate((t) => {
			document.documentElement.dataset.tone = t
		}, tone)
		await shot(themed, 'rail-' + tone)
		await themed.close()
	}
	const page = await open()
	const press = async (selector, key) => page.locator(selector).first().press(key)
	const first = page.locator('[data-lane]').first()
	const openFirst = first.locator('[data-open]').first()

	await openFirst.click()
	await page.locator('dialog').waitFor()
	await shot(page, 'detail')
	await page.keyboard.press('Escape')
	await page.locator('dialog').waitFor({ state: 'hidden' })
	await press('[data-open]', 'F2')
	const title = page.locator('textarea').first()
	await title.fill('更新后的一条记录')
	await title.press('Enter')
	await page.waitForTimeout(120)
	assert.equal((await openFirst.textContent()).trim(), '更新后的一条记录')
	await first.locator('[data-add]').click()
	const create = first.locator('.composer textarea').first()
	await create.fill('样本一号')
	await create.press('Enter')
	await page.waitForTimeout(120)
	assert.equal((await openFirst.textContent()).trim(), '样本一号')
	await create.fill('示例二号')
	await page.evaluate(() => window.fail())
	await create.press('Enter')
	await page.waitForTimeout(120)
	assert.equal(await create.inputValue(), '示例二号')
	await shot(page, 'failure')
	await create.press('Escape')
	await first.locator('[role="checkbox"]').first().click()
	await page.waitForTimeout(100)
	assert.equal(await first.locator('[role="checkbox"]').first().getAttribute('aria-checked'), 'true')
	await first.locator('[data-move]').first().click()
	await shot(page, 'move')
	await page.locator('[data-destination]').first().click()
	await page.locator('dialog').waitFor({ state: 'hidden' })
	await page.waitForTimeout(100)
	await page.getByRole('button', { name: '分组', exact: true }).click()
	await shot(page, 'group')
	await page.getByRole('button', { name: '卡片', exact: true }).click()
	await page.getByRole('button', { name: '显示设置' }).click()
	await shot(page, 'show')
	await page.getByLabel('显示上级任务').uncheck()
	await page.keyboard.press('Escape')
	assert.equal(await page.locator('.parent').count(), 0)
	await page.getByRole('button', { name: '截图脱敏' }).click()
	await shot(page, 'mask')
	assert.equal(await page.locator('[data-open]').count(), 0)
	await page.getByRole('button', { name: '退出脱敏' }).click()
	const a = await first.locator('[data-move]').first().boundingBox()
	const b = await page.locator('[data-lane]').nth(2).locator('[data-open]').nth(1).boundingBox()
	await page.mouse.move(a.x + 10, a.y + 10)
	await page.mouse.down()
	await page.mouse.move(b.x + 5, b.y + 5, { steps: 10 })
	await page.waitForTimeout(100)
	await shot(page, 'drag')
	await page.mouse.up()
	await page.waitForTimeout(150)
	const calls = await page.evaluate(() => window.calls)
	console.log('operations', calls)
	assert.equal(calls.filter((c) => c[0] === 'move').length, 2)
	await page.close()
	const mobile = await open({ width: 390, height: 700 })
	await mobile.locator('[data-station]').last().click()
	await mobile.waitForTimeout(700)
	assert.equal(await mobile.locator('[data-station]').last().getAttribute('aria-current'), 'true')
	await mobile.locator('[data-lane]').last().locator('[data-move]').first().tap()
	await shot(mobile, 'mobile-move')
	await mobile.locator('[data-destination]').first().tap()
	await mobile.waitForTimeout(700)
	await shot(mobile, 'mobile-moved')
	await mobile.close()
	for (const [width, height, id, lang] of [
		[430, 924, 10, 'zh-CN'],
		[3440, 1440, 9, 'en'],
		[320, 540, 10, 'en'],
		[360, 577, 10, 'zh-CN'],
		[390, 844, 10, 'zh-CN'],
		[768, 960, 9, 'en'],
		[1024, 728, 9, 'zh-CN'],
		[1280, 720, 11, 'en'],
		[1440, 900, 10, 'zh-CN'],
		[1920, 1080, 12, 'zh-CN'],
	]) {
		const page = await open({ width, height, id, lang })
		await shot(page, 'rail-' + width)
		if (id === 12) {
			const first = page.locator('[data-lane]').first()
			await first.locator('[data-open]').first().press('End')
			await page.waitForTimeout(200)
			assert.equal(await page.evaluate(() => document.activeElement?.hasAttribute('data-open')), true)
			await shot(page, '10000-end')
		}
		await page.close()
	}
	for (const id of [10, 12]) {
		for (const layout of ['rail', 'ledger']) {
			const page = await open({ width: 1440, height: 900, id, layout })
			console.log(
				await page.evaluate(
					async ({ layout, id }) => {
						const stationButtons = [...document.querySelectorAll('[data-station]')]
						const frame = () => new Promise((y) => requestAnimationFrame(y))
						const timings = []
						const intervals = []
						let prior = 0
						const frames = async () => {
							await frame()
							const current = performance.now()
							if (prior) intervals.push(current - prior)
							prior = current
						}
						const long = []
						const obs = new PerformanceObserver((list) => {
							for (const entry of list.getEntries()) long.push(entry.duration)
						})
						obs.observe({ type: 'longtask' })
						const cards = document.querySelectorAll('[data-card]').length
						for (let i = 0; i < 66; i++) {
							await frames()
							const start = performance.now()
							const node = stationButtons[(i + 1) % 3]
							node.click()
							await frames()
							const target = document.querySelector('[data-lane="' + node.dataset.station + '"]')
							if (target?.classList.contains('active') && target.querySelector('[data-card]')) {
								await frames()
								if (i >= 6) timings.push(performance.now() - start)
							} else throw new Error('Station did not render')
						}
						obs.disconnect()
						const p = (n, values) => values.sort((a, b) => a - b)[Math.ceil(n * values.length) - 1]
						return {
							layout,
							id,
							cards,
							stationSamples: timings.length,
							long,
							p50: p(0.5, timings),
							p95: p(0.95, timings),
							intervals: intervals.length,
							p95Frame: p(0.95, intervals),
						}
					},
					{ layout, id },
				),
			)
			await page.close()
		}
	}
	assert.deepEqual(errors, [])
} finally {
	await browser.close()
	server.close()
}
