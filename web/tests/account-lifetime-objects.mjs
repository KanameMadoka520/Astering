import assert from 'node:assert/strict'

// Exact Blink type names only. Keys are fixed labels for the emitted aggregates;
// renderer labels and edge names never leave the probe.
const networkFacilities = new Map([
	['NetworkResourcesData', 'inspector-store'],
	['NetworkResourcesData::ResourceData', 'inspector-record'],
	['InspectorResourceContentLoader', 'inspector-loader'],
	['PerformanceResourceTiming', 'resource-timing'],
	['ResourceTimingInfo', 'resource-timing'],
	['DocumentLoader', 'document-loader'],
	['Resource', 'resources'],
	['RawResource', 'resources'],
	['CSSStyleSheetResource', 'resources'],
	['ScriptResource', 'resources'],
	['ImageResource', 'resources'],
	['ResourceLoader', 'resource-loader'],
	['ResourceFetcher', 'resource-fetcher'],
	['FetchManager', 'fetch'],
	['FetchManager::Loader', 'fetch'],
	['FetchRequestData', 'fetch'],
	['FetchResponseData', 'fetch'],
	['Request', 'fetch'],
	['Response', 'fetch'],
	['Headers', 'fetch'],
	['ResourceRequest', 'fetch'],
	['ResourceResponse', 'fetch'],
	['ReadableStream', 'streams'],
	['ReadableStreamDefaultReader', 'streams'],
	['WebSocket', 'websocket'],
	['URL', 'url'],
	['URLSearchParams', 'url'],
])

