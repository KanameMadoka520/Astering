import assert from 'node:assert/strict'
import { readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const [, , input, output] = process.argv
assert.match(input, /^\/tmp\/a3-arona-capture-[\w-]+$/)
assert.ok(output.endsWith('/retention-summary.json'))

// Only engine categories and this closed set of constructor/property names can
// enter the summary. Heap strings, DOM labels, and application fields are omitted.
const names = new Set([
	'(GC roots)',
	'(Internalized strings)',
	'(External strings)',
	'(Compilation cache)',
	'(Global handles)',
	'(Eternal handles)',
	'(Stack roots)',
	'(Handle scope)',
	'(Strong roots)',
	'(Read-only roots)',
	'(Startup object cache)',
	'(Weak roots)',
	'(Weak collections)',
	'(Extensions)',
	'(Retained maps)',
	'(Script list)',
	'(Strong roots list)',
	'(Builtins)',
	'(Relocatable)',
	'(Thread manager)',
	'(Smi roots)',
	'Array',
	'Object',
	'Map',
	'Set',
	'WeakMap',
	'WeakSet',
	'Promise',
	'RegExp',
	'ArrayBuffer',
	'Uint8Array',
	'AbortSignal',
	'AbortController',
	'BroadcastChannel',
	'WebSocket',
	'EventSource',
	'Request',
	'Response',
	'ReadableStream',
	'ReadableStreamDefaultReader',
	'MessagePort',
	'ResizeObserver',
	'IntersectionObserver',
	'MutationObserver',
	'HTMLDivElement',
	'HTMLButtonElement',
	'HTMLDialogElement',
	'HTMLTextAreaElement',
	'Document',
	'Window',
	'WindowProxy',
	'NativeContext',
	'InjectedScript',
	'Formatter',
	'JSArrayBufferData',
	'(concatenated string)',
	'(sliced string)',
	'(object elements)',
	'(object properties)',
	'(compiled code)',
	'BytecodeArray',
	'Code',
	'InstructionStream',
	'RegExpData',
	'IrRegExpData',
	'Script',
	'SharedFunctionInfo',
	'ScopeInfo',
	'Context',
	'DescriptorArray',
	'FeedbackVector',
	'FeedbackCell',
	'PropertyArray',
	'InternalNode',
])

// Binding names were read from the frozen build's class declarations. Only
// matching object shapes (or an immediate prototype with the SDK fields) count.
const frozenClasses = new Map([
	['hC', { name: 'Session', fields: ['client', 'cache', 'transfers'] }],
	['__', { name: 'QueryClient', methods: ['getQueryCache', 'getQueryData'] }],
	['D', { name: 'Composition', fields: ['queue'], methods: ['voiceRevision', 'text'] }],
	['d', { name: 'Steering', fields: ['scope', 'pending', 'transmit'] }],
])
function aggregate(rows, key, bytes, nodes = 1) {
	const stat = (rows[key] ??= { nodes: 0, bytes: 0 })
	stat.nodes += nodes
	stat.bytes += bytes
}

function top(rows, limit = 30) {
	return Object.fromEntries(
		Object.entries(rows)
			.sort((a, b) => b[1].bytes - a[1].bytes)
			.slice(0, limit),
	)
}

function fieldNames(fields, keys) {
	return Object.fromEntries(
		keys.map((key) => {
			const offset = fields.indexOf(key)
			assert.ok(offset >= 0, `missing heap metadata field ${key}`)
			return [key, offset]
		}),
	)
}

function graph(snapshot) {
	const { nodes, edges, strings } = snapshot
	const meta = snapshot.snapshot.meta
	const attrs = fieldNames(meta.node_fields, ['type', 'name', 'id', 'self_size', 'edge_count'])
	const link = fieldNames(meta.edge_fields, ['type', 'name_or_index', 'to_node'])
	const nodeWidth = meta.node_fields.length
	const edgeWidth = meta.edge_fields.length
	const nodeTypes = meta.node_types[attrs.type]
	const edgeTypes = meta.edge_types[link.type]
	const size = nodes.length / nodeWidth
	const detachedness = meta.node_fields.indexOf('detachedness')
	assert.equal(size, snapshot.snapshot.node_count)
	const type = (id) => nodeTypes[nodes[id * nodeWidth + attrs.type]]
	const rawName = (id) => strings[nodes[id * nodeWidth + attrs.name]]
	const bytes = (id) => nodes[id * nodeWidth + attrs.self_size]
	const objectID = (id) => nodes[id * nodeWidth + attrs.id]
	const detached = (id) => detachedness >= 0 && nodes[id * nodeWidth + detachedness] === 2
	const starts = new Uint32Array(size + 1)
	const incoming = new Uint32Array(size + 1)
	let slots = 0
	const target = (edge) => edges[edge * edgeWidth + link.to_node] / nodeWidth
	const kind = (edge) => edgeTypes[edges[edge * edgeWidth + link.type]]
	const edgeName = (edge) => strings[edges[edge * edgeWidth + link.name_or_index]]
	const strong = (edge) => !['weak', 'shortcut'].includes(kind(edge))
	for (let id = 0; id < size; id++) {
		starts[id] = slots
		slots += nodes[id * nodeWidth + attrs.edge_count]
		for (let edge = starts[id]; edge < slots; edge++) if (strong(edge)) incoming[target(edge) + 1]++
	}
	starts[size] = slots
	assert.equal(slots, snapshot.snapshot.edge_count)
	for (let id = 1; id <= size; id++) incoming[id] += incoming[id - 1]
	const cursor = incoming.slice()
	const sources = new Uint32Array(incoming[size])
	for (let id = 0; id < size; id++) {
		for (let edge = starts[id]; edge < starts[id + 1]; edge++) {
			if (strong(edge)) sources[cursor[target(edge)]++] = id
		}
	}
	function internal(id, label) {
		for (let edge = starts[id]; edge < starts[id + 1]; edge++) {
			if (kind(edge) === 'internal' && edgeName(edge) === label) return target(edge)
		}
		return undefined
	}
	function tag(id) {
		const known = rawName(id).replace(/^system \/ /, '')
		if (type(id) === 'object' && frozenClasses.has(known)) {
			const match = frozenClasses.get(known)
			const keys = new Map()
			for (let edge = starts[id]; edge < starts[id + 1]; edge++) {
				if (kind(edge) === 'property') keys.set(edgeName(edge), target(edge))
			}
			const proto = keys.get('__proto__')
			const prototypeKeys = new Set()
			if (proto !== undefined)
				for (let edge = starts[proto]; edge < starts[proto + 1]; edge++) {
					if (kind(edge) === 'property') prototypeKeys.add(edgeName(edge))
				}
			if (
				(match.fields ?? []).every((name) => keys.has(name)) &&
				(match.methods ?? []).every((name) => prototypeKeys.has(name))
			)
				return `object: ${match.name}`
		}
		return detached(id) ? `${type(id)}: detached` : names.has(known) ? `${type(id)}: ${known}` : type(id)
	}

	return {
		size,
		type,
		tag,
		rawName,
		bytes,
		objectID,
		detached,
		internal,
		starts,
		incoming,
		sources,
		target,
		strong,
	}
}

function dominators(graph) {
	const { size, starts, target, strong, incoming, sources, bytes } = graph
	const parent = new Int32Array(size).fill(-1)
	const rank = new Int32Array(size).fill(-1)
	const cursor = starts.slice()
	const pending = [0]
	const order = []
	parent[0] = 0
	while (pending.length) {
		const node = pending.at(-1)
		if (cursor[node] === starts[node + 1]) {
			order.push(node)
			pending.pop()
			continue
		}
		const edge = cursor[node]++
		if (!strong(edge)) continue
		const child = target(edge)
		if (parent[child] !== -1) continue
		parent[child] = node
		pending.push(child)
	}
	order.reverse()
	order.forEach((node, i) => {
		rank[node] = i
	})
	const immediate = new Int32Array(size).fill(-1)
	immediate[0] = 0
	function intersect(a, b) {
		while (a !== b) {
			if (rank[a] > rank[b]) a = immediate[a]
			else b = immediate[b]
		}
		return a
	}
	for (let changed = true; changed;) {
		changed = false
		for (let i = 1; i < order.length; i++) {
			const node = order[i]
			let result = -1
			for (let edge = incoming[node]; edge < incoming[node + 1]; edge++) {
				const prior = sources[edge]
				if (immediate[prior] >= 0) result = result < 0 ? prior : intersect(result, prior)
			}
			if (result !== immediate[node]) {
				immediate[node] = result
				changed = true
			}
		}
	}
	const retained = Float64Array.from({ length: size }, (_, id) => bytes(id))
	for (let index = order.length - 1; index > 0; index--) {
		const node = order[index]
		retained[immediate[node]] += retained[node]
	}
	return { immediate, retained, reachable: order.length }
}

function scriptOrigins(g, dominator) {
	const scripts = Object.create(null)
	const functions = Object.create(null)
	const closures = Object.create(null)
	const compiledData = Object.create(null)
	const instructions = Object.create(null)
	const sources = new Map()
	const functionsByNode = new Map()
	const dataByNode = new Map()
	const instructionsByNode = new Map()
	const automation = /\b(?:UtilityScript|InjectedScript|__playwright_evaluation_script__)\b/
	function assign(entries, id, category) {
		const prior = entries.get(id)
		entries.set(id, prior && prior !== category ? 'shared across categories' : category)
	}
	function linkInstruction(code, category) {
		if (code === undefined) return
		const instruction = g.internal(code, 'instruction_stream')
		if (instruction !== undefined) assign(instructionsByNode, instruction, category)
	}
	for (let id = 0; id < g.size; id++) {
		if (g.type(id) !== 'code') continue
		const source = g.internal(id, 'source')
		if (source === undefined || g.type(source) !== 'string') continue
		const label = g.rawName(g.internal(id, 'name') ?? 0)
		const category = /^https?:\/\/127\.0\.0\.1(?::\d+)?\/assets\/[\w.-]+\.js$/.test(label)
			? 'lab web asset'
			: automation.test(label) || automation.test(g.rawName(source))
				? 'browser automation marker'
				: 'other or anonymous'
		sources.set(id, category)
		aggregate(scripts, category, g.bytes(id))
	}
	for (let id = 0; id < g.size; id++) {
		if (g.type(id) !== 'code') continue
		const script = g.internal(id, 'script')
		if (script === undefined) continue
		const category = sources.get(script) ?? 'other or anonymous'
		functionsByNode.set(id, category)
		aggregate(functions, category, g.bytes(id))
		const data = g.internal(id, 'trusted_function_data')
		if (data === undefined) continue
		assign(dataByNode, data, category)
		linkInstruction(data, category)
	}
	for (let id = 0; id < g.size; id++) {
		if (g.type(id) !== 'closure') continue
		const category = functionsByNode.get(g.internal(id, 'shared')) ?? 'other or anonymous'
		aggregate(closures, category, g.bytes(id))
		linkInstruction(g.internal(id, 'code'), category)
	}
	for (const [data, category] of dataByNode) {
		aggregate(compiledData, category + ' / ' + g.tag(data), g.bytes(data))
	}
	for (let id = 0; id < g.size; id++) {
		if (g.rawName(id) !== 'system / InstructionStream') continue
		let regex = false
		for (let owner = dominator[id]; owner > 0; owner = dominator[owner]) {
			if (g.type(owner) === 'regexp' || g.rawName(owner) === 'system / IrRegExpData') {
				regex = true
				break
			}
		}
		const category = regex ? 'regular expression' : (instructionsByNode.get(id) ?? 'other or anonymous')
		aggregate(instructions, category, g.bytes(id))
	}
	return { scripts, functions, closures, compiledData, instructions }
}

function summarize(path, baseline, previous) {
	const heap = JSON.parse(readFileSync(path, 'utf8'))
	const g = graph(heap)
	const d = dominators(g)
	const inventory = new Map()
	const typeTotals = Object.create(null)
	const classTotals = Object.create(null)
	const detachedTotals = Object.create(null)
	const addedSinceFirst = Object.create(null)
	const changeSincePrevious = Object.create(null)
	const rootRetained = Object.create(null)
	const knownRetainers = []
	let sharedWithPrevious = 0
	let sharedWithBaseline = 0
	let sum = 0
	for (let id = 0; id < g.size; id++) {
		const name = g.tag(id)
		const own = g.bytes(id)
		const object = g.objectID(id)
		const type = g.type(id)
		sum += own
		aggregate(typeTotals, type, own)
		aggregate(classTotals, name, own)
		if (g.detached(id)) aggregate(detachedTotals, type, own)
		const parent = d.immediate[id]
		if (id > 0 && g.rawName(id) !== '(GC roots)' && (parent === 0 || g.rawName(parent) === '(GC roots)')) {
			aggregate(rootRetained, name, d.retained[id])
		}
		if (type !== 'synthetic') {
			inventory.set(object, { name, own })
			if (baseline?.has(object)) sharedWithBaseline++
			else if (baseline) aggregate(addedSinceFirst, name, own)
			if (previous) {
				const prior = previous.get(object)
				if (!prior) aggregate(changeSincePrevious, name, own)
				else {
					sharedWithPrevious++
					if (prior.own !== own) aggregate(changeSincePrevious, name, own - prior.own, 0)
				}
			}
		}
		if (d.retained[id] >= 12_288 && d.immediate[id] >= 0 && name !== type && type !== 'synthetic') {
			const path = [name]
			for (
				let current = d.immediate[id], depth = 0;
				current && depth < 8;
				current = d.immediate[current], depth++
			)
				path.push(g.tag(current))
			knownRetainers.push({ bytes: d.retained[id], path })
		}
	}
	for (const [object, { name, own }] of previous ?? []) {
		if (!inventory.has(object)) aggregate(changeSincePrevious, name, -own, -1)
	}
	const changes = Object.fromEntries(
		Object.entries(changeSincePrevious)
			.sort((a, b) => Math.abs(b[1].bytes) - Math.abs(a[1].bytes))
			.slice(0, 30),
	)
	return {
		inventory,
		sample: {
			nodes: g.size,
			edges: heap.snapshot.edge_count,
			shallowBytes: sum,
			reachableNodes: d.reachable,
			trackedIdentities: inventory.size,
			sharedWithPrevious,
			sharedWithBaseline,
			types: top(typeTotals),
			classes: top(classTotals),
			scriptOrigins: scriptOrigins(g, d.immediate),
			watchedObjects: Object.fromEntries(
				[...frozenClasses.values()].map(({ name }) => [name, classTotals['object: ' + name]?.nodes ?? 0]),
			),
			detached: detachedTotals,
			addedSinceFirst: top(addedSinceFirst),
			changeSincePrevious: changes,
			rootRetained: top(rootRetained),
			largestKnownRetainers: knownRetainers.sort((a, b) => b.bytes - a.bytes).slice(0, 20),
		},
	}
}

let baseline
let previous
const summary = []
const stageOrder = { checkpoint: 0, settled: 1, pressure: 2 }
const files = readdirSync(input).filter((name) =>
	/^\d{3}-(checkpoint|settled|pressure)\.heapsnapshot$/.test(name),
)
const stageOf = (name) => stageOrder[name.split(/[.-]/)[1]]
files.sort((a, b) => Number(a.slice(0, 3)) - Number(b.slice(0, 3)) || stageOf(a) - stageOf(b))
assert.ok(files.length > 1, 'Expected baseline and final snapshots')
for (const file of files) {
	const { inventory, sample } = summarize(join(input, file), baseline, previous)
	baseline ??= inventory
	previous = inventory
	summary.push({ stage: file.replace('.heapsnapshot', ''), ...sample })
}
writeFileSync(output, JSON.stringify(summary, null, 2) + '\n', { flag: 'wx', mode: 0o600 })
