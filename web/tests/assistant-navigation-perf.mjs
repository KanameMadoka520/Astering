import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { appendFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { chromium, expect as baseExpect } from '@playwright/test'

const {
	origin,
	maps,
	credentials,
	evidence,
	note,
	chat,
	rounds,
	traceHops,
	throttleWidth = 390,
} = JSON.parse(readFileSync(0, 'utf8'))
assert.match(origin, /^http:\/\/127\.0\.0\.1:\d+$/)
assert.match(evidence, /\/assistive-perf-[a-z0-9-]+$/)
assert.ok([2, 20].includes(rounds))
assert.ok([390, 1366].includes(throttleWidth))
assert.ok(!process.env.DATABASE_URL)
const browser = await chromium.launch({
	executablePath: process.env.BROWSER_PATH,
})
const expect = baseExpect.configure({ timeout: 10_000 })
const buttonVoice = 'button[aria-label="语音控制"]'
const closeVoice = '.voice-unit button[aria-label="关闭语音面板"]'
const voiceInput = '.voice-unit[open] [aria-label="输入指令"]'
const paces = ['ai', 'notes', 'automations', 'voice-open', 'voice-close']
const targets = {
	ai: { click: 'a[href="/ai"]', path: '/ai', content: 'main button.ar-recent', text: chat },
	notes: { click: 'a[href="/notes"]', path: '/notes', content: 'main a[data-note] strong', text: note },
	automations: {
		click: 'a[href="/automations"]',
		path: '/automations',
		content: 'main .dispatch aside p.notice',
		text: '还没有计划。可以从模板开始。',
	},
	'voice-open': { click: buttonVoice, path: '/automations', content: voiceInput },
	'voice-close': { click: closeVoice, path: '/automations', content: 'main .dispatch aside p.notice' },
}

function prepare() {
	window.assistiveDocument = Math.random()
	window.assistiveCapture = 0
	if (navigator.mediaDevices) {
		navigator.mediaDevices.getUserMedia = () => {
			window.assistiveCapture++
			return Promise.reject(new DOMException('Recording is outside this probe', 'NotAllowedError'))
		}
	}
}

function installMeasure({ label, target, key, trace, mobile }) {
	window.assistiveMeasurement = new Promise((resolve) => {
		const capture = (event) => {
			if (!event.isTrusted || !event.target.closest(target.click)) return
			document.removeEventListener('click', capture, true)
			const start = performance.now()
			clearTimeout(unused)
			if (trace) performance.mark('assistive:' + key + ':click')
			let feedback, committed, effective, candidate, frameId, priorTimestamp
			let ready = 0
			let motionFrames = 0
			const frames = []
			const timeout = setTimeout(() => {
				cancelAnimationFrame(frameId)
				resolve({
					error: 'timed out waiting for readable content',
					feedback,
					effective,
					frames: frames.length,
				})
			}, 5_000)
			function visible(node) {
				if (
					!(node instanceof HTMLElement) ||
					!node.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })
				)
					return false
				const rect = node.getBoundingClientRect()
				return rect.top < innerHeight && rect.bottom > 0 && rect.left < innerWidth && rect.right > 0
			}
			function step(ts) {
				if (ts === priorTimestamp) {
					frameId = requestAnimationFrame(step)
					return
				}
				priorTimestamp = ts
				const now = performance.now()
				frames.push(now - start)
				if (trace) performance.mark('assistive:' + key + ':frame')
				const drawer = document.querySelector('#mobile-menu[open]')
				const voice = document.querySelector('button[aria-label="语音控制"]')
				const dialog = document.querySelector('.voice-unit[open]')
				const active = location.pathname === target.path && !drawer
				const local =
					label === 'voice-open'
						? voice?.getAttribute('aria-expanded') === 'true'
						: label === 'voice-close'
							? !dialog
							: mobile
								? !drawer
								: active && document.querySelector('#rail ' + target.click + '[aria-current="page"]')
				if (local && feedback === undefined) feedback = now - start
				if (active && committed === undefined && !label.startsWith('voice-')) committed = now - start
				let content =
					active &&
					Array.from(document.querySelectorAll(target.content)).find((node) => {
						return (
							(!target.text || node.textContent.includes(target.text)) &&
							visible(node) &&
							!node.disabled &&
							!node.readOnly
						)
					})
				if (label === 'voice-open' && (!dialog || voice?.getAttribute('aria-busy') === 'true'))
					content = undefined
				if (label === 'voice-close' && dialog) content = undefined
				if (content) {
					ready++
					if (ready === 1) candidate = now - start
					if (ready >= 2 && effective === undefined) effective = now - start
				} else {
					ready = 0
				}
				const region = label === 'voice-open' ? dialog : document.querySelector('main')
				const motion =
					ready > 0 &&
					region?.getAnimations({ subtree: true }).some((animation) => animation.playState === 'running')
				if (motion) motionFrames++
				if (ready >= 3 && !motion) {
					clearTimeout(timeout)
					if (trace) performance.mark('assistive:' + key + ':end')
					resolve({
						at: start,
						feedback,
						committed,
						candidate,
						effective,
						settled: now - start,
						frames,
						motionFrames,
					})
				} else frameId = requestAnimationFrame(step)
			}
			frameId = requestAnimationFrame(step)
		}
		const unused = setTimeout(() => {
			document.removeEventListener('click', capture, true)
			resolve({ error: 'trusted click was not delivered' })
		}, 10_000)
		document.addEventListener('click', capture, true)
	})
}