// Field and prototype names survive minification. Only aggregate counts and
// whether an earlier object survived are returned. The raw heap stays in memory.
export function accountObjects(cdp, collectGroups = false) {
	const shapes = [
		['sessions', ['client', 'cache', 'transfers'], ['remember', 'matchesLegacy', 'close']],
		['queryClients', [], ['getQueryCache', 'getQueryData', 'invalidateQueries']],
	]
	let previous = Object.create(null)

	return async () => {
		const chunks = []
		const receive = ({ chunk }) => chunks.push(chunk)
		await cdp.send('HeapProfiler.collectGarbage')
		await cdp.send('HeapProfiler.collectGarbage')
		cdp.on('HeapProfiler.addHeapSnapshotChunk', receive)
		try {
			await cdp.send('HeapProfiler.takeHeapSnapshot', { exposeInternals: true })
		} finally {
			cdp.off('HeapProfiler.addHeapSnapshotChunk', receive)
		}
		let decoded
		try {
			decoded = JSON.parse(chunks.join(''))
		} catch {
			throw new Error('Heap snapshot could not be decoded')
		} finally {
			chunks.length = 0
		}
		const { snapshot, nodes, edges, strings } = decoded
		const { node_fields: nf, edge_fields: ef } = snapshot.meta
		const node = Object.fromEntries(nf.map((name, index) => [name, index]))
		const edge = Object.fromEntries(ef.map((name, index) => [name, index]))
		const object = snapshot.meta.node_types[node.type].indexOf('object')
		const property = snapshot.meta.edge_types[edge.type].indexOf('property')
		assert.ok(object >= 0 && property >= 0, 'V8 heap snapshot presents object and property edges')
		assert.equal(nodes.length, snapshot.node_count * nf.length)
		assert.equal(edges.length, snapshot.edge_count * ef.length)

		const first = new Uint32Array(snapshot.node_count + 1)
		for (let index = 0; index < snapshot.node_count; index++) {
			first[index + 1] = first[index] + nodes[index * nf.length + node.edge_count]
		}
		assert.equal(first[snapshot.node_count], snapshot.edge_count)

		function properties(index) {
			const result = new Map()
			if (index === undefined) return result
			for (let item = first[index]; item < first[index + 1]; item++) {
				const offset = item * ef.length
				if (edges[offset + edge.type] === property)
					result.set(strings[edges[offset + edge.name_or_index]], edges[offset + edge.to_node] / nf.length)
			}
			return result
		}

		const current = Object.fromEntries(shapes.map(([name]) => [name, new Set()]))
		const prototypeCache = new Map()
		for (let index = 0; index < snapshot.node_count; index++) {
			const offset = index * nf.length
			if (nodes[offset + node.type] !== object) continue
			const fields = properties(index)
			const proto = fields.get('__proto__')
			if (proto === undefined) continue
			let methods = prototypeCache.get(proto)
			if (!methods) {
				methods = properties(proto)
				prototypeCache.set(proto, methods)
			}
			for (const [name, requiredFields, requiredMethods] of shapes) {
				if (
					requiredFields.every((field) => fields.has(field)) &&
					requiredMethods.every((method) => methods.has(method))
				)
					current[name].add(nodes[offset + node.id])
			}
		}

		const result = Object.fromEntries(
			Object.entries(current).map(([name, ids]) => [
				name,
				{ total: ids.size, previousSurvivors: [...ids].filter((id) => previous[name]?.has(id)).length },
			]),
		)
		previous = current
		const groups = Object.create(null)
		if (collectGroups) {
			// Never export strings, source locations, account data or dynamic class names.
			const standard = new Set([
				'Object',
				'Array',
				'Set',
				'Map',
				'Date',
				'RegExp',
				'Promise',
				'DOMException',
				'WebSocket',
				'BroadcastChannel',
				'AbortController',
				'AbortSignal',
				'Error',
				'WeakRef',
				'WeakMap',
				'WeakSet',
				'ArrayBuffer',
				'Uint8Array',
				'Response',
				'URL',
				'URLSearchParams',
				'PerformanceResourceTiming',
				'Event',
				'Headers',
			])
			// Blink labels may include text from the page. Return only these
			// predefined families, including a fixed catch-all for unknowns.
			const families = [
				['css', /stylesheet|css|style|selector|rule/i],
				['layout', /layout|scroll|paint|quad|transform|fragment|render|bounds/i],
				['image', /image|bitmap|canvas|raster|graphic|video/i],
				['svg', /svg|pathsegment/i],
				['font', /font|glyph/i],
				['history', /history|navigation|location|samesite/i],
				['network', /resource|fetch|request|response|stream|load|websocket|url|header/i],
				['animation', /animation|transition|keyframe|timingfunction/i],
				['event', /listener|event|signal|callback|observer|timer/i],
				['dom', /document|html|element|node|window|attribute|dom|^<|text/i],
				['runtime', /script|world|engine|worker|promise|context|module|v8/i],
				['storage', /blob|buffer|storage|cache|array|map|vector|set/i],
			]
			const stores = []
			const records = new Set()
			for (let i = 0; i < nodes.length; i += nf.length) {
				const kind = snapshot.meta.node_types[node.type][nodes[i + node.type]]
				const name = kind === 'object' && strings[nodes[i + node.name]]
				let key = standard.has(name) ? kind + ':' + name : kind
				if (kind === 'native') {
					const label = strings[nodes[i + node.name]]
					key = 'native:' + (families.find(([, test]) => test.test(label))?.[0] ?? 'other')
				}
				const bucket = (groups[key] ??= { count: 0, bytes: 0 })
				bucket.count++
				bucket.bytes += nodes[i + node.self_size]
				if (key === 'native:network') {
					const label = strings[nodes[i + node.name]].replace(/^blink::/, '')
					const facility = networkFacilities.get(label) ?? 'other'
					const facilities = (bucket.facilities ??= Object.create(null))
					const detail = (facilities[facility] ??= { count: 0, bytes: 0 })
					detail.count++
					detail.bytes += nodes[i + node.self_size]
					if (facility === 'inspector-store') stores.push(i / nf.length)
					if (facility === 'inspector-record') records.add(i / nf.length)
				}
			}
			// NetworkResourcesData holds the records through its native map.
			// Check only one or two strong edges from the known store.
			if (groups['native:network']) {
				const owned = new Set()
				const weak = snapshot.meta.edge_types[edge.type].indexOf('weak')
				function strongChildren(index) {
					const children = []
					for (let item = first[index]; item < first[index + 1]; item++) {
						const offset = item * ef.length
						if (edges[offset + edge.type] !== weak) children.push(edges[offset + edge.to_node] / nf.length)
					}
					return children
				}
				for (const store of stores) {
					for (const child of strongChildren(store)) {
						if (records.has(child)) owned.add(child)
						else
							for (const candidate of strongChildren(child)) if (records.has(candidate)) owned.add(candidate)
					}
				}
				groups['native:network'].inspectorStoreRecords = {
					count: owned.size,
					bytes: [...owned].reduce((sum, index) => sum + nodes[index * nf.length + node.self_size], 0),
				}
			}
		}
		return { counts: result, groups }
	}
}
