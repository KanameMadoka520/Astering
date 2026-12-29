import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'
import { chromium, expect as baseExpect } from '@playwright/test'

const { site, auth, output, counts, monitor, references, widths, smoke, previewSets, slow } = JSON.parse(
	readFileSync(0, 'utf8'),
)
assert.match(site, /^http:\/\/127\.0\.0\.1:\d+$/)
assert.ok(Number.isInteger(monitor.port) && monitor.token && auth)
const expect = baseExpect.configure({ timeout: slow ? 45_000 : 11_000 })
const browser = await chromium.launch({
	args: [
		'--disable-background-networking',
		'--disable-component-update',
		'--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1',
		`--proxy-server=http://127.0.0.1:${monitor.port}`,
		'--proxy-bypass-list=127.0.0.1',
	],
})

const percentile = (values, q) =>
	values.length
		? Math.round([...values].sort((a, b) => a - b)[Math.ceil(values.length * q) - 1] * 100) / 100
		: null
const distribution = (values) => ({
	n: values.length,
	p50: percentile(values, 0.5),
	p95: percentile(values, 0.95),
	max: percentile(values, 1),
})
const resources = (name) => {
	if (name === '/api/v2/drive/files') return 'directory'
	if (name === '/api/v2/drive/previews') return 'preview-group'
	if (/^\/api\/v2\/drive\/files\/\d+\/preview$/.test(name)) return 'preview'
	if (/^\/api\/v2\/drive\/files\/\d+\/usages$/.test(name)) return 'references'
	if (/\/download$|\/attachments\/\d+$/.test(name)) return 'original'
	if (name.startsWith('/api/')) return 'api-other'
	if (/\.m?js$/.test(name)) return 'js'
	if (/\.css$/.test(name)) return 'css'
	if (/\.(woff2?|ttf)$/.test(name)) return 'fonts'
	return 'other'
}

async function milestone(verb, label) {
	const response = await fetch(`http://127.0.0.1:${monitor.port}/${verb}/${label}`, {
		method: 'POST',
		headers: { Authorization: 'Bearer ' + monitor.token },
	})
	assert.equal(response.status, 204, `observer ${verb} ${label}`)
}

