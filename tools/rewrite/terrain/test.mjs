import { build } from 'vite'
import { svelte } from '@sveltejs/vite-plugin-svelte'
import { chromium } from '@playwright/test'
import { readFileSync, mkdirSync, mkdtempSync } from 'node:fs'
import { gzipSync } from 'node:zlib'
import { createServer } from 'node:http'
import assert from 'node:assert/strict'
import path from 'node:path'

const lab = process.env.TERRAIN_EVIDENCE ?? mkdtempSync('/tmp/astering-terrain-')
mkdirSync(lab, { recursive: true })
console.log('Saving terrain views in', lab)
const harness = path.resolve('src/terrain/Harness.svelte')
const entry = path.resolve('src/terrain/entry.js')
const { output } = await build({
	configFile: false,
	logLevel: 'error',
	root: process.cwd(),
	plugins: [
		{
			name: 'fixture',
			enforce: 'pre',
			resolveId(id) {
				if (id === harness || id === entry) return id
			},
			load(id) {
				if (id === harness) return readFileSync('../tools/rewrite/terrain/Harness.svelte', 'utf8')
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
console.log(
	'gzip',
	Object.fromEntries([...resources.entries()].map(([key, data]) => [key, gzipSync(data).length])),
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
	res.end(
		`<!doctype html><html lang="zh-CN"><head><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/${css}"></head><body><main id="app"></main><script type=module src="/${script}"></script></body></html>`,
	)
})
await new Promise((y) => server.listen(0, '127.0.0.1', y))
const base = 'http://127.0.0.1:' + server.address().port
const browser = await chromium.launch()
const errors = []
async function open(width, height, quality = 'standard', scene = 'coast') {
	const page = await browser.newPage({
		viewport: { width, height },
		isMobile: width < 550,
		hasTouch: width < 550,
		timezoneId: 'Asia/Shanghai',
	})
	page.setDefaultTimeout(7500)
	page.on('pageerror', (err) => {
		errors.push(err.message)
		console.log('pageerror', err.stack?.slice(0, 600))
	})
	page.on('console', (msg) => {
		if (msg.type() === 'error') console.log('console', msg.text().slice(0, 400))
	})
	await page.addInitScript(
		(seed) => {
			window.seed = seed
			window.metric = { buffers: 0, textures: 0, calls: 0, programs: 0 }
			for (const [name, key, delta] of [
				['drawElements', 'calls', 1],
				['createBuffer', 'buffers', 1],
				['deleteBuffer', 'buffers', -1],
				['createTexture', 'textures', 1],
				['deleteTexture', 'textures', -1],
				['createProgram', 'programs', 1],
				['deleteProgram', 'programs', -1],
			]) {
				const prototype = WebGL2RenderingContext.prototype
				const native = prototype[name]
				prototype[name] = function (...args) {
					window.metric[key] += delta
					return native.apply(this, args)
				}
			}
		},
		{ quality, scene },
	)
	await page.goto(base)
	const selector = quality === 'static' ? '[data-terrain="static"]' : '[data-terrain="3d"]'
	await page.locator(selector).waitFor()
	return page
}
async function shot(page, name) {
	await page.waitForTimeout(300)
	await page.screenshot({ path: lab + '/' + name + '.png' })
	console.log(name, await page.evaluate(() => window.metric))
}
try {
	const page = await open(840, 396)
	await shot(page, 'coast')
	const secondStation = page.getByRole('button', { name: '02 #2 · 轨道观测与资料整理', exact: true })
	await secondStation.click()
	await page.waitForTimeout(770)
	assert.equal(await page.evaluate(() => window.current()), 2)
	await shot(page, 'coast2')
	await page.getByRole('button', { name: '俯视' }).click()
	await page.waitForTimeout(680)
	await shot(page, 'overhead')
	await page.getByRole('button', { name: '归位' }).click()
	await page.waitForTimeout(640)
	await page.mouse.move(380, 210)
	await page.mouse.down()
	await page.mouse.move(520, 175, { steps: 10 })
	await page.mouse.up()
	await shot(page, 'orbit')
	await secondStation.press('ArrowRight')
	assert.equal(await page.evaluate(() => window.current()), 3)
	await page.getByRole('button', { name: '项目列表' }).click()
	await shot(page, 'list')
	await page.getByRole('button', { name: '打开 极地站联合研究项目' }).click()
	assert.equal(await page.evaluate(() => window.opened), 3)
	await page.close()
	for (const [width, height, quality, scene] of [
		[320, 220, 'eco', 'coast'],
		[390, 220, 'static', 'coast'],
		[1280, 440, 'fine', 'red'],
		[630, 360, 'standard', 'snow'],
		[840, 396, 'static', 'coast'],
	]) {
		const p = await open(width, height, quality, scene)
		await shot(p, scene + '-' + quality + '-' + width)
		const files = await p.evaluate(() => performance.getEntriesByType('resource').map((e) => e.name))
		if (quality === 'static') {
			assert.equal(await p.locator('canvas').count(), 0)
			assert.ok(files.every((url) => !url.includes('engine') && !url.includes('worker')))
		}
		await p.close()
	}
	const mount = await open(460, 245, 'eco')
	const idle = async () => {
		await mount.waitForTimeout(500)
		const calls = await mount.evaluate(() => window.metric.calls)
		await mount.waitForTimeout(600)
		assert.equal(await mount.evaluate(() => window.metric.calls), calls)
		console.log('Idle draws in 600 ms', 0)
	}
	await idle()
	const browserName = await mount.evaluate(() => {
		const gl = document.querySelector('canvas').getContext('webgl2')
		const ext = gl.getExtension('WEBGL_debug_renderer_info')
		return ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : 'Unknown'
	})
	console.log('Renderer', browserName)
	// Only anonymous geometry is reused across route changes. Every actual worker terminates.
	await mount.evaluate(() => window.toggle(false))
	const before = await mount.evaluate(() => ({ ...window.metric }))
	const cpu = await mount.evaluate(async () => {
		const canvas = document.querySelector('canvas')
		if (canvas) throw new Error('Canvas still mounted')
		const fail = (reason) => {
			throw new Error(reason)
		}
		const frame = () => new Promise((y) => requestAnimationFrame(y))
		const initial = JSON.stringify({ ...window.metric, calls: 0 })
		const timings = []
		for (let i = 0; i < 100; i++) {
			const start = performance.now()
			window.toggle(true)
			for (let j = 0; j < 90 && !document.querySelector('[data-terrain="3d"]'); j++) await frame()
			if (document.querySelectorAll('canvas').length !== 1 || !document.querySelector('[data-terrain="3d"]'))
				fail('Mount failed')
			timings.push(performance.now() - start)
			window.toggle(false)
			await frame()
			if (document.querySelector('canvas') || initial !== JSON.stringify({ ...window.metric, calls: 0 }))
				fail('Leaked scene ' + i)
		}
		timings.sort((a, b) => a - b)
		return { count: timings.length, p50: timings[49], p95: timings[94] }
	})
	const after = await mount.evaluate(() => ({ ...window.metric }))
	console.log('Re-entry', cpu, 'GL counters', before, after)
	await mount.evaluate(() => window.toggle(true))
	await mount.locator('[data-terrain="3d"]').waitFor()
	await idle()
	await mount.evaluate(() => {
		const gl = document.querySelector('canvas').getContext('webgl2')
		gl.getExtension('WEBGL_lose_context').loseContext()
	})
	await mount.locator('[data-terrain="static"]').waitFor()
	await shot(mount, 'fallback')
	await mount.getByRole('button', { name: '打开三维地图' }).click()
	await mount.locator('[data-terrain="3d"]').waitFor()
	await mount.evaluate(() => {
		window.verifiedGL = document.querySelector('canvas').getContext('webgl2')
		window.toggle(false)
	})
	await mount.waitForTimeout(5300)
	assert.equal(await mount.evaluate(() => window.verifiedGL.isContextLost()), true)
	console.log('Released renderer', await mount.evaluate(() => ({ ...window.metric })))
	await mount.close()
	assert.deepEqual(errors, [])
} finally {
	await browser.close()
	server.close()
}
