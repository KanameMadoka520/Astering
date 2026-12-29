import assert from 'node:assert/strict'
import { closeSync, openSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { installCounters as lifecycleCounters } from './arona-lifecycle-metrics.mjs'

const output = process.env.ARONA_HEAP_PRIVATE_DIR
assert.match(output, /^\/tmp\/a3-arona-capture-[\w-]+$/)
const quick = process.env.ARONA_LIFECYCLE_CYCLES === '2'
const boundedNetwork = process.env.ARONA_HEAP_BOUNDED_NETWORK === '1'

function limitNetworkPayloads(context) {
	const limits = { maxTotalBufferSize: 64 * 1024, maxResourceBufferSize: 8 * 1024 }
	return {
		pages: () => context.pages(),
		async newCDPSession(page) {
			const session = await context.newCDPSession(page)
			return {
				on: session.on.bind(session),
				async send(method, parameters) {
					if (method !== 'Network.enable') return session.send(method, parameters)
					const enabled = await session.send(method, { ...parameters, ...limits })
					console.log('retention CDP response buffer', JSON.stringify(limits))
					return enabled
				},
			}
		},
	}
}

export async function installCounters(page, browser, context, ...options) {
	const observer = boundedNetwork ? limitNetworkPayloads(context) : context
	const metrics = await lifecycleCounters(page, browser, observer, ...options)
	let cdp
	return {
		...metrics,
		async snapshot(cycle, stage) {
			const record = await metrics.snapshot(cycle, stage)
			if (stage === 'settled' || stage === 'pressure' || (quick && stage === 'checkpoint')) {
				cdp ??= await context.newCDPSession(page)
				const key = String(cycle).padStart(3, '0') + '-' + stage
				const file = openSync(join(output, key + '.heapsnapshot'), 'wx', 0o600)
				const write = ({ chunk }) => writeFileSync(file, chunk)
				try {
					cdp.on('HeapProfiler.addHeapSnapshotChunk', write)
					await cdp.send('HeapProfiler.takeHeapSnapshot', { exposeInternals: true })
				} finally {
					cdp.off('HeapProfiler.addHeapSnapshotChunk', write)
					closeSync(file)
				}
				console.log('captured synthetic heap', key)
			}
			return record
		},
	}
}