function counts(rows) {
	const summary = Object.create(null)
	for (const name of rows) summary[name] = (summary[name] ?? 0) + 1
	return summary
}

function percentile(values, ratio) {
	const sorted = [...values].sort((a, b) => a - b)
	return Math.round(10 * sorted[Math.ceil(sorted.length * ratio) - 1]) / 10
}

function statistics(field, rows) {
	const values = rows.map((row) => row[field])
	return { p50: percentile(values, 0.5), p95: percentile(values, 0.95), max: percentile(values, 1) }
}

async function traceFrames(cdp, action) {
	const traces = []
	const capture = ({ value }) => {
		for (const { name, cat, ph, ts, dur, pid, tid } of value) {
			if (
				(cat?.includes('blink.user_timing') && name.startsWith('assistive:')) ||
				(ph === 'X' &&
					['RunTask', 'UpdateLayoutTree', 'Layout', 'Paint', 'EvaluateScript', 'RunMicrotasks'].includes(
						name,
					))
			)
				traces.push({ name, ts, dur, pid, tid })
		}
	}
	cdp.on('Tracing.dataCollected', capture)
	await cdp.send('Tracing.start', {
		categories: 'blink.user_timing,devtools.timeline,disabled-by-default-devtools.timeline',
		transferMode: 'ReportEvents',
	})
	try {
		await action()
	} finally {
		const ended = new Promise((resolve) => cdp.once('Tracing.tracingComplete', resolve))
		await cdp.send('Tracing.end')
		await ended
		cdp.off('Tracing.dataCollected', capture)
	}
	const keys = new Map()
	for (const event of traces) {
		if (!event.name.startsWith('assistive:')) continue
		const [, key, stage] = event.name.split(':')
		const row = keys.get(key) ?? { frames: [] }
		keys.set(key, row)
		if (stage === 'frame') row.frames.push(event.ts)
		else row[stage] = event
	}
	return Array.from(keys, ([key, { click, end, frames }]) => {
		assert.ok(click && end && frames.length >= 3)
		const main = traces.filter(
			(task) =>
				task.pid === click.pid && task.tid === click.tid && task.ts < end.ts && task.ts + task.dur > click.ts,
		)
		const overlap = (task, first, last) =>
			Math.max(0, Math.min(last, task.ts + task.dur) - Math.max(first, task.ts))
		const tasks = main.filter((task) => task.name === 'RunTask').sort((a, b) => a.ts - b.ts)
		assert.ok(tasks.length, 'renderer main thread timer slices')
		const intervals = [click.ts, ...frames]
		const busy = intervals.slice(1).map((right, index) => {
			let until = intervals[index],
				work = 0
			for (const task of tasks) {
				work += overlap(task, until, right)
				until = Math.max(until, Math.min(right, task.ts + task.dur))
			}
			return Math.round(work / 100) / 10
		})
		const components = Object.fromEntries(
			['UpdateLayoutTree', 'Layout', 'Paint', 'EvaluateScript', 'RunMicrotasks'].map((name) => [
				name,
				Math.round(
					main.filter((e) => e.name === name).reduce((sum, e) => sum + overlap(e, click.ts, end.ts), 0) / 100,
				) / 10,
			]),
		)
		return { key, busy, components, longTasks: tasks.filter((e) => e.dur >= 50_000).length }
	})
}

