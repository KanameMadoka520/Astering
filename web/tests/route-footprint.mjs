import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { appendFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { chromium } from '@playwright/test'

const input = JSON.parse(readFileSync(0, 'utf8'))
const { origin, evidence, rounds, only, routes, credentials, expand } = input
const publicFiles = input.public
assert.match(origin, /^http:\/\/127\.0\.0\.1:[1-9]\d+$/)
assert.match(evidence, /\/route-footprint-[a-z0-9-]+$/)
assert.ok(!process.env.DATABASE_URL)
assert.ok([1, 2].includes(rounds))

const limit = 250 * 1024
const quietAfterPaint = 2000
const quietAfterActivity = 500
const quietLimit = 10000
const resourceCap = 2048
const roundMs = (time) => Math.round(time * 10) / 10
const list = only ?? Object.keys(routes)
const report = []
const expansions = []
const browser = await chromium.launch({ executablePath: process.env.BROWSER_PATH })
let cookies = []

function initPage({ selectors, alternate = [], cap }) {
	performance.setResourceTimingBufferSize(cap)
	const visible = ({ by, text, onscreen = true }) =>
		[...document.querySelectorAll(by)].some((element) => {
			if (text && !element.textContent.includes(text)) return false
			if (!element.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) return false
			if (!onscreen) return true
			const box = element.getBoundingClientRect()
			return (
				box.width > 0 &&
				box.height > 0 &&
				box.left < innerWidth &&
				box.right > 0 &&
				box.top < innerHeight &&
				box.bottom > 0
			)
		})
	window.footprintPaint = null
	let matched = null
	function frame() {
		const initial = selectors.every(visible)
		const next = initial ? 'primary' : alternate.findIndex(visible)
		if (next !== -1 && matched?.milestone === next) {
			window.footprintPaint = { ...matched, confirmed: performance.now() }
			return
		}
		matched = next === -1 ? null : { milestone: next, time: performance.now() }
		requestAnimationFrame(frame)
	}
	requestAnimationFrame(frame)
}

function resource(url, mime, fromDocument) {
	const address = new URL(url)
	if (address.origin !== origin) return null
	const name = address.pathname
	const file = publicFiles[name]
	if (fromDocument) return { asset: 'document', kind: 'html' }
	if (!file) {
		const asset = name.startsWith('/api/') ? 'api' : 'other'
		const kind = mime?.startsWith('image/') ? 'image' : mime === 'application/pdf' ? 'pdf' : asset
		return { asset, kind }
	}
	const ext = name.split('.').at(-1)
	const kind =
		{
			js: 'js',
			mjs: 'js',
			css: 'css',
			woff2: 'font',
			woff: 'font',
			ttf: 'font',
			otf: 'font',
			webp: 'image',
			jpg: 'image',
			jpeg: 'image',
			avif: 'image',
			png: 'image',
			ico: 'image',
			svg: 'image',
			glb: 'model',
			gltf: 'model',
			ktx2: 'model',
			basis: 'model',
			wasm: 'wasm',
			pdf: 'pdf',
			mp4: 'media',
			mp3: 'media',
			wav: 'media',
			webm: 'media',
			json: 'json',
		}[ext] ?? (mime?.startsWith('image/') ? 'image' : 'other')
	let feature
	if (kind === 'model' || /(?:three\.module|^\/assets\/(?:engine|orrery|terrain\.worker)-)/i.test(name))
		feature = '3d'
	else if (kind === 'pdf' || /\bpdf(?:js|-worker|-file)?[.-]/i.test(name)) feature = 'pdf'
	else if (kind === 'wasm' || /(?:offline[.-]?asr|whisper|sherpa|onnx)/i.test(name)) feature = 'wasm-asr'
	else if (kind === 'js' && /(?:\/Editor-|\/tiptap|\/prosemirror|\/Writer-|\/Writing-)/i.test(name))
		feature = 'editor'
	return { asset: name, kind, source: file.source ?? undefined, feature }
}

function watchNetwork(cdp, page) {
	const requests = new Map()
	const responses = new Map()
	const problems = []
	const pages = { live: false, refresh: null, foreign: 0, pageErrors: 0, privateHistory: 0 }
	let activity = Date.now()
	for (const event of ['requestWillBeSent', 'responseReceived', 'loadingFinished', 'loadingFailed']) {
		cdp.on('Network.' + event, () => {
			activity = Date.now()
		})
	}
	page.on('websocket', (socket) => {
		if (socket.url() !== origin.replace('http:', 'ws:') + '/api/v2/ws') {
			pages.foreign++
			return
		}
		socket.on('framereceived', ({ payload }) => {
			if (typeof payload !== 'string' || !payload.includes('auth.success')) return
			if (JSON.parse(payload).action === 'auth.success') pages.live = true
		})
	})
	page.on('pageerror', () => {
		pages.pageErrors++
	})
	cdp.on('Network.requestWillBeSent', (event) => {
		const { type, requestId, request } = event
		if (!/^https?:/.test(request.url)) return
		if (/^\/api\/v2\/ai\/conversations\/[^/]+(?:\/|$)/.test(new URL(request.url).pathname))
			pages.privateHistory++
		const category = resource(request.url, null, type === 'Document')
		if (!category) {
			pages.foreign++
			return
		}
		const caller = event.initiator.url ?? event.initiator.stack?.callFrames?.[0]?.url
		const artifact = caller ? resource(caller)?.asset : undefined
		requests.set(requestId, { ...category, publicCaller: artifact?.startsWith('/') ? artifact : undefined })
	})
	cdp.on('Network.responseReceived', ({ requestId, type, response }) => {
		if (!/^https?:/.test(response.url)) return
		const category = resource(response.url, response.mimeType, type === 'Document')
		if (!category) return
		const header = Object.entries(response.headers).find(
			([name]) => name.toLowerCase() === 'content-encoding',
		)?.[1]
		const encoding =
			header === undefined ? 'identity' : ['gzip', 'br', 'deflate'].includes(header) ? header : 'other'
		const metadata = {
			...category,
			encoding,
			status: response.status,
			cache: Boolean(response.fromDiskCache || response.fromServiceWorker || response.fromPrefetchCache),
			publicCaller: requests.get(requestId)?.publicCaller,
		}
		if (new URL(response.url).pathname === '/api/v2/user/token/refresh') pages.refresh = metadata.status
		if (metadata.status >= 400) problems.push({ asset: category.asset, status: metadata.status })
		if (!responses.has(response.url)) responses.set(response.url, [])
		responses.get(response.url).push(metadata)
	})
	cdp.on('Network.loadingFinished', ({ requestId }) => {
		requests.delete(requestId)
	})
	cdp.on('Network.loadingFailed', ({ requestId, errorText, canceled }) => {
		const item = requests.get(requestId)
		if (!item) return
		requests.delete(requestId)
		const reason = /^net::ERR_[A-Z_]+$/.test(errorText) ? errorText : 'other'
		problems.push({ asset: item.asset, reason, canceled: Boolean(canceled) })
	})
	return { pages, problems, responses, requests, inactivity: () => Date.now() - activity }
}

function watermark(body, marker) {
	if (marker === null) return 'unmeasured'
	if (body.end <= marker) return 'byPaint'
	if (body.start <= marker) return 'oldInFlight'
	return 'later'
}

function sum(entries) {
	const totals = {}
	for (const { kind, bytes } of entries) totals[kind] = (totals[kind] ?? 0) + bytes
	return totals
}

async function waitQuiet(page, network, point, authenticated, workerAssets = []) {
	const started = Date.now()
	while (Date.now() - started < quietLimit) {
		const elapsed = await page.evaluate((time) => performance.now() - time, point)
		if (
			elapsed >= quietAfterPaint &&
			network.inactivity() >= quietAfterActivity &&
			(!authenticated || network.pages.live)
		) {
			const pending = [...network.requests.values()].map(({ asset }) => asset)
			if (!pending.length) return true
			// Chromium keeps some worker requests on a separate CDP target. The owner
			// page still reports the completed worker bootstrap, including its body.
			if (
				pending.every((asset) => workerAssets.includes(asset)) &&
				(await page.evaluate(
					(assets) =>
						assets.every((asset) =>
							performance
								.getEntriesByName(location.origin + asset, 'resource')
								.some((entry) => entry.responseEnd > 0 && entry.encodedBodySize > 0),
						),
					pending,
				))
			)
				return true
		}
		await page.waitForTimeout(100)
	}
	return false
}

async function snapshot(page, network, marker) {
	const timings = await page.evaluate(() => ({
		end: performance.now(),
		rows: [...performance.getEntriesByType('navigation'), ...performance.getEntriesByType('resource')].map(
			(row) => ({
				url: row.name,
				nav: row.entryType === 'navigation',
				start: row.startTime,
				end: row.responseEnd,
				bytes: row.encodedBodySize,
				transfer: row.transferSize,
				type: row.initiatorType,
			}),
		),
	}))
	const seen = new Map()
	const bodies = timings.rows
		.flatMap(({ url, nav, start, end, bytes, transfer, type }) => {
			const category = resource(url, null, nav)
			if (!category) return []
			const index = seen.get(url) ?? 0
			seen.set(url, index + 1)
			const metadata = network.responses.get(url)?.[index]
			const match =
				!metadata && category.asset.includes('.worker-') && bytes === publicFiles[category.asset]?.gzip
					? { encoding: 'gzip', encodingEvidence: 'length-matches-frozen-gzip' }
					: undefined
			const timingReversed = end < start || undefined
			const finished = Math.max(start, end)
			const phase = watermark({ start, end: finished }, marker?.time ?? null)
			return [
				{
					...category,
					...metadata,
					...match,
					phase,
					start: roundMs(start),
					end: roundMs(finished),
					timingReversed,
					bytes,
					transfer,
					type,
				},
			]
		})
		.sort((a, b) => a.start - b.start || a.end - b.end)
	return { end: roundMs(timings.end), bodies }
}

async function openScene(page, network, label, width) {
	const point = await page.evaluate(() => performance.now())
	const status = label === 'home' ? '.terrain .legend [role="status"]' : '.instrument .code [role="status"]'
	let state = 'unknown'
	let failure = null
	let bodies = []
	try {
		if (label === 'home') await page.locator('.terrain button.dimension').click({ timeout: 5000 })
		else {
			await page.locator('.poster .launch').click({ timeout: 5000 })
			await page.locator(status).waitFor({ timeout: 5000 })
			if ((await page.locator(status).textContent()).trim() === '平面') {
				await page.getByRole('button', { name: '打开三维星图仪', exact: true }).click({ timeout: 5000 })
			}
		}
		await page.waitForFunction(
			(selector) => ['3D', '三维不可用'].includes(document.querySelector(selector)?.textContent.trim()),
			status,
			{ timeout: 12000 },
		)
		state = (await page.locator(status).textContent()).trim() === '3D' ? 'ready' : 'fallback'
		const workerAssets = Object.keys(publicFiles).filter((asset) =>
			/^\/assets\/terrain\.worker-[\w-]+\.js$/.test(asset),
		)
		assert.ok(await waitQuiet(page, network, point, true, workerAssets))
	} catch {
		failure = 'scene'
	}
	try {
		;({ bodies } = await snapshot(page, network, { time: point }))
		bodies = bodies.filter((body) => body.phase === 'later')
		if (!bodies.some((body) => body.feature === '3d' && body.encoding === 'gzip' && body.bytes))
			failure ??= 'scene-download'
	} catch {
		failure ??= 'scene-timing'
	}
	const totals = sum(bodies)
	const sceneBytes = bodies
		.filter((body) => body.feature === '3d')
		.reduce((total, body) => total + body.bytes, 0)
	const row = { label, width, state, failure, point: roundMs(point), totals, sceneBytes }
	await appendFile(join(evidence, 'expansions.jsonl'), JSON.stringify({ ...row, bodies }) + '\n')
	console.log(`${width} ${label} 3d ${state} ${failure ?? 'ok'} bytes=${sceneBytes}`)
	return row
}

async function sample(label, width, round) {
	const target = routes[label]
	const authenticated = label !== 'login'
	const mobile = width === 390
	const context = await browser.newContext({
		viewport: { width, height: mobile ? 844 : 900 },
		deviceScaleFactor: 1,
		hasTouch: mobile,
		isMobile: mobile,
		locale: 'zh-CN',
		timezoneId: 'UTC',
		serviceWorkers: 'block',
	})
	const page = await context.newPage()
	const cdp = await context.newCDPSession(page)
	const network = watchNetwork(cdp, page)
	let stage = 'prepare'
	let marker = null
	let quiet = false
	let failure = null
	let bodies = []
	let end = null
	try {
		if (authenticated) await context.addCookies(cookies)
		if (input.saveData)
			await context.addInitScript(() => {
				Object.defineProperty(navigator, 'connection', { value: { saveData: true, effectiveType: '4g' } })
			})
		await context.addInitScript(initPage, { ...target, cap: resourceCap })
		stage = 'network-enable'
		await cdp.send('Network.enable')
		stage = 'cache-disable'
		await cdp.send('Network.setCacheDisabled', { cacheDisabled: true })
		stage = 'gzip-enable'
		await cdp.send('Network.setExtraHTTPHeaders', { headers: { 'Accept-Encoding': 'gzip' } })
		stage = 'navigation'
		const document = await page.goto(origin + target.url, { waitUntil: 'domcontentloaded', timeout: 15000 })
		assert.equal(document.status(), 200)
		stage = 'content'
		await page.waitForFunction(() => window.footprintPaint !== null, undefined, { timeout: 15000 })
		marker = await page.evaluate(() => window.footprintPaint)
		stage = 'route'
		assert.equal(new URL(page.url()).pathname, target.location ?? target.url)
		stage = 'settle'
		quiet = await waitQuiet(page, network, marker.time, authenticated)
		assert.ok(quiet)
		if (label === 'ai') assert.equal(network.pages.privateHistory, 0)
		stage = 'identity'
		assert.equal(network.pages.refresh, authenticated ? 200 : 401)
		assert.equal(network.pages.live, authenticated)
	} catch {
		failure = stage
	}
	try {
		;({ end, bodies } = await snapshot(page, network, marker))
		if (!failure) {
			const scripts = bodies.filter((body) => body.kind === 'js' && body.bytes)
			if (input.saveData) {
				assert.equal(await page.evaluate(() => navigator.connection.saveData), true)
				assert.equal(
					scripts.some((body) => /^src\/conversations\/(Transcript|RichMessage)\.svelte$/.test(body.source ?? '')),
					false,
					'data saver should not prepare a reader before a conversation is selected',
				)
			}
			const precompressed = scripts.filter(
				(body) => publicFiles[body.asset]?.gzip && body.encoding === 'gzip',
			)
			if (
				!scripts.length ||
				!precompressed.length ||
				scripts.some(
					(body) =>
						!['gzip', 'identity'].includes(body.encoding) ||
						body.cache ||
						!body.transfer ||
						(body.encoding === 'identity' && body.bytes !== publicFiles[body.asset]?.bytes),
				) ||
				precompressed.some((body) => body.bytes !== publicFiles[body.asset].gzip)
			)
				failure = 'gzip-evidence'
			else if (bodies.length >= resourceCap) failure = 'resource-buffer'
			else if (
				network.pages.foreign ||
				network.pages.pageErrors ||
				network.problems.some((item) => item.asset.startsWith('/'))
			)
				failure = 'network-evidence'
		}
	} catch {
		failure ??= 'timing-snapshot'
	}
	const issues = network.problems.slice()
	const pending = [...network.requests.values()].map(({ asset }) => asset)
	const pageState = { ...network.pages }
	try {
		if (expand && !failure && round === 1 && ['home', 'compass'].includes(label)) {
			expansions.push(await openScene(page, network, label, width))
		}
	} finally {
		if (authenticated) cookies = await context.cookies()
		await context.close()
	}
	const phases = ['byPaint', 'oldInFlight', 'later', 'unmeasured']
	const totals = phases.map((phase) => [phase, sum(bodies.filter((body) => body.phase === phase))])
	const byPhase = Object.fromEntries(totals)
	const initialJs = (byPhase.byPaint.js ?? 0) + (byPhase.oldInFlight.js ?? 0)
	const totalJs = sum(bodies).js ?? 0
	const row = {
		label,
		width,
		round,
		marker,
		end,
		quiet,
		failure,
		...pageState,
		byPhase,
		initialJs,
		totalJs,
		initialOverBudget: initialJs > limit,
		idleOverBudget: totalJs > limit,
		issues,
		pending,
	}
	await appendFile(join(evidence, 'waterfalls.jsonl'), JSON.stringify({ ...row, bodies }) + '\n')
	console.log(
		`${width} ${round} ${label} ${failure ?? 'ok'} js=${initialJs}/${totalJs} paint=${marker ? roundMs(marker.time) : '-'} live=${network.pages.live}`,
	)
	return row
}

let bootstrap = null
try {
	const source = await browser.newContext({ serviceWorkers: 'block' })
	try {
		const login = await source.request.post(origin + '/api/v2/login', {
			data: { ...credentials, long_token: true },
			headers: { Origin: origin },
		})
		assert.equal(login.status(), 200)
		cookies = (await source.cookies()).filter((cookie) => cookie.httpOnly)
		assert.ok(cookies.length)
	} finally {
		await source.close()
	}
	for (let round = 1; round <= rounds; round++) {
		for (const width of round === 1 ? [390, 1366] : [1366, 390]) {
			for (const label of round === 1 ? list : [...list].reverse())
				report.push(await sample(label, width, round))
		}
	}
} catch {
	bootstrap = 'browser-run'
	process.exitCode = 1
} finally {
	if (
		report.length !== list.length * 2 * rounds ||
		report.some((row) => row.failure) ||
		expansions.some((row) => row.failure)
	)
		process.exitCode = 1
	await writeFile(
		join(evidence, 'summary.json'),
		JSON.stringify(
			{
				chromium: browser.version(),
				limit,
				quietAfterPaint,
				quietAfterActivity,
				quietLimit,
				bootstrap,
				samples: report,
				expansions,
			},
			null,
			2,
		) + '\n',
	)
	await browser.close()
}
