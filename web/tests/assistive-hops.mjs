// Separate from the normal feedback/content timer. Do not query layout, animate
// the page, or change history behavior in the interval this probe attributes.
import assert from 'node:assert/strict'

function arm({ key, target }) {
	const main = document.querySelector('#main-content')
	const controller = new AbortController()
	const options = { signal: controller.signal, capture: true }
	const log = (name) => performance.mark('hop:' + key + ':' + name)
	const drawer = document.querySelector('#mobile-menu')
	const previous = main.firstElementChild
	window.hopFinished = new Promise((resolve, reject) => {
		let seen = false
		let didRemove = false
		let id
		let after = 0
		const stop = () => {
			controller.abort()
			clearTimeout(timeout)
			cancelAnimationFrame(id)
			observer.disconnect()
		}
		const observer = new MutationObserver(() => {
			if (!didRemove && previous && !previous.isConnected) {
				log('unmounted')
				didRemove = true
			}
			if (!seen && location.pathname === target.path) {
				const arrived = Array.from(main.querySelectorAll(target.content)).some((node) =>
					node.textContent.includes(target.text),
				)
				if (arrived) {
					seen = true
					log('content')
				}
			}
		})
		const timeout = setTimeout(() => {
			stop()
			reject(new Error('Missing target content in ' + key))
		}, 7500)
		const frame = () => {
			log('frame')
			if (seen && ++after >= 4) {
				log('end')
				stop()
				resolve()
			} else id = requestAnimationFrame(frame)
		}
		document.addEventListener(
			'click',
			(e) => {
				if (!e.isTrusted || !e.target.closest(target.click)) return
				log('click')
				navigation.addEventListener('navigate', () => log('navigate'), options)
				navigation.addEventListener('currententrychange', () => log('commit'), options)
				drawer?.addEventListener('close', () => log('closed'), options)
				document.addEventListener(
					'focusin',
					(ev) => {
						if (ev.target === main) log('main-focus')
						else if (ev.target.matches('[data-open-navigation]')) log('trigger-focus')
					},
					options,
				)
				observer.observe(main, { childList: true, subtree: true, characterData: true })
				id = requestAnimationFrame(frame)
			},
			options,
		)
	})
}

const round = (value) => Math.round(value / 100) / 10
const categories = [
	'RunTask',
	'UpdateLayoutTree',
	'Layout',
	'Paint',
	'RunMicrotasks',
	'EventDispatch',
	'FireAnimationFrame',
	'TimerFire',
	'FunctionCall',
	'MajorGC',
	'MinorGC',
	'PrePaint',
]
function groupEvents(all, states) {
	return states.map(({ key, from, to }) => {
		const marks = all.filter((event) => event.name.startsWith('hop:' + key + ':')).sort((a, b) => a.ts - b.ts)
		const start = marks[0]
		assert.equal(start?.name, 'hop:' + key + ':click')
		assert.equal(marks.at(-1)?.name, 'hop:' + key + ':end')
		const times = {},
			frames = []
		for (const event of marks) {
			const name = event.name.split(':')[2]
			const time = round(event.ts - start.ts)
			if (name === 'frame') frames.push(time)
			else times[name] ??= time
		}
		assert.ok(times.commit >= times.click && times.content >= times.commit && times.end >= times.content, key)
		const stop = marks.at(-1).ts
		const tasks = all.filter(
			(e) => e.pid === start.pid && e.tid === start.tid && e.dur && e.ts < stop && e.ts + e.dur > start.ts,
		)
		const slices = []
		const cut = (since, until, part) => {
			const work = tasks.filter((e) => e.ts < until && e.ts + e.dur > since)
			const result = { part, elapsed: round(until - since) }
			// Nested categories overlap. Only same-category intervals are merged.
			for (const name of categories) {
				let edge = since
				let busy = 0
				for (const e of work) {
					if (e.name !== name) continue
					const end = Math.min(until, e.ts + e.dur)
					if (end > edge) {
						busy += end - Math.max(edge, e.ts)
						edge = end
					}
				}
				if (busy) result[name] = round(busy)
			}
			slices.push(result)
		}
		const commit = marks.find((e) => e.name.endsWith(':commit')).ts
		const content = marks.find((e) => e.name.endsWith(':content')).ts
		cut(start.ts, commit, 'before-history')
		cut(commit, content, 'mount')
		cut(content, stop, 'after-content')
		const largest = tasks
			.filter((e) => e.name === 'RunTask')
			.map((t) => ({
				at: round(t.ts - start.ts),
				duration: round(t.dur),
				overlap: round(Math.min(stop, t.ts + t.dur) - Math.max(t.ts, start.ts)),
			}))
			.sort((a, b) => b.overlap - a.overlap)[0]
		return { key, from, to, times, frames, slices, largest }
	})
}

export async function orderedHops({ page, cdp, navLink, click, targets }) {
	const traces = []
	const events = ({ value }) => {
		for (const { name, cat, ph, ts, dur, pid, tid } of value) {
			if (
				(cat?.includes('blink.user_timing') && name.startsWith('hop:')) ||
				(ph === 'X' && categories.includes(name))
			) {
				traces.push({ name, ts, dur, pid, tid })
			}
		}
	}
	const states = []
	cdp.on('Tracing.dataCollected', events)
	await cdp.send('Tracing.start', {
		categories: 'blink.user_timing,devtools.timeline,disabled-by-default-devtools.timeline',
		transferMode: 'ReportEvents',
	})
	try {
		let from = 'automations'
		for (let n = 1; n <= 4; n++) {
			// Both possible predecessors of every page. Alternate order within the block.
			const route = ['automations', 'ai', 'notes', 'ai', 'automations', 'notes', 'automations']
			if (n % 2 === 0) route.reverse()
			for (const to of route.slice(1)) {
				const key = [n, from, to].join('-')
				assert.equal(new URL(page.url()).pathname, targets[from].path)
				const link = await navLink(to)
				await page.evaluate(arm, { key, target: targets[to] })
				await click(link)
				await page.evaluate(() => window.hopFinished)
				assert.equal(new URL(page.url()).pathname, targets[to].path)
				const el = page.locator(targets[to].content).filter({ hasText: targets[to].text }).first()
				await el.waitFor({ state: 'visible' })
				states.push({ key, from, to })
				from = to
			}
		}
	} finally {
		const end = new Promise((resolve) => cdp.once('Tracing.tracingComplete', resolve))
		await cdp.send('Tracing.end')
		await end
		cdp.off('Tracing.dataCollected', events)
	}
	assert.equal(states.length, 24)
	return groupEvents(
		traces.sort((a, b) => a.ts - b.ts),
		states,
	)
}
