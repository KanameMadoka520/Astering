import type { Card, Row, Index } from '../board/hierarchy'
import { geometry, type Clock } from './schedule'

export function plot(rows: Row[], clock: Clock, from: string, to: string) {
	return rows.map(({ task, ...row }) => ({ task, ...row, ...geometry(task, clock, from, to) }))
}

export function connections(
	lines: ReturnType<typeof plot>,
	tasks: Card[],
	index: Index,
	width: number,
	height: number,
) {
	const anchors = new Map<number, { start: number; end: number; y: number }>()
	for (const [i, row] of lines.entries()) {
		const start = row.bar?.left ?? row.begin ?? row.finish ?? row.deadline
		const end = row.bar ? row.bar.left + row.bar.width : (row.finish ?? row.deadline ?? row.begin)
		if (start !== undefined && end !== undefined)
			anchors.set(row.task.id, {
				start: (width * start) / 100,
				end: (width * end) / 100,
				y: (i + 0.5) * height,
			})
	}
	const visible = new Set(lines.map((row) => row.task.id))
	const loaded = new Set(tasks.map((task) => task.id))
	const parent = (id: number) => {
		while (!visible.has(id) && loaded.has(id) && index.display.has(id)) id = index.display.get(id)!
		return id
	}
	const edges = new Map<string, { key: string; path: string; kind: string }>()
	for (const task of tasks) {
		const from = parent(task.id)
		const a = anchors.get(from)
		if (!a) continue
		for (const kind of ['blocking', 'precedes']) {
			for (const toTask of task.related_tasks?.[kind] ?? []) {
				if (!toTask.id || !loaded.has(toTask.id)) continue
				const to = parent(toTask.id),
					b = anchors.get(to)
				if (!b || to === from) continue
				const key = [from, to, kind].join('-')
				const pivot = a.y + (a.y < b.y ? 1 : -1) * height * 0.37
				const path =
					'M' + a.end + ',' + a.y + 'h8V' + pivot + 'H' + (b.start - 12) + 'V' + b.y + 'h10m-5,-4l5,4l-5,4'
				edges.set(key, { key, path, kind })
			}
		}
	}
	return [...edges.values()]
}
