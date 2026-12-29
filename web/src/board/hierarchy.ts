import type { Bucket, Task } from './types'

export type Card = Task & { readonly id: number }
export type Lane = Bucket & { id: number }
export type Progress = { done: number; total: number }

export type Row = {
	key: string
	task: Card
	context: boolean
	depth: number
	// Rendered subtree in this column, including the parent when it is a task row.
	local?: Progress
}

export function hasId<T extends { id?: number }>(record: T): record is T & { id: number } {
	return Number.isSafeInteger(record.id)
}

function connect(map: Map<number, Set<number>>, from: number, to: number) {
	let children = map.get(from)
	if (!children) map.set(from, (children = new Set()))
	children.add(to)
}

/** v2 display rule: take the smallest parent that does not create a cycle, in ascending child order.
 * Each child is a root until it chooses a parent. Path compression keeps deep imports tractable.
 */
export function displayParents(candidates: Map<number, Set<number>>, family?: Set<number>, root?: number) {
	const result = new Map<number, number>()
	const leaders = new Map<number, number>()
	function leader(id: number) {
		let cursor = id
		while (leaders.has(cursor)) cursor = leaders.get(cursor)!
		while (id !== cursor) {
			const next = leaders.get(id)!
			leaders.set(id, cursor)
			id = next
		}
		return cursor
	}
	for (const child of [...candidates.keys()].sort((a, b) => a - b)) {
		if (root === child || (family && !family.has(child))) continue
		const parents = candidates.get(child)!
		for (const parent of [...parents].sort((a, b) => a - b)) {
			if (family && !family.has(parent)) continue
			const ancestor = leader(parent)
			if (ancestor === child) continue
			result.set(child, parent)
			leaders.set(child, ancestor)
			break
		}
	}
	return result
}

/** Use the copies already visible to this account. A relation summary is never an actionable row. */
export function hierarchy(buckets: Lane[]) {
	const loaded = new Map<number, { task: Card; lanes: number[] }>()
	const known = new Map<number, Card>()
	const parents = new Map<number, Set<number>>()
	const children = new Map<number, Set<number>>()
	const remember = (task: Card) => {
		if (!known.has(task.id)) known.set(task.id, task)
	}
	const link = (parent: Task, child: Task) => {
		if (!hasId(parent) || !hasId(child) || parent.id === child.id) return
		remember(parent)
		remember(child)
		connect(parents, child.id, parent.id)
		connect(children, parent.id, child.id)
	}
	for (const lane of buckets) {
		for (const task of lane.tasks ?? []) {
			if (!hasId(task)) continue
			const previous = loaded.get(task.id)
			if (!previous) {
				loaded.set(task.id, { task, lanes: [lane.id] })
				known.set(task.id, task)
			} else if (!previous.lanes.includes(lane.id)) previous.lanes.push(lane.id)
			for (const parent of task.related_tasks?.parenttask ?? []) link(parent, task)
			for (const child of task.related_tasks?.subtask ?? []) link(task, child)
		}
	}
	const progress = new Map<number, Progress>()
	for (const [id, ids] of children) {
		if (!loaded.has(id)) continue
		let done = 0
		for (const child of ids) if (known.get(child)?.done) done++
		progress.set(id, { done, total: ids.size })
	}
	return { known, loaded, parents, children, progress, display: displayParents(parents) }
}

export type Index = ReturnType<typeof hierarchy>

