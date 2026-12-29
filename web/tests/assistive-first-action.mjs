import assert from 'node:assert/strict'

const draft = 'orbit'

function arm(target, { action, eventType, expected, noteId, notePath, timeout }) {
	const round = (ms) => Math.round(ms * 10) / 10
	const controller = new AbortController()
	const eventTimings = []
	const observer = PerformanceObserver.supportedEntryTypes.includes('event')
		? new PerformanceObserver((list) => eventTimings.push(...list.getEntries()))
		: undefined
	observer?.observe({ type: 'event', durationThreshold: 16 })
	let frame, timer, start, dispatched, readyAt
	let resolve
	const result = new Promise((done) => {
		resolve = done
	})
	const stop = () => {
		controller.abort()
		observer?.disconnect()
		clearTimeout(timer)
		cancelAnimationFrame(frame)
	}
	const finish = (measurement) => {
		stop()
		resolve(measurement)
	}
	const ready = () => {
		if (action === 'open-note') {
			const article = document.querySelector(
				`main [data-note-panel="${noteId}"][data-active="article"] textarea[data-voice-scroll="article"]`,
			)
			return location.pathname === notePath && article?.value === expected
		}
		return document.activeElement === target && (action === 'focus' || target.value === expected)
	}
	const checkFrame = () => {
		const now = performance.now()
		if (!ready()) readyAt = undefined
		else if (readyAt === undefined) readyAt = now
		else {
			// Two frames bracket a render opportunity. Event Timing is available only for some events.
			if (observer) eventTimings.push(...observer.takeRecords())
			const entry = eventTimings.find((e) => e.name === eventType && Math.abs(e.startTime - start) < 1)
			finish({
				dispatchDelayMs: round(dispatched - start),
				stateReadyMs: round(readyAt - start),
				frameAfterReadyMs: round(now - start),
				eventTimingDurationMs: entry ? round(entry.duration) : null,
			})
			return
		}
		frame = requestAnimationFrame(checkFrame)
	}
	document.addEventListener(
		eventType,
		(event) => {
			if (start !== undefined || !event.isTrusted || !target.contains(event.target)) return
			start = event.timeStamp
			dispatched = performance.now()
			frame = requestAnimationFrame(checkFrame)
		},
		{ capture: true, signal: controller.signal },
	)
	timer = setTimeout(() => finish(null), timeout)
	return { result, stop }
}

async function measure(target, action, eventType, perform, timeout, state = {}) {
	const handle = await target.evaluateHandle(arm, { action, eventType, timeout, ...state }, { timeout })
	try {
		await perform()
		const sample = await handle.evaluate((probe) => probe.result)
		assert.ok(sample, `No trusted ${eventType} and matching screen state for ${action}`)
		return sample
	} finally {
		await handle.evaluate((probe) => probe.stop()).catch(() => {})
		await handle.dispose()
	}
}

/** Use immediately after a warm route entry in the isolated, logged-in performance fixture. */
export async function probeFirstAction({ page, label, click, noteTitle, noteContent, timeout = 7500 }) {
	assert.ok(label === 'ai' || label === 'notes', 'Expected the AI or notes entry')
	const { origin, pathname } = new URL(page.url())
	assert.match(origin, /^http:\/\/127\.0\.0\.1:\d+$/)
	assert.equal(pathname, `/${label}`)
	const activate = click ?? ((node) => node.click({ timeout }))
	let apiWrites = 0
	let outsideRequests = 0
	const observe = (request) => {
		const url = new URL(request.url())
		if (!['http:', 'https:'].includes(url.protocol)) return
		if (url.origin !== origin) outsideRequests++
		else if (url.pathname.startsWith('/api/') && !['GET', 'HEAD', 'OPTIONS'].includes(request.method()))
			apiWrites++
	}
	page.on('request', observe)
	try {
		if (label === 'ai') {
			const composer = page.getByRole('main').getByRole('textbox', { name: /^(发送消息|Message Arona)$/ })
			await composer.waitFor({ state: 'visible', timeout })
			await composer.evaluate((area) => {
				if (area.value || area.readOnly || area.disabled || document.activeElement === area)
					throw new Error('Expected an empty, editable and unfocused synthetic draft')
			})
			const focus = await measure(composer, 'focus', 'pointerdown', () => activate(composer), timeout)
			try {
				await composer.evaluate((area) => {
					if (document.activeElement !== area || area.value || area.readOnly || area.disabled)
						throw new Error('The empty draft lost focus or changed before insertion')
				})
				const input = await measure(
					composer,
					'input',
					'input',
					() => page.keyboard.insertText(draft),
					timeout,
					{
						expected: draft,
					},
				)
				const undo = await measure(
					composer,
					'undo',
					'input',
					() => page.keyboard.press('ControlOrMeta+z'),
					timeout,
					{
						expected: '',
					},
				)
				return { label, focus, input, undo }
			} finally {
				// If native undo fails, clear only the exact synthetic text, and keep the failed sample failed.
				if ((await composer.inputValue({ timeout }).catch(() => undefined)) === draft)
					await composer.fill('', { timeout })
			}
		}
		assert.ok(typeof noteTitle === 'string' && noteTitle, 'Expected a synthetic note title')
		assert.ok(typeof noteContent === 'string' && noteContent, 'Expected synthetic note content')
		const link = page.locator('main a[data-note]').filter({ has: page.getByText(noteTitle, { exact: true }) })
		await link.waitFor({ state: 'visible', timeout })
		const noteId = await link.getAttribute('data-note', { timeout })
		assert.match(noteId ?? '', /^[1-9]\d*$/)
		const notePath = `/notes/${noteId}`
		const open = await measure(link, 'open-note', 'click', () => activate(link), timeout, {
			noteId,
			notePath,
			expected: noteContent,
		})
		await page.locator(`main [data-note-panel="${noteId}"] textarea[data-voice-scroll="article"]`).waitFor({
			state: 'visible',
			timeout,
		})
		assert.equal(new URL(page.url()).pathname, notePath)
		return { label, open }
	} finally {
		page.off('request', observe)
		assert.equal(apiWrites, 0, 'First action attempted an API write')
		assert.equal(outsideRequests, 0, 'First action attempted a request outside the fixture')
	}
}
