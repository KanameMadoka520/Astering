import assert from 'node:assert/strict'
import { appendFileSync } from 'node:fs'
import { chromium, expect as baseExpect } from '@playwright/test'
import { collectBoardWaterfall } from './board-reading-waterfall.mjs'

const { LAB_ORIGIN: base, LAB_LOGIN, BOARD_ISOLATED_CLONE, LONG_BODY_RUN } = process.env
assert.match(base ?? '', /^http:\/\/127\.0\.0\.1:[1-9]\d+$/)
assert.match(BOARD_ISOLATED_CLONE ?? '', /^rehearsal_[a-f0-9]{12}_a$/)
assert.ok(LAB_LOGIN)
const { fixture, rounds, turn, slow, publicAssets } = JSON.parse(LONG_BODY_RUN)
const expect = baseExpect.configure({ timeout: 50000 })

function observe() {
	const tasks = []
	const observer = new PerformanceObserver((entries) => tasks.push(...entries.getEntries()))
	observer.observe({ type: 'longtask' })
	const paints = new Map()
	if (PerformanceObserver.supportedEntryTypes.includes('element')) {
		new PerformanceObserver((records) => {
			for (const item of records.getEntries()) {
				if (item.identifier.startsWith('long-body-') && !paints.has(item.identifier))
					paints.set(item.identifier, item.presentationTime || item.renderTime)
			}
		}).observe({ type: 'element' })
	}
	let current,
		serial = 0
	const timings = []
	window.longBodyTimings = () => timings
	const ms = (value) => Math.round(value * 10) / 10
	const afterFrame = (action) => requestAnimationFrame(() => setTimeout(action, 0))
	window.beginLongBody = (record) => {
		current = { record, label: 'long-body-' + serial++ }
	}
	window.finishLongBody = async () => {
		const sample = current
		if (!sample?.result) throw Error('Expected a trusted touch click')
		await sample.result
		const during = tasks.filter(
			(task) => task.startTime < sample.body && task.startTime + task.duration > sample.up,
		)
		const paint = paints.get(sample.label)
		timings.push({ up: sample.up, primary: sample.primary, body: sample.body, title: paint ?? null })
		return {
			titlePaint: paint ? ms(paint - sample.up) : null,
			primary: ms(sample.primary - sample.up),
			body: ms(sample.body - sample.up),
			longTasks: during.length,
			longestTask: ms(Math.max(0, ...during.map((task) => task.duration))),
		}
	}
	window.addEventListener(
		'pointerup',
		(event) => {
			if (current && !current.result && event.isTrusted && event.pointerType === 'touch')
				current.up = event.timeStamp
		},
		true,
	)
	window.addEventListener(
		'click',
		(event) => {
			const sample = current
			if (!sample?.up || sample.result || !event.isTrusted) return
			const { record } = sample
			sample.result = new Promise((resolve, reject) => {
				let primaryQueued = false
				const pending = new MutationObserver(probe)
				const timeout = setTimeout(() => {
					pending.disconnect()
					reject(Error('Task milestones did not settle'))
				}, 14000)
				function probe() {
					const modal = document.querySelector('dialog.detail[open]')
					const title = modal?.querySelector('h3')
					if (
						title?.textContent.trim() !== record.title ||
						new URL(location.href).searchParams.get('task') !== String(record.id)
					)
						return
					if (title.getAttribute('elementtiming') !== sample.label)
						title.setAttribute('elementtiming', sample.label)
					if (!modal.querySelector('.tools button:not(:disabled, [aria-disabled="true"])')) return
					if (!primaryQueued) {
						primaryQueued = true
						afterFrame(() => {
							sample.primary = performance.now()
						})
					}
					const body = modal.querySelector('.description .task-body')
					if (
						body?.firstElementChild?.textContent !== record.marker ||
						body.lastElementChild?.textContent !== 'End ' + record.marker ||
						!modal.querySelector('.discussion')
					)
						return
					const contentReady = record.attachment
						? body.querySelectorAll('.task-image').length === 1
						: body.querySelectorAll('li[data-type="taskItem"] > input:not(:disabled)').length === 8
					if (!contentReady) return
					pending.disconnect()
					afterFrame(() => {
						sample.body = performance.now()
						clearTimeout(timeout)
						setTimeout(resolve, 240)
					})
				}
				pending.observe(document, { subtree: true, childList: true, attributes: true, characterData: true })
				probe()
			})
		},
		true,
	)
}