/** Count authorized direct relationships among the cards matching the view, before folding. */
export function groupedProgress(index: Index, columns: { lane: Lane; cards: Card[] }[]) {
	const total = new Map<number, Progress>()
	const byLane = new Map<number, Map<number, Progress>>()
	const boardCards = new Set<number>()
	function add(counts: Map<number, Progress>, parent: number, done: boolean | undefined) {
		let count = counts.get(parent)
		if (!count) counts.set(parent, (count = { done: 0, total: 0 }))
		count.total++
		if (done) count.done++
	}
	for (const { lane, cards } of columns) {
		const counts = new Map<number, Progress>()
		const laneCards = new Set<number>()
		for (const card of cards) {
			const parents = index.parents.get(card.id)
			if (!parents || laneCards.has(card.id)) continue
			laneCards.add(card.id)
			const first = !boardCards.has(card.id)
			boardCards.add(card.id)
			for (const parent of parents) {
				add(counts, parent, card.done)
				if (first) add(total, parent, card.done)
			}
		}
		if (counts.size) byLane.set(lane.id, counts)
	}
	return { total, byLane }
}

export function focusScope(index: Index, focus: number | null) {
	if (focus === null || !index.known.has(focus)) return { family: undefined, display: index.display }
	const family = new Set([focus])
	// Iterate the growing set so multiple parents and cycles do not duplicate work.
	for (const id of family) {
		for (const child of index.children.get(id) ?? []) family.add(child)
	}
	return { family, display: displayParents(index.parents, family, focus) }
}

export function trail(index: Index, id: number, display = index.display) {
	const items = []
	let current = display.get(id)
	while (current !== undefined && items.length < 8) {
		items.unshift(index.known.get(current)?.title || '#' + current)
		current = display.get(current)
	}
	if (current !== undefined) items.unshift('…')
	return items.join(' › ')
}

export function plainRow(task: Card): Row {
	return { key: 't' + task.id, task, context: false, depth: 0 }
}

type Branch = Row & {
	first: number
	children: Branch[]
	count: number
	done: number
}

/** v2 columnTree with iterative traversal: malformed or very deep legacy imports must not exhaust the stack. */
export function groupRows(
	tasks: Card[],
	index: Index,
	display: Map<number, number>,
	collapsed: ReadonlySet<string>,
	bucket: number,
) {
	const nodes = new Map<number, Branch>()
	for (const task of tasks) {
		if (nodes.has(task.id)) continue
		nodes.set(task.id, {
			...plainRow(task),
			first: nodes.size,
			children: [],
			count: 1,
			done: task.done ? 1 : 0,
		})
	}
	const roots: Branch[] = []
	const absent = new Map<number, Branch[]>()
	for (const [id, node] of nodes) {
		const parent = display.get(id)
		if (parent === undefined) roots.push(node)
		else if (nodes.has(parent)) nodes.get(parent)!.children.push(node)
		else {
			const siblings = absent.get(parent)
			if (siblings) siblings.push(node)
			else absent.set(parent, [node])
		}
	}
	for (const [id, children] of absent) {
		const parent = index.known.get(id)
		if (children.length === 1 || !parent) roots.push(...children)
		else
			roots.push({
				key: 'c' + id,
				task: parent,
				context: true,
				depth: 0,
				first: Infinity,
				children,
				count: 0,
				done: 0,
			})
	}
	const all = roots.slice()
	for (const node of all) {
		for (const child of node.children) {
			child.depth = node.depth + 1
			all.push(child)
		}
	}
	const byFirst = (a: Branch, b: Branch) => a.first - b.first
	const groups: string[] = []
	for (let i = all.length - 1; i >= 0; i--) {
		const node = all[i]!
		if (!node.children.length) continue
		for (const child of node.children) {
			node.first = Math.min(node.first, child.first)
			node.count += child.count
			node.done += child.done
		}
		node.local = { done: node.done, total: node.count }
		node.children.sort(byFirst)
		groups.push(bucket + ':' + node.task.id)
	}
	const stack = roots.sort(byFirst).reverse()
	const rows: Row[] = []
	while (stack.length) {
		const node = stack.pop()!
		rows.push(node)
		if (node.children.length && !collapsed.has(bucket + ':' + node.task.id)) {
			for (let i = node.children.length - 1; i >= 0; i--) stack.push(node.children[i]!)
		}
	}
	return { rows, groups }
}
