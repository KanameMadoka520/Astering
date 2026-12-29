import { readFile, readdir, readlink } from 'node:fs/promises'
import { countObjects } from './arona-lifecycle-probes.mjs'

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
			source = /^\/assets\/([\w.-]+\.js)$/.exec(path)?.[1] ?? 'same-origin document'
		}
		totals.set(source, (totals.get(source) ?? 0) + node.selfSize)
	}
	return Object.fromEntries([...totals].sort((a, b) => b[1] - a[1]))
}

const processTypes = new Set(['browser', 'renderer', 'GPU', 'utility', 'network.mojom.NetworkService'])

const descriptorTypes = [
	['socket:[', 'sockets'],
	['pipe:[', 'pipes'],
	['anon_inode:', 'anonymous'],
	['/memfd:', 'memory'],
	['/dev/shm/', 'sharedMemory'],
	['/tmp/', 'temp'],
]

async function processUsage({ id, type }, detail) {
	const process = `/proc/${id}`
	try {
		const status = await readFile(`${process}/status`, 'utf8')
		const rssKiB = Number(/^VmRSS:\s+(\d+)/m.exec(status)?.[1] ?? 0)
		const entries = await readdir(`${process}/fd`)
		const usage = {
			type: processTypes.has(type) ? type : 'other',
			rssKiB,
			handles: entries.length,
		}
		if (detail) {
			const mappings = await readFile(`${process}/smaps_rollup`, 'utf8')
			usage.pssKiB = Number(/^Pss:\s+(\d+)/m.exec(mappings)?.[1] ?? 0)
			usage.fdTypes = { ...Object.fromEntries(descriptorTypes.map(([, kind]) => [kind, 0])), other: 0 }
			usage.deletedTempMappings = 0
			for (const fd of entries) {
				try {
					const target = await readlink(`${process}/fd/${fd}`)
					const category = descriptorTypes.find(([prefix]) => target.startsWith(prefix))
					usage.fdTypes[category?.[1] ?? 'other']++
					if (category?.[1] === 'temp' && target.endsWith(' (deleted)')) usage.deletedTempMappings++
				} catch (error) {
					if (error.code !== 'ENOENT') throw error
				}
			}
		}
		return usage
	} catch (error) {
		if (error.code === 'ENOENT' || error.code === 'ESRCH') return null
		throw error
	}
}

function byProcessType(usage) {
	const groups = Object.create(null)
	for (const { type, rssKiB, pssKiB, handles, fdTypes, deletedTempMappings } of usage) {
		const row = (groups[type] ??= {
			processes: 0,
			rssKiB: 0,
			pssKiB: 0,
			handles: 0,
			fdTypes: {},
			deletedTempMappings: 0,
		})
		row.processes++
		row.rssKiB += rssKiB
		row.pssKiB += pssKiB
		row.handles += handles
		row.deletedTempMappings += deletedTempMappings
		for (const [kind, count] of Object.entries(fdTypes)) row.fdTypes[kind] = (row.fdTypes[kind] ?? 0) + count
	}
	return groups
}

export async function installCounters(
	page,
	browser,
	context,
	base,
	chats,
	sampleAllocations,
	inspectObjects,
	inspectProcesses,
) {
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
			history: history.length,
			resourceTimings: performance.getEntriesByType('resource').length,
			performanceMeasures: performance.getEntriesByType('measure').length,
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
		const app = await page.evaluate(() => window.lifecycleCounts())
		await cdp.send('HeapProfiler.collectGarbage')
		await cdp.send('HeapProfiler.collectGarbage')
		const [heap, dom, targets, processes] = await Promise.all([
			cdp.send('Runtime.getHeapUsage'),
			cdp.send('Memory.getDOMCounters'),
			browserCDP.send('Target.getTargets'),
			browserCDP.send('SystemInfo.getProcessInfo'),
		])
		const allocationBytes = sampleAllocations
			? allocationTotals((await cdp.send('HeapProfiler.getSamplingProfile')).profile.head, base)
			: undefined
		const memoryBoundary = stage === 'settled' || stage === 'pressure'
		const objects = inspectObjects && memoryBoundary ? await countObjects(cdp) : undefined
		const processDetail = inspectProcesses && memoryBoundary
		const usage = (
			await Promise.all(processes.processInfo.map((item) => processUsage(item, processDetail)))
		).filter(Boolean)
		return {
			cycle,
			stage,
			heapBytes: heap.usedSize,
			heapCapacityBytes: heap.totalSize,
			embedderHeapBytes: heap.embedderHeapUsedSize,
			backingStorageBytes: heap.backingStorageSize,
			allocationBytes,
			objects,
			cdp: dom,
			app,
			network: { active: active(), total: { ...totals } },
			pages: context.pages().length,
			workers: targets.targetInfos.filter(({ type }) => type.endsWith('worker')).length,
			processes: usage.length,
			rssKiB: usage.reduce((sum, item) => sum + item.rssKiB, 0),
			handles: usage.reduce((sum, item) => sum + item.handles, 0),
			processGroups: processDetail ? byProcessType(usage) : undefined,
		}
	}
	return {
		active,
		totals,
		snapshot,
		pressure: () => cdp.send('Memory.simulatePressureNotification', { level: 'critical' }),
	}
}
