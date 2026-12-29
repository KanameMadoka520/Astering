import { readFile, readdir } from 'node:fs/promises'

function allocationTotals(root, origin) {
	const totals = new Map()
	const pending = [root]
	while (pending.length) {
		const node = pending.pop()
		pending.push(...node.children)
		if (node.selfSize === 0) continue
		const { url } = node.callFrame
		// An absent same-origin URL does not identify which layer retains the allocation.
		let source = 'V8 or browser tooling'
		if (url.startsWith(origin + '/')) {
			const path = new URL(url).pathname
			const asset = /^\/assets\/([\w.-]+\.js)$/.exec(path)
			source = asset?.[1] ?? 'same-origin document'
		}
		totals.set(source, (totals.get(source) ?? 0) + node.selfSize)
	}
	return Object.fromEntries([...totals].sort((a, b) => b[1] - a[1]))
}

export async function installCounters(page, browser, context, base, chats, sampleAllocations) {
	await page.addInitScript(() => {
		const timeouts = new Set()
		const intervals = new Set()
		const frames = new Set()
		const start = window.setTimeout
		const repeat = window.setInterval
		const clear = window.clearTimeout
		const cancelInterval = window.clearInterval
		const next = window.requestAnimationFrame
		const cancelFrame = window.cancelAnimationFrame
		window.setTimeout = function (callback, delay, ...args) {
			if (typeof callback !== 'function') return start.call(this, callback, delay, ...args)
			const id = start.call(
				this,
				function (...values) {
					timeouts.delete(id)
					callback.apply(this, values)
				},
				delay,
				...args,
			)
			timeouts.add(id)
			return id
		}
		window.setInterval = function (callback, delay, ...args) {
			const id = repeat.call(this, callback, delay, ...args)
			if (typeof callback === 'function') intervals.add(id)
			return id
		}
		window.clearTimeout = function (id) {
			timeouts.delete(id)
			intervals.delete(id)
			clear.call(this, id)
		}
		window.clearInterval = function (id) {
			timeouts.delete(id)
			intervals.delete(id)
			cancelInterval.call(this, id)
		}
		window.requestAnimationFrame = function (callback) {
			const id = next.call(this, (time) => {
				frames.delete(id)
				callback(time)
			})
			frames.add(id)
			return id
		}
		window.cancelAnimationFrame = function (id) {
			frames.delete(id)
			cancelFrame.call(this, id)
		}
		window.lifecycleCounts = () => ({
			timeouts: timeouts.size,
			intervals: intervals.size,
			frames: frames.size,
			panels: document.querySelectorAll('.ar-dock').length,
			openPanels: document.querySelectorAll('.ar-dock:not([hidden])').length,
			fullPages: document.querySelectorAll('.ar-app.ar-page').length,
			settingEditors: document.querySelectorAll('dialog[open].ar-ui-dialog').length,
		})
	})
	const cdp = await context.newCDPSession(page)
	const browserCDP = await browser.newBrowserCDPSession()
	await cdp.send('Network.enable')
	if (sampleAllocations) await cdp.send('HeapProfiler.startSampling', { samplingInterval: 8192 })
	const pendingStreams = new Set()
	const establishedStreams = new Set()
	const pendingSockets = new Set()
	const sockets = new Set()
	const totals = {
		streams: 0,
		streamResponses: 0,
		streamChunks: 0,
		streamBytes: 0,
		streamAborts: 0,
		streamEnds: 0,
		peakStreams: 0,
		sockets: 0,
		socketFrames: 0,
		peakSockets: 0,
		sends: 0,
		settingsWrites: 0,
		shareWrites: 0,
		documents: 0,
	}
	cdp.on('Network.requestWillBeSent', ({ requestId, request, type }) => {
		const path = new URL(request.url).pathname
		if (type === 'Document') totals.documents++
		if (path === '/api/v2/ai/settings' && request.method === 'POST') totals.settingsWrites++
		if (path === '/api/v2/ai/connection-shares' && request.method === 'POST') totals.shareWrites++
		if (path.startsWith('/api/v2/ai/connection-shares/') && request.method === 'DELETE') totals.shareWrites++
		if (!path.startsWith(chats + '/')) return
		if (path.endsWith('/messages') && request.method === 'POST') totals.sends++
		if (!path.endsWith('/events')) return
		totals.streams++
		pendingStreams.add(requestId)
	})
	cdp.on('Network.responseReceived', ({ requestId, response }) => {
		if (
			!pendingStreams.has(requestId) ||
			response.status !== 200 ||
			response.mimeType !== 'text/event-stream'
		)
			return
		establishedStreams.add(requestId)
		totals.streamResponses++
		totals.peakStreams = Math.max(totals.peakStreams, establishedStreams.size)
	})
	cdp.on('Network.dataReceived', ({ requestId, dataLength }) => {
		if (!establishedStreams.has(requestId)) return
		totals.streamChunks++
		totals.streamBytes += dataLength
	})
	function ended(id, aborted) {
		pendingStreams.delete(id)
		if (!establishedStreams.delete(id)) return
		if (aborted) totals.streamAborts++
		else totals.streamEnds++
	}
	cdp.on('Network.loadingFinished', ({ requestId }) => ended(requestId, false))
	cdp.on('Network.loadingFailed', ({ requestId }) => ended(requestId, true))
	cdp.on('Network.webSocketCreated', ({ requestId }) => pendingSockets.add(requestId))
	cdp.on('Network.webSocketHandshakeResponseReceived', ({ requestId, response }) => {
		if (!pendingSockets.has(requestId) || response.status !== 101) return
		sockets.add(requestId)
		totals.sockets++
		totals.peakSockets = Math.max(totals.peakSockets, sockets.size)
	})
	cdp.on('Network.webSocketFrameReceived', ({ requestId }) => {
		if (sockets.has(requestId)) totals.socketFrames++
	})
	cdp.on('Network.webSocketClosed', ({ requestId }) => {
		pendingSockets.delete(requestId)
		sockets.delete(requestId)
	})
	const active = () => ({
		streams: establishedStreams.size,
		opening: pendingStreams.size,
		sockets: sockets.size,
	})
	async function snapshot(cycle, stage) {
		await cdp.send('HeapProfiler.collectGarbage')
		await cdp.send('HeapProfiler.collectGarbage')
		const [heap, dom, app, targets, processes] = await Promise.all([
			cdp.send('Runtime.getHeapUsage'),
			cdp.send('Memory.getDOMCounters'),
			page.evaluate(() => window.lifecycleCounts()),
			browserCDP.send('Target.getTargets'),
			browserCDP.send('SystemInfo.getProcessInfo'),
		])
		const allocationBytes = sampleAllocations
			? allocationTotals((await cdp.send('HeapProfiler.getSamplingProfile')).profile.head, base)
			: undefined
		const usage = await Promise.all(
			processes.processInfo.map(async ({ id }) => {
				try {
					const status = await readFile('/proc/' + id + '/status', 'utf8')
					const kb = Number(/^VmRSS:\s+(\d+)/m.exec(status)?.[1] ?? 0)
					const fds = (await readdir('/proc/' + id + '/fd')).length
					return { kb, fds }
				} catch (error) {
					if (error.code === 'ENOENT') return null
					throw error
				}
			}),
		)
		return {
			cycle,
			stage,
			heapBytes: heap.usedSize,
			allocationBytes,
			cdp: dom,
			app,
			network: { active: active(), total: { ...totals } },
			pages: context.pages().length,
			workers: targets.targetInfos.filter(({ type }) => type.endsWith('worker')).length,
			processes: usage.filter(Boolean).length,
			rssKiB: usage.reduce((sum, item) => sum + (item?.kb ?? 0), 0),
			handles: usage.reduce((sum, item) => sum + (item?.fds ?? 0), 0),
		}
	}
	return { active, totals, snapshot }
}
