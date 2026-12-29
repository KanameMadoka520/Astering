import assert from 'node:assert/strict'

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
		const { snapshot, nodes, edges, strings } = JSON.parse(chunks.join(''))
		chunks.length = 0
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
			for (let i = 0; i < nodes.length; i += nf.length) {
				const kind = snapshot.meta.node_types[node.type][nodes[i + node.type]]
				const name = kind === 'object' && strings[nodes[i + node.name]]
				const key = standard.has(name) ? kind + ':' + name : kind
				const bucket = (groups[key] ??= { count: 0, bytes: 0 })
				bucket.count++
				bucket.bytes += nodes[i + node.self_size]
			}
		}
		return { counts: result, groups }
	}
}