const browser = await chromium.launch()
async function trial(shape, round) {
	const network = []
	let stage = 'before first open'
	const context = await browser.newContext({
		serviceWorkers: 'block',
		locale: 'zh-CN',
		hasTouch: true,
		isMobile: true,
		viewport: { width: 390, height: 844 },
	})
	try {
		const invalid = []
		await context.route('**/*', (route) => {
			const request = route.request()
			const url = new URL(request.url())
			const allowed =
				url.origin === base &&
				(['GET', 'HEAD'].includes(request.method()) ||
					(request.method() === 'POST' && url.pathname === '/api/v2/user/token/refresh'))
			if (allowed || ['data:', 'blob:'].includes(url.protocol)) return route.continue()
			invalid.push(url.origin !== base ? 'external request' : 'unexpected mutation')
			return route.abort()
		})
		await context.routeWebSocket(
			(url) => url.host !== new URL(base).host,
			(ws) => {
				invalid.push('external websocket')
				ws.close()
			},
		)
		const login = await context.request.post(base + '/api/v2/login', {
			data: { username: 'mapper', password: LAB_LOGIN },
			maxRedirects: 0,
		})
		assert.ok(login.ok(), `Fixture sign-in returned ${login.status()}`)
		const pair = fixture.pairs[shape]
		await context.addInitScript(observe)
		const page = await context.newPage()
		page.on('pageerror', (event) => invalid.push(event.name))
		page.setDefaultTimeout(50000)
		const cdp = await context.newCDPSession(page)
		await cdp.send('Emulation.setCPUThrottlingRate', { rate: 4 })
		let seen
		const fixtureTasks = new Map(
			Object.entries(fixture.pairs).flatMap(([kind, pair]) =>
				pair.map((record) => [String(record.id), `${kind} ${record.kib} KiB`]),
			),
		)
		const requests = new WeakMap()
		const now = () => Math.round(performance.now())
		page.on('request', (request) => {
			if (request.method() !== 'GET') return
			const url = new URL(request.url())
			const parts = /^\/api\/v2\/tasks\/(\d+)(?:\/attachments\/(\d+)(\/preview)?)?$/.exec(url.pathname)
			const fixtureTask = parts && fixtureTasks.get(parts[1])
			if (url.origin === base && fixtureTask) {
				const kind = parts[3] ? 'preview' : parts[2] ? 'original' : 'detail'
				const entry = { stage, fixtureTask, kind, requested: now() }
				network.push(entry)
				requests.set(request, entry)
			}
			if (!seen) return
			const target = '/api/v2/tasks/' + seen.record.id
			if (url.pathname === target) seen.detailRequests++
			if (url.pathname.startsWith(target + '/attachments/')) {
				const preview = target + '/attachments/' + seen.record.attachment + '/preview'
				if (url.pathname === preview && url.searchParams.get('size') === 'xl') seen.previewRequests++
				else invalid.push('unexpected attachment request')
			}
		})
		page.on('response', (response) => {
			const entry = requests.get(response.request())
			if (entry) Object.assign(entry, { status: response.status(), response: now() })
		})
		page.on('requestfailed', (request) => {
			const entry = requests.get(request)
			if (entry) Object.assign(entry, { failure: request.failure()?.errorText, failed: now() })
		})
		const navStart = performance.now()
		await page.goto(base + fixture.board, { waitUntil: 'domcontentloaded' })
		assert.deepEqual(await page.evaluate(() => [innerWidth, innerHeight]), [390, 844])
		const dialog = page.locator('dialog.detail[open]')
		const card = (record) => page.locator('[data-board] [data-open="' + record.id + '"]')
		const first = pair[(round - 1) % 2]
		const adjacent = pair[round % 2]
		await expect(page.locator('[data-board] [data-station]')).toHaveCount(30)
		await card(first).scrollIntoViewIfNeeded()
		const boardAt = performance.now()
		const boardMs = Math.round(boardAt - navStart)
		await page.waitForTimeout(360)

		async function touch(control) {
			const point = await control.evaluate((node) => {
				const box = node.getBoundingClientRect()
				const x = Math.round(box.left + box.width / 2),
					y = Math.round(box.top + box.height / 2)
				return node.getAttribute('aria-disabled') !== 'true' && node.contains(document.elementFromPoint(x, y))
					? { x, y }
					: null
			})
			assert.ok(point, 'Expected hit-testable touch control')
			await page.touchscreen.tap(point.x, point.y)
		}

		async function sample(phase, record, control) {
			stage = phase + ' · ' + record.kib + ' KiB'
			await control.scrollIntoViewIfNeeded()
			seen = { record, detailRequests: 0, previewRequests: 0 }
			await page.evaluate((record) => window.beginLongBody(record), record)
			await touch(control)
			const milestones = await page.evaluate(() => window.finishLongBody())
			const previewBeforeReveal = seen.previewRequests
			let previewDecoded = null
			if (record.attachment) {
				const photo = dialog.locator('.description .task-body .task-image')
				const start = await page.evaluate(() => performance.now())
				await photo.scrollIntoViewIfNeeded()
				await expect
					.poll(() => photo.evaluate((node) => node.querySelector('img')?.naturalWidth ?? 0))
					.toBeGreaterThan(0)
				previewDecoded = await page.evaluate(
					(start) => Math.round((performance.now() - start) * 10) / 10,
					start,
				)
			}
			const requestCounts = { detailRequests: seen.detailRequests, previewRequests: seen.previewRequests }
			seen = undefined
			assert.ok(milestones.body >= milestones.primary && milestones.primary > 0)
			assert.equal(
				requestCounts.previewRequests,
				record.attachment ? 1 : 0,
				`Unexpected preview count in ${stage}, ${JSON.stringify({ ...requestCounts, previewBeforeReveal, previewDecoded })}`,
			)
			assert.deepEqual(invalid, [])
			return {
				phase,
				shape,
				round,
				kib: record.kib,
				bytes: record.size,
				chromium: browser.version(),
				...milestones,
				...requestCounts,
				previewBeforeReveal,
				previewDecoded,
			}
		}

		const firstResult = await sample('first', first, card(first))
		const directions = dialog.locator('.navigation > button[aria-disabled]')
		await expect(directions).toHaveCount(2)
		const adjacentResult = await sample('adjacent', adjacent, directions.nth(round % 2))
		const close = dialog.locator('[data-detail-close]')
		await close.scrollIntoViewIfNeeded()
		await touch(close)
		await expect(dialog).toHaveCount(0)
		const reopenResult = await sample('reopen', adjacent, card(adjacent))
		for (const result of [firstResult, adjacentResult, reopenResult])
			appendFileSync(process.env.MEASURE_TARGET, JSON.stringify({ ...result, turn, slow, boardMs }) + '\n')
		const waterfall = await page.evaluate(collectBoardWaterfall, {
			clockOrigin: performance.timeOrigin,
			navStart,
			boardAt,
			publicAssets,
		})
		appendFileSync(
			process.env.WATERFALL_TARGET,
			JSON.stringify({ turn, slow, shape, round, boardMs, chromium: browser.version(), ...waterfall }) + '\n',
		)
	} catch (error) {
		console.error('Stage', stage, 'fixture network', JSON.stringify(network))
		throw error
	} finally {
		await context.close()
	}
}

try {
	for (let round = 1; round <= rounds; round++) {
		const shapes = (round + turn) % 2 ? ['image', 'checklist'] : ['checklist', 'image']
		for (const shape of shapes) {
			try {
				await trial(shape, round)
			} catch (error) {
				console.error('Failed', turn, round, shape, error.stack)
				if (error instanceof assert.AssertionError)
					console.error('actual', error.actual, 'expected', error.expected)
				process.exitCode = 1
				break
			}
		}
		if (process.exitCode) break
	}
} finally {
	await browser.close()
}