async function phase(name) {
	const line = new Date().toISOString() + ' ' + name
	await appendFile(join(evidence, 'browser-phases.log'), line + '\n')
	console.log(line)
}

function contextOptions(width) {
	return {
		locale: 'zh-CN',
		viewport: { width, height: width === 390 ? 844 : 900 },
		isMobile: width === 390,
		hasTouch: width === 390,
		reducedMotion: 'no-preference',
	}
}

async function journey(width) {
	const mobile = width === 390
	const cpuSlowdown = width === throttleWidth ? 4 : 1
	const context = await browser.newContext(contextOptions(width))
	const page = await context.newPage()
	const cdp = await context.newCDPSession(page)
	let subscribed = false
	let stage = 'login',
		documents = 0,
		watch = false,
		windowReads
	const errors = [],
		writes = [],
		external = [],
		requestFailures = [],
		httpFailures = [],
		liveAudio = [],
		rows = []
	const click = (node) => (mobile ? node.tap() : node.click())
	await context.addInitScript(prepare)
	page.on('pageerror', (error) => errors.push(error.name))
	page.on('request', (req) => {
		const address = new URL(req.url())
		if (req.resourceType() === 'document') documents++
		if (['http:', 'https:'].includes(address.protocol) && address.origin !== origin)
			external.push(req.resourceType())
		if (!watch || !address.pathname.startsWith('/api/')) return
		if (!['GET', 'HEAD', 'OPTIONS'].includes(req.method())) writes.push([req.method(), address.pathname])
		else windowReads?.push(address.pathname)
	})
	page.on('requestfailed', (req) => {
		if (!watch) return
		const address = new URL(req.url())
		requestFailures.push([address.pathname, req.failure()?.errorText])
	})
	page.on('response', (res) => {
		if (watch && res.status() >= 400) httpFailures.push([new URL(res.url()).pathname, res.status()])
	})
	page.on('websocket', (socket) => {
		const address = new URL(socket.url())
		if (address.href !== origin.replace('http:', 'ws:') + '/api/v2/ws') {
			liveAudio.push(address.pathname)
			return
		}
		socket.on('framereceived', ({ payload }) => {
			if (typeof payload !== 'string' || !payload.includes('auth.success')) return
			const event = JSON.parse(payload)
			if (event.action === 'auth.success' && event.subscribed?.includes('ai.connections.changed'))
				subscribed = true
		})
	})
	page.setDefaultTimeout(10_000)
	const voice = page.getByRole('button', { name: '语音控制', exact: true })
	const command = page.getByRole('textbox', { name: '输入指令', exact: true })
	const menu = page.locator('#mobile-menu')
	const selectorFor = (label) =>
		page.locator(targets[label].content).filter({ hasText: targets[label].text }).first()
	async function navLink(label) {
		if (mobile) {
			await click(page.locator('[data-open-navigation]:visible').first())
			await expect(menu).toBeVisible()
		}
		return page.locator(targets[label].click + ':visible').first()
	}
	async function sample(label, name, cycle, trace = false) {
		stage = `${width} ${name} ${cycle} ${label}`
		const target = targets[label]
		const nav = ['ai', 'notes', 'automations'].includes(label)
		const link = nav ? await navLink(label) : page.locator(target.click + ':visible').first()
		windowReads = []
		const key = `${cycle}-${label}`
		await page.evaluate(installMeasure, { label, target, key, trace, mobile })
		await click(link)
		const result = await page.evaluate(() => window.assistiveMeasurement)
		assert.ok(!result.error, `${stage} ${JSON.stringify(result)}`)
		assert.ok(
			result.feedback >= 0 && result.effective >= result.candidate && result.settled >= result.effective,
		)
		if (nav) assert.ok(result.committed >= 0 && result.committed <= result.effective)
		const untilSettled = counts(windowReads)
		await page.waitForTimeout(100)
		const reads = counts(windowReads)
		windowReads = undefined
		const row = { width, name, cycle, label, ...result, untilSettled, reads }
		await appendFile(join(evidence, `${width}-samples.jsonl`), JSON.stringify(row) + '\n')
		if (name === 'hot') rows.push(row)
		if (nav) await expect(menu).not.toBeVisible()
		if (label === 'voice-open') await expect(command).toBeEditable()
		if (label === 'voice-close') await expect(command).toHaveCount(0)
		return row
	}
	try {
		await phase(`${width}-login`)
		await page.goto(origin + '/ai', { waitUntil: 'domcontentloaded' })
		await page.locator('input[autocomplete=username]').fill(credentials.username)
		await page.locator('#password').fill(credentials.password)
		const reply = page.waitForResponse((response) => new URL(response.url()).pathname === '/api/v2/login')
		await page.locator('button[type=submit]').click()
		assert.equal((await reply).status(), 200, 'interactive login')
		await expect(page).toHaveURL(origin + '/ai')
		await expect(selectorFor('ai')).toBeVisible()
		await expect.poll(() => subscribed).toBe(true)
		const openedDocument = await page.evaluate(() => window.assistiveDocument)
		const openedDocuments = documents
		watch = true
		if (cpuSlowdown > 1) await cdp.send('Emulation.setCPUThrottlingRate', { rate: cpuSlowdown })
		await phase(`${width}-warmup-start`)
		for (const label of paces.slice(1)) await sample(label, 'warmup', 0)
		for (const label of paces) await sample(label, 'warmup', 1)
		const finish = maps
			? await (await import('./route-profile.mjs')).startProfile(cdp, origin, maps)
			: undefined
		await phase(`${width}-hot-start`)
		for (let cycle = 1; cycle <= rounds; cycle++) {
			for (const label of paces) await sample(label, 'hot', cycle)
		}
		await phase(`${width}-hot-end`)
		if (finish) {
			const totals = await finish(rows.map(({ label: path, at, effective: ms }) => ({ path, at, ms })))
			await writeFile(join(evidence, `${width}-profile.json`), JSON.stringify(totals, null, 2) + '\n')
		}
		const summary = Object.fromEntries(
			paces.map((label) => {
				const steps = rows.filter((row) => row.label === label)
				return [
					label,
					{
						samples: steps.length,
						feedback: statistics('feedback', steps),
						committed: steps[0].committed === undefined ? undefined : statistics('committed', steps),
						effective: statistics('effective', steps),
						settled: statistics('settled', steps),
						reads: counts(
							steps.flatMap((step) =>
								Object.entries(step.reads).flatMap(([name, count]) => Array(count).fill(name)),
							),
						),
						longestFrameGapMs:
							Math.round(
								Math.max(
									...steps.flatMap((step) =>
										step.frames.map((frame, i) => frame - (step.frames[i - 1] ?? 0)),
									),
								) * 10,
							) / 10,
					},
				]
			}),
		)
		await writeFile(join(evidence, `${width}-hot.json`), JSON.stringify(summary, null, 2) + '\n')
		console.log(width, 'hot', JSON.stringify(summary))
		await phase(`${width}-trace-start`)
		const traces = await traceFrames(cdp, async () => {
			for (let cycle = 1; cycle <= (rounds === 2 ? 1 : 4); cycle++) {
				for (const label of paces) await sample(label, 'trace', cycle, true)
			}
		})
		await writeFile(join(evidence, `${width}-main-frames.json`), JSON.stringify(traces, null, 2) + '\n')
		await phase(`${width}-trace-end`)
		if (traceHops) {
			await phase(`${width}-hops-start`)
			const { orderedHops } = await import('./assistive-hops.mjs')
			const hops = await orderedHops({ page, cdp, navLink, click, targets })
			await writeFile(join(evidence, `${width}-hops.json`), JSON.stringify(hops, null, 2) + '\n')
			await phase(`${width}-hops-end`)
			const { probeFirstAction } = await import('./assistive-first-action.mjs')
			const interactions = []
			for (let cycle = 1; cycle <= (rounds === 2 ? 2 : 10); cycle++) {
				for (const label of ['ai', 'notes']) {
					stage = `${width} first action ${cycle} ${label}`
					await click(await navLink(label))
					await expect(page).toHaveURL(origin + targets[label].path)
					await expect(menu).not.toBeVisible()
					interactions.push(
						await probeFirstAction({
							page,
							label,
							click,
							noteTitle: note,
							noteContent: '镜片清洁和校准记录。',
						}),
					)
				}
			}
			await writeFile(join(evidence, `${width}-actions.json`), JSON.stringify(interactions, null, 2) + '\n')
			await phase(`${width}-actions-end`)
		}
		await page.emulateMedia({ reducedMotion: 'reduce' })
		if (cpuSlowdown > 1) await cdp.send('Emulation.setCPUThrottlingRate', { rate: 1 })
		assert.equal(await page.evaluate(() => matchMedia('(prefers-reduced-motion: reduce)').matches), true)
		await phase(`${width}-reduced-start`)
		const motionFrames = {}
		for (const label of paces.slice(0, 4)) {
			const row = await sample(label, 'reduced', 1)
			motionFrames[label] = row.motionFrames
			await page.screenshot({ path: join(evidence, `${width}-reduced-${label}.png`) })
			if (label === 'notes') {
				await click(selectorFor('notes'))
				await click(page.getByRole('button', { name: /^转录/ }))
				const recorder = page.getByRole('region', { name: '录音仪', exact: true })
				await expect(recorder).toHaveAttribute('data-detail', 'static')
				await page.screenshot({ path: join(evidence, `${width}-reduced-recorder.png`) })
			}
		}
		await command.fill('打开我的笔记')
		await expect(command).toHaveValue('打开我的笔记')
		await expect(page.getByRole('button', { name: '执行指令', exact: true })).toBeEnabled()
		const dialogMotion = await page.locator('.voice-unit[open]').evaluate((node) => {
			return node.getAnimations({ subtree: true }).filter((animation) => animation.playState === 'running')
				.length
		})
		await page.keyboard.press('Escape')
		await expect(command).toHaveCount(0)
		await expect(voice).toBeVisible()
		await expect(voice).toHaveAttribute('aria-expanded', 'false')
		const reduced = {
			dialogMotion,
			motionFrames,
			voiceFocusRestored: await voice.evaluate((node) => document.activeElement === node),
			recorder: 'static',
		}
		assert.equal(dialogMotion, 0)
		assert.equal(motionFrames['voice-open'], 0)
		assert.equal(await page.evaluate(() => window.assistiveDocument), openedDocument)
		assert.equal(await page.evaluate(() => window.assistiveCapture), 0)
		assert.equal(documents, openedDocuments)
		assert.deepEqual(writes, [])
		assert.deepEqual(external, [])
		assert.deepEqual(errors, [])
		assert.deepEqual(liveAudio, [])
		assert.deepEqual(httpFailures, [])
		assert.deepEqual(
			requestFailures.filter(([, reason]) => reason !== 'net::ERR_ABORTED'),
			[],
		)
		await writeFile(
			join(evidence, `${width}-checks.json`),
			JSON.stringify(
				{
					width,
					cpuSlowdown,
					browser: browser.version(),
					documentsDuringJourney: documents - openedDocuments,
					subscribed,
					pageErrors: errors.length,
					httpFailures: httpFailures.length,
					businessWrites: writes.length,
					outsideRequests: external.length,
					audioSockets: liveAudio.length,
					aborts: counts(requestFailures.map(([path]) => path)),
					reduced,
				},
				null,
				2,
			) + '\n',
		)
		await phase(`${width}-reduced-end`)
	} catch (error) {
		console.error(
			'Failed checkpoint',
			stage,
			error instanceof assert.AssertionError ? error.message : error.name,
		)
		await page.screenshot({ path: join(evidence, `${width}-failure.png`), timeout: 1500 }).catch(() => {})
		throw error
	} finally {
		await context.close()
	}
}

