import assert from 'node:assert/strict'
import { appendFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const profiles = [
	{ name: 'mobile-network', width: 390, latency: 180, bytesPerSecond: 96_000, cpu: 1 },
	{ name: 'mobile-cpu', width: 390, latency: 0, bytesPerSecond: -1, cpu: 4 },
	{ name: 'desktop', width: 1366, latency: 0, bytesPerSecond: -1, cpu: 1 },
]
const methods = new Set(['GET', 'HEAD', 'OPTIONS'])

function install({ id, expected, route }) {
	window.firstRead = new Promise((resolve) => {
		function click(event) {
			const target = event.target.closest('a')
			if (!event.isTrusted || !target || new URL(target.href).searchParams.get('chat') !== id) return
			document.removeEventListener('click', click, true)
			const start = performance.now()
			let frame
			let feedback
			let previous
			let maxFrameGap = 0
			let matched = false
			const timeout = setTimeout(() => {
				cancelAnimationFrame(frame)
				resolve({ error: 'Last rendered reply never entered the reader', feedback })
			}, 12_000)
			function step(at) {
				const ms = performance.now() - start
				if (previous !== undefined) maxFrameGap = Math.max(maxFrameGap, at - previous)
				previous = at
				const desk = document.querySelector('.ar-desk')
				const reader = desk?.querySelector('.ar-viewport')
				const result = reader?.querySelector('article[data-index="999"] > .ar-content')
				const textMatches = result?.textContent.includes(expected)
				if (feedback === undefined && (desk?.querySelector('[role=status].stage') || textMatches)) feedback = ms
				if (textMatches && result.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) {
					const reply = result.getBoundingClientRect()
					const area = reader.getBoundingClientRect()
					if (Math.min(area.bottom, reply.bottom, innerHeight) > Math.max(area.top, reply.top, 0) + 16) {
						if (matched) {
							clearTimeout(timeout)
							const requests = performance.getEntriesByType('resource').filter((entry) => {
								const path = new URL(entry.name).pathname
								return entry.startTime >= start && (path === route || path.startsWith(route + '/'))
							})
							resolve({
								ready: ms,
								feedback,
								maxFrameGap,
								requests: requests.map((r) => ({
									clickToRequest: r.startTime - start,
									toFirstByte: r.responseStart - r.startTime,
									download: r.responseEnd - r.responseStart,
									receivedToReadable: start + ms - r.responseEnd,
									wireBytes: r.encodedBodySize,
									decodedBytes: r.decodedBodySize,
									transferBytes: r.transferSize,
								})),
							})
							return
						}
						matched = true
					} else matched = false
				} else matched = false
				frame = requestAnimationFrame(step)
			}
			frame = requestAnimationFrame(step)
		}
		document.addEventListener('click', click, true)
	})
}

export async function firstRead({ browser, expect, open, link, btn, chat, title, code, dims, stats, round, out, base, log }) {
	const pairs = Number(process.env.CHAT_PAIRS)
	assert.ok(Number.isInteger(pairs) && pairs >= 10 && pairs <= 24)
	const selected = process.env.CHAT_DEVICE_PROFILE
	const chosen = selected === 'all' ? profiles : profiles.filter((profile) => profile.name === selected)
	assert.ok(chosen.length)
	const report = { engine: browser.version(), profiles: {} }
	for (const profile of chosen) {
		const { p: login } = await open(1366)
		let state = await login.context().storageState()
		await login.close()
		const observed = []
		let excluded = 0
		for (let pair = 1; pair <= pairs;) {
			log('opening pair', { profile: profile.name, pair })
			const target = (pair - 1) % 4 + 1
			const id = chat(target)
			const route = '/api/v2/ai/conversations/' + id
			const mobile = profile.width < 500
			const rows = []
			let p
			let counts
			let networkChanged = false
			const select = async (target) => {
				const item = link(p, target)
				return mobile ? item.tap() : item.click()
			}
			const writes = []
			const pending = new Set()
			const replies = new Map()
			try {
				const opened = await open(profile.width, false, state, (page) => {
					p = page
					p.on('requestfailed', (r) => {
						if (r.url().startsWith(base + '/') && r.failure()?.errorText === 'net::ERR_NETWORK_CHANGED')
							networkChanged = true
					})
				})
				counts = opened.counts
				p.on('request', (r) => {
					const path = new URL(r.url()).pathname
					if (path.startsWith('/api/') && !methods.has(r.method())) writes.push(r.method())
					if (path === route || path.startsWith(route + '/')) pending.add(r)
				})
				p.on('response', (r) => {
					if (pending.has(r.request())) replies.set(r.request(), r)
				})
				const cdp = await p.context().newCDPSession(p)
				await cdp.send('Network.enable')
				await cdp.send('Network.emulateNetworkConditions', {
					offline: false,
					latency: profile.latency,
					downloadThroughput: profile.bytesPerSecond,
					uploadThroughput: profile.bytesPerSecond,
				})
				await cdp.send('Emulation.setCPUThrottlingRate', { rate: profile.cpu })
				assert.equal(counts.detail, 0, 'body must not be fetched during setup')
				for (const kind of ['cold', 'revisit']) {
					assert.equal(pending.size, 0, 'target body must not be prefetched')
					await p.evaluate(install, { id, expected: '高程复核 ' + code(target) + ' · 1000', route })
					await select(target)
					const measure = await p.evaluate(() => window.firstRead)
					assert.ok(!measure.error, measure.error)
					assert.equal(measure.requests.length, 1, 'one completed body transfer before readable')
					const resources = [...pending]
					assert.equal(resources.length, 1, 'one body request issued')
					const response = replies.get(resources[0])
					assert.equal(response?.status(), 200)
					const encoding = (await response.headerValue('content-encoding')) ?? 'identity'
					const rendered = await dims(p)
					assert.ok(
						rendered.items > 0 && rendered.items < 18 && rendered.overflow <= 1 && rendered.last === '999',
						JSON.stringify(rendered),
					)
					// Arrival measures the first readable part of the last reply.
					// Frame and scroll diagnostics reveal later height corrections.
					const bottomRemaining = await p.locator('.ar-viewport').evaluate((node) =>
						Math.abs(Math.round(node.scrollHeight - node.clientHeight - node.scrollTop)),
					)
					await expect(p).toHaveURL(base + '/ai?chat=' + id)
					await expect(p.locator('.ar-title')).toContainText(title(target))
					const row = {
						profile: profile.name, pair, kind, target, encoding,
						items: rendered.items, gap: rendered.gap, bottomRemaining,
						ready: round(measure.ready), feedback: round(measure.feedback),
						maxFrameGap: round(measure.maxFrameGap),
						...Object.fromEntries(Object.entries(measure.requests[0]).map(([key, n]) => [key, round(n)])),
					}
					assert.ok(row.wireBytes > 0 && row.decodedBytes > 0 && row.transferBytes >= row.wireBytes)
					assert.ok(row.toFirstByte > 0 && row.download >= 0 && row.receivedToReadable >= 0)
					rows.push(row)
					if (kind === 'cold') {
						if (mobile) await btn(p, '对话历史').tap()
						await select(5)
						await expect(p.locator('.ar-title')).toContainText(title(5))
						await expect(p.locator('.ar-viewport article[data-index="0"] .ar-content')).toContainText(
							'高程复核 00005 · 1',
						)
						if (mobile) await btn(p, '对话历史').tap()
						assert.equal(pending.size, 1, 'leaving the target must not read its full body again')
						pending.clear()
						replies.clear()
					}
				}
				assert.deepEqual(writes, [], 'fixture reads must not write or start a run')
				// Loading a new document can rotate the login cookie. Carry
				// forward current credentials without carrying a page or cache.
				state = await p.context().storageState()
				assert.ok(!networkChanged, 'host network changed during the pair')
				observed.push(...rows)
				appendFileSync(join(out, 'first-read-samples.jsonl'), rows.map((row) => JSON.stringify(row)).join('\n') + '\n')
				pair++
			} catch (error) {
				if (networkChanged && excluded < 3 && !writes.length) {
					excluded++
					const lost = { profile: profile.name, pair, target, reason: 'net::ERR_NETWORK_CHANGED', rows }
					appendFileSync(join(out, 'first-read-excluded.jsonl'), JSON.stringify(lost) + '\n')
					log('excluded network interruption', { profile: profile.name, pair, completedRows: rows.length })
					state = await p.context().storageState()
					continue
				}
				log('failed sample', { profile: profile.name, pair, target, counts })
				throw error
			} finally {
				await p?.close()
			}
		}
		const fields = ['ready', 'feedback', 'clickToRequest', 'toFirstByte', 'download',
			'receivedToReadable', 'wireBytes', 'decodedBytes', 'transferBytes', 'maxFrameGap', 'items']
		const summary = Object.fromEntries(['cold', 'revisit'].map((kind) => {
			const rows = observed.filter((row) => row.kind === kind)
			assert.equal(rows.length, pairs)
			return [kind, Object.fromEntries(fields.map((key) => [key, stats(rows.map((row) => row[key]))]))]
		}))
		log('first-read', { ...profile, cold: summary.cold.ready, revisit: summary.revisit.ready })
		report.profiles[profile.name] = { settings: profile, excluded, summary }
		writeFileSync(join(out, 'first-read.json'), JSON.stringify(report, null, 2) + '\n')
	}
}