async function scenario(width) {
	const touch = width < 600
	const context = await browser.newContext({
		locale: 'zh-CN',
		timezoneId: 'Asia/Shanghai',
		serviceWorkers: 'block',
		viewport: { width, height: width === 320 ? 640 : 844 },
		deviceScaleFactor: touch ? 2 : 1,
		isMobile: touch,
		hasTouch: touch,
	})
	const report = { width, browser: browser.version(), phases: {}, memory: {}, issues: [] }
	const completed = []
	const external = []
	const jsErrors = []
	const observedImages = new Map()
	const network = []
	try {
		const login = await context.request.post(site + '/api/v2/login', {
			data: { username: 'mapper', password: auth },
		})
		assert.equal(login.status(), 200)
		const { token } = await login.json()
		assert.ok(token)
		const page = await context.newPage()
		page.setDefaultTimeout(slow ? 48_000 : 13_000)
		page.on('pageerror', (error) => jsErrors.push(error.name))
		const cdp = await context.newCDPSession(page)
		await cdp.send('Network.enable')
		if (slow) {
			report.throttle = { offline: false, latency: 180, downloadThroughput: 96_000, uploadThroughput: 96_000 }
			await cdp.send('Network.emulateNetworkConditions', report.throttle)
		}
		await cdp.send('Performance.enable')
		cdp.on('Network.requestWillBeSent', ({ requestId, request }) => {
			const url = new URL(request.url)
			if (url.origin !== site && !['data:', 'blob:'].includes(url.protocol)) {
				external.push(url.protocol)
				return
			}
			const scheme = url.protocol.slice(0, -1)
			const type = ['blob', 'data'].includes(scheme) ? scheme : resources(url.pathname)
			const record = {
				scheme,
				type,
				group: type === 'preview-group' ? url.searchParams.get('ids')?.split(',').length : undefined,
				path: url.pathname,
				search: url.searchParams.has('search'),
				index: Object.keys(request.headers).some((name) => name.toLowerCase() === 'x-astering-drive-index'),
			}
			network.push(record)
			observedImages.set(requestId, record)
		})
		cdp.on('Network.responseReceived', ({ requestId, response }) => {
			const record = observedImages.get(requestId)
			if (!record) return
			const headers = Object.fromEntries(
				Object.entries(response.headers).map(([name, value]) => [name.toLowerCase(), value]),
			)
			record.status = response.status
			record.reusedIndex = headers['x-astering-drive-index'] === 'unchanged'
			record.noStore = headers['cache-control']?.includes('no-store') ?? false
			record.diskCache = response.fromDiskCache
			record.etag = Boolean(headers.etag)
		})
		cdp.on('Network.responseReceivedExtraInfo', ({ requestId, statusCode }) => {
			const record = observedImages.get(requestId)
			if (record) record.wireStatus = statusCode
		})
		cdp.on('Network.loadingFailed', ({ requestId, errorText, canceled }) => {
			const record = observedImages.get(requestId)
			if (record) record.failure = canceled ? 'canceled' : errorText
		})
		await context.addInitScript(
			({ active, limit }) => {
				localStorage.setItem('astering.ui.drive-layout', 'list')
				window.driveAction = { click: 0, input: 0 }
				window.driveLongTasks = []
				performance.setResourceTimingBufferSize(8000)
				document.addEventListener('click', () => (window.driveAction.click = performance.now()), true)
				document.addEventListener('input', () => (window.driveAction.input = performance.now()), true)
				new PerformanceObserver((records) => {
					window.driveLongTasks.push(...records.getEntries().map((entry) => entry.duration))
				}).observe({ type: 'longtask', buffered: true })
				const onscreen = (el) => {
					if (!el) return false
					const b = el.getBoundingClientRect()
					return b.width > 0 && b.height > 0 && b.bottom > 0 && b.top < innerHeight
				}
				window.driveWatch = ({ selectors, kind, visible }) => {
					const armed = performance.now()
					const prior = window.driveAction[kind]
					window.drivePaint = null
					const tick = (ts) => {
						const start = window.driveAction[kind]
						if (
							start > prior &&
							start <= ts &&
							selectors.every((selector) => document.querySelector(selector)) &&
							(!visible || onscreen(document.querySelector(selectors[0])))
						) {
							window.drivePaint = ts - start
						} else if (ts - armed < 12_000) requestAnimationFrame(tick)
					}
					requestAnimationFrame(tick)
				}
				window.driveFirst = {}
				const first = (ts) => {
					const row = document.querySelector(
						`.results[aria-busy="false"] button.record[data-file="${active}"]:not(:disabled)`,
					)
					if (onscreen(row)) {
						window.driveFirst.visible ??= ts
						const image = row.querySelector('img')
						if (onscreen(image) && image.complete && image.naturalWidth > 0) window.driveFirst.firstImage = ts
					}
					if (window.driveFirst.firstImage === undefined && ts < limit) requestAnimationFrame(first)
				}
				if (location.pathname === '/drive') requestAnimationFrame(first)
			},
			{ active: counts.active, limit: slow ? 46_000 : 15_000 },
		)

		const root = page.locator('.browser.drive-ui')
		const cards = root.locator('button.record')
		const get = (name) => root.getByRole('button', { name, exact: true })
		const search = root.getByRole('searchbox', { name: '搜索文件名' })
		const tap = (target) => (touch ? target.tap() : target.click())
		const total = (n) => n.toLocaleString('zh-CN')
		const draw = () =>
			page.evaluate(
				() =>
					new Promise((resolve) =>
						requestAnimationFrame(() => requestAnimationFrame(() => resolve(performance.now()))),
					),
			)
		const usable = async (id, number = 60) => {
			await expect(root.locator('.results')).toHaveAttribute('aria-busy', 'false')
			await expect(cards).toHaveCount(number)
			await expect(cards.first()).toHaveAttribute('data-file', String(id))
			await expect(cards.first()).toBeEnabled()
			await expect(cards.first()).toBeInViewport({ ratio: 0.5 })
		}
		const rowProbe = (id) => `.results[aria-busy="false"] button.record[data-file="${id}"]:not(:disabled)`
		const timeAction = async (target, validate, selectors, { kind = 'click', visible = true } = {}) => {
			await page.evaluate((watch) => window.driveWatch(watch), { selectors, kind, visible })
			await target()
			await validate()
			const drawn = await draw()
			const { start, elapsed } = await page.evaluate(
				(kind) => ({
					start: window.driveAction[kind],
					elapsed: window.drivePaint,
				}),
				kind,
			)
			assert.ok(start > 0 && drawn >= start)
			assert.ok(elapsed !== null && elapsed >= 0, `page probe did not see ${selectors.join(' / ')}`)
			return { elapsed, verified: drawn - start }
		}
		const stats = async () => {
			const data = await cdp.send('Performance.getMetrics')
			return Object.fromEntries(
				data.metrics
					.filter((row) =>
						[
							'TaskDuration',
							'LayoutDuration',
							'ScriptDuration',
							'RecalcStyleDuration',
							'LayoutCount',
							'RecalcStyleCount',
						].includes(row.name),
					)
					.map(({ name, value }) => [name, value]),
			)
		}
		const pageStats = async () => {
			if (page.url() === 'about:blank') return { origin: 0, resources: [], long: [] }
			return page.evaluate(() => ({
				origin: performance.timeOrigin,
				resources: performance.getEntriesByType('resource').map((r) => {
					const url = new URL(r.name)
					return {
						scheme: url.protocol.slice(0, -1),
						path: url.pathname,
						start: r.startTime,
						firstByte: r.responseStart,
						end: r.responseEnd,
						encoded: r.encodedBodySize,
						decoded: r.decodedBodySize,
						transferred: r.transferSize,
					}
				}),
				long: window.driveLongTasks,
			}))
		}
		const persist = () => writeFileSync(`${output}/${width}.json`, JSON.stringify(report, null, 2) + '\n')
		const phase = async (name, action) => {
			await milestone('before', width + '-' + name)
			const [beforeMetrics, before] = await Promise.all([stats(), pageStats()])
			const start = network.length
			try {
				const value = await action()
				await draw()
				const [afterMetrics, after] = await Promise.all([stats(), pageStats()])
				report.phases[name] = {
					...value,
					metrics: Object.fromEntries(
						Object.entries(afterMetrics).map(([k, v]) => [k, v - beforeMetrics[k]]),
					),
					longTasks: after.long.slice(before.origin === after.origin ? before.long.length : 0),
					http: network.slice(start),
					resources: after.resources.slice(before.origin === after.origin ? before.resources.length : 0),
				}
				completed.push(name)
				persist()
			} finally {
				await milestone('after', width + '-' + name)
			}
		}
		const capture = async (name) => {
			await page.evaluate(() => document.fonts.ready)
			const geometry = await root.evaluate((el) => {
				const fields = [
					document.documentElement,
					el,
					...el.querySelectorAll('header,.views,.tools,footer,.bulk,.results'),
				]
				return {
					overflow: fields
						.filter((row) => row.scrollWidth > row.clientWidth + 1)
						.map((row) => row.className || row.tagName),
					cards: el.querySelectorAll('button.record').length,
					elements: el.querySelectorAll('*').length,
					searchWidth: el.querySelector('input[type="search"]')?.getBoundingClientRect().width ?? 0,
				}
			})
			if (geometry.overflow.length) report.issues.push({ name, overflow: geometry.overflow })
			await page.screenshot({ path: `${output}/${width}-${name}.png`, animations: 'disabled' })
			return geometry
		}
		const memory = async (name) => {
			await cdp.send('HeapProfiler.collectGarbage')
			await cdp.send('HeapProfiler.collectGarbage')
			const [heap, dom, elements] = await Promise.all([
				cdp.send('Runtime.getHeapUsage'),
				cdp.send('Memory.getDOMCounters'),
				root.locator('*').count(),
			])
			report.memory[name] = { jsUsed: heap.usedSize, jsTotal: heap.totalSize, ...dom, elements }
			persist()
		}

		// During a fast wheel gesture some requests can be superseded, but
		// every actual photo left in the visible pane must eventually decode.
		const visiblePhotos = async () => {
			const done = await page.waitForFunction(() => {
				const results = document.querySelector('.browser.drive-ui .results')
				const pane = results?.getBoundingClientRect()
				if (!pane) return false
				const photos = [...results.querySelectorAll('button.record[title$=".jpg"] > .sample')].filter((el) => {
					const box = el.getBoundingClientRect()
					return box.bottom > Math.max(0, pane.top) && box.top < Math.min(innerHeight, pane.bottom)
				})
				if (
					!photos.length ||
					!photos.every((el) => {
						const image = el.querySelector('img')
						return image?.complete && image.naturalWidth > 0
					})
				)
					return false
				return { count: photos.length, at: performance.now() }
			})
			try {
				return await done.jsonValue()
			} finally {
				await done.dispose()
			}
		}
		const enter = async () => {
			await usable(counts.active)
			await expect(root.locator('footer > .digits').first()).toContainText(total(counts.active))
			const verifiedVisible = await draw()
			await expect(cards.first().locator('img')).toBeVisible()
			await expect
				.poll(() =>
					cards
						.first()
						.locator('img')
						.evaluate((img) => img.complete && img.naturalWidth > 0),
				)
				.toBe(true)
			const verifiedImage = await draw()
			const first = await page.evaluate(() => window.driveFirst)
			assert.ok(first.visible > 0 && first.firstImage >= first.visible)
			return { ...first, verifiedVisible, verifiedImage, fullPane: slow ? await visiblePhotos() : undefined }
		}
		await phase('cold', async () => {
			await page.goto(site + '/drive', { waitUntil: 'domcontentloaded' })
			return enter()
		})
		report.geometry = { cold: await capture('cold') }
		await memory('start')
		await phase('scroll', async () => {
			const results = root.locator('.results')
			const box = await results.boundingBox()
			assert.ok(box && box.height > 100)
			await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
			await page.evaluate(() => {
				window.driveFrames = []
				const tick = (ms) => {
					window.driveFrames.push(ms)
					window.driveFrameHandle = requestAnimationFrame(tick)
				}
				window.driveFrameHandle = requestAnimationFrame(tick)
			})
			const seen = []
			for (let n = 0; n < (smoke ? 12 : 36); n++) {
				await page.mouse.wheel(0, n < (smoke ? 6 : 21) ? 160 : -160)
				await draw()
				seen.push(await results.evaluate((el) => el.scrollTop))
			}
			const frames = await page.evaluate(() => {
				cancelAnimationFrame(window.driveFrameHandle)
				return window.driveFrames.slice(1).map((t, i) => t - window.driveFrames[i])
			})
			assert.ok(Math.max(...seen) > 400, 'wheel input did not scroll the file results')
			const stopped = await page.evaluate(() => performance.now())
			const fullPane = slow ? await visiblePhotos() : undefined
			return {
				frames,
				fullPane,
				finalPaneWait: fullPane ? fullPane.at - stopped : undefined,
				gaps: distribution(frames),
				over50: frames.filter((frame) => frame > 50).length,
				maxY: Math.max(...seen),
			}
		})
		await phase('trash', async () => {
			const timing = await timeAction(
				() => tap(get('回收站')),
				() => usable(counts.active + counts.trash),
				[rowProbe(counts.active + counts.trash)],
			)
			await expect(root.locator('footer > .digits').first()).toContainText(total(counts.trash))
			return timing
		})
		report.geometry.trash = await capture('trash')
		await phase('scope-revisit', async () => {
			const away = [],
				back = []
			for (let i = 0; i < (smoke ? 3 : width === 1366 ? 50 : 8); i++) {
				back.push(
					await timeAction(
						() => tap(get('全部文件')),
						() => usable(counts.active),
						[rowProbe(counts.active)],
					),
				)
				away.push(
					await timeAction(
						() => tap(get('回收站')),
						() => usable(counts.active + counts.trash),
						[rowProbe(counts.active + counts.trash)],
					),
				)
			}
			await tap(get('全部文件'))
			await usable(counts.active)
			return {
				away,
				back,
				trash: distribution(away.map((item) => item.elapsed)),
				library: distribution(back.map((item) => item.elapsed)),
			}
		})
		await memory('after-scopes')
		await phase('search', async () => {
			const times = []
			for (let n = 1; n <= (smoke ? 3 : 12); n++) {
				times.push(
					await timeAction(
						() => search.fill('编号-' + String(n + 11).padStart(5, '0')),
						() => usable(n + 11, 1),
						[rowProbe(n + 11)],
						{ kind: 'input' },
					),
				)
			}
			await search.fill('')
			await usable(counts.active)
			return { times, timing: distribution(times.map((item) => item.elapsed)) }
		})
		await phase('select', async () => {
			await tap(root.locator('.manage'))
			const times = []
			for (let i = 0; i < (smoke ? 3 : 12); i++) {
				times.push(
					await timeAction(
						() => tap(get('全选本页')),
						async () => {
							await expect(root.locator('.count strong')).toContainText('60 / 60')
							await expect(root.locator('button.record[aria-pressed=true]')).toHaveCount(60)
						},
						['.bulk .count strong', '.results li:nth-child(60) .record[aria-pressed="true"]'],
					),
				)
				await tap(get('取消本页'))
				await expect(root.locator('button.record[aria-pressed=true]')).toHaveCount(0)
			}
			await tap(cards.first())
			await tap(cards.nth(1))
			await expect(root.locator('button.record[aria-pressed=true]')).toHaveCount(2)
			return { times, timing: distribution(times.map((item) => item.elapsed)) }
		})
		const dialog = page.locator('dialog[open]').last()
		await phase('review', async () => {
			const timing = await timeAction(
				() => tap(root.locator('.commands .critical')),
				async () => {
					await expect(dialog.locator('[data-status="protected"]')).toHaveCount(1)
					await expect(dialog.locator('[data-status="ready"]')).toHaveCount(1)
				},
				['dialog[open] [data-status="protected"]', 'dialog[open] [data-status="ready"]'],
			)
			await expect(dialog.locator('button.danger')).toBeDisabled()
			return timing
		})
		report.geometry.review = await capture('review')
		await tap(dialog.getByRole('button', { name: '取消', exact: true }))
		await tap(root.locator('.manage'))
		await phase('reference', async () => {
			const link = dialog.locator('.where a')
			const timing = await timeAction(
				() => tap(cards.first()),
				async () => {
					await expect(link).toHaveAttribute('href', '/tasks/' + references.task)
					await expect(dialog.locator('.where')).toContainText('关联网盘样本')
				},
				[`dialog[open] .where a[href="/tasks/${references.task}"]`],
				{ visible: false },
			)
			const belowFold = await link.evaluate((el) => {
				const body = el.closest('dialog > .inner')
				return Math.max(0, el.getBoundingClientRect().bottom - body.getBoundingClientRect().bottom)
			})
			await link.scrollIntoViewIfNeeded()
			await expect(link).toBeInViewport({ ratio: 0.9 })
			assert.ok(!network.some((row) => row.path === `/api/v2/drive/files/${counts.active}/download`))
			return { ...timing, belowFold }
		})
		report.geometry.reference = await capture('reference')
		await page.keyboard.press('Escape')
		await phase('revalidation', async () => {
			const body = await page.evaluate(
				async ({ file, token }) => {
					const link = '/api/v2/drive/files/' + file + '/download'
					const headers = { Authorization: 'Bearer ' + token }
					const first = await fetch(link, { cache: 'no-cache', headers })
					const firstBytes = Array.from(new Uint8Array(await first.arrayBuffer()))
					const second = await fetch(link, { cache: 'no-cache', headers })
					const secondBytes = Array.from(new Uint8Array(await second.arrayBuffer()))
					return {
						firstBytes,
						secondBytes,
						statuses: [first.status, second.status],
						etag: first.headers.has('ETag'),
						cacheControl: first.headers.get('Cache-Control'),
					}
				},
				{ file: counts.active, token },
			)
			assert.deepEqual(body.statuses, [200, 200])
			assert.equal(body.etag, true)
			assert.match(body.cacheControl, /private.*no-cache|no-cache.*private/)
			assert.deepEqual(body.firstBytes, body.secondBytes)
			assert.equal(
				createHash('sha256').update(Buffer.from(body.firstBytes)).digest('hex'),
				references.original_sha256,
			)
			return {
				statuses: body.statuses,
				originalBytes: body.firstBytes.length,
				revalidation: body.cacheControl,
			}
		})
		const originalCalls = report.phases.revalidation.http.filter((row) => row.type === 'original')
		assert.equal(originalCalls.length, 2)
		assert.equal(originalCalls[1].wireStatus, 304, 'browser did not revalidate the cached original')
		await phase('warm', async () => {
			await page.reload({ waitUntil: 'domcontentloaded' })
			return enter()
		})
		await memory('after-reload')
		await phase('leave', async () => {
			await tap(root.locator('.disk-control'))
			await expect(root).toHaveCount(0)
			assert.match(page.url(), /\/user\/settings\/storage/)
			return {}
		})
		await memory('after-leave')
		if (previewSets) {
			const groups = network.filter((row) => row.type === 'preview-group')
			assert.ok(
				groups.some((row) => row.status === 200 && row.etag),
				'no successful viewport group',
			)
			assert.ok(groups.every((row) => row.group >= 2 && row.group <= 4))
			console.log(
				'preview groups',
				groups.length,
				'items',
				groups.reduce((s, row) => s + row.group, 0),
			)
		}
		assert.deepEqual(jsErrors, [])
		assert.deepEqual(external, [])
		report.completed = completed
		persist()
		console.log('PASS', width, completed.join(','), 'issues', JSON.stringify(report.issues))
	} finally {
		report.completed = completed
		writeFileSync(`${output}/${width}.json`, JSON.stringify(report, null, 2) + '\n')
		await context.close()
	}
}

try {
	for (const width of widths) await scenario(width)
} finally {
	await browser.close()
}