async function noScript(width) {
	const context = await browser.newContext({ ...contextOptions(width), javaScriptEnabled: false })
	const page = await context.newPage()
	const paths = ['/ai', '/notes', '/automations']
	let apiRequests = 0
	page.on('request', (req) => {
		if (new URL(req.url()).pathname.startsWith('/api/')) apiRequests++
	})
	try {
		for (const path of paths) {
			assert.equal((await page.goto(origin + path)).status(), 200)
			await expect(page.locator('#opening-guide [data-script]')).toBeVisible()
			await expect(
				page.getByText('请确认浏览器已启用 JavaScript，再刷新页面。', { exact: false }),
			).toBeVisible()
			assert.equal(await page.locator('#app > *').count(), 0)
		}
		assert.equal(apiRequests, 0)
		await page.screenshot({ path: join(evidence, `${width}-disabled-script.png`) })
		await writeFile(join(evidence, `${width}-no-script.json`), JSON.stringify({ paths, apiRequests }) + '\n')
	} finally {
		await context.close()
	}
}

try {
	for (const width of [390, 1366]) {
		await journey(width)
		await noScript(width)
	}
} catch (error) {
	console.error(
		error.stack
			?.split('\n')
			.filter((line) => /assistant-navigation-perf\.mjs/.test(line))
			.join('\n'),
	)
	process.exitCode = 1
} finally {
	await browser.close()
}
