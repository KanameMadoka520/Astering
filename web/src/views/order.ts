import type { Card } from '../board/hierarchy'
import type { taskParams } from './filters'

// Keep task titles, text and arbitrary user search terms out of the guard.
// The server reuses the flat page selection without loading any card bodies.
export function listOrder(
	project: number,
	query: ReturnType<typeof taskParams>,
	tasks: Card[],
	moved: number,
	to: number,
	prior?: Card,
	next?: Card,
) {
	const ids = tasks.map((task) => task.id)
	const index = ids.indexOf(moved)
	if (
		index < 0 ||
		index === to ||
		to < 0 ||
		to >= ids.length ||
		ids.length > 50 ||
		new Set(ids).size !== ids.length ||
		!ids.every(Number.isSafeInteger) ||
		query.q ||
		(query.filter && !['done = false', 'done = true'].includes(query.filter))
	)
		throw { status: 409 }
	const search = new URLSearchParams()
	for (const key of [
		'page',
		'per_page',
		'sort_by',
		'order_by',
		'filter',
		'filter_timezone',
		'filter_include_nulls',
	] as const) {
		const value = query[key]
		if (value == null) continue
		for (const item of Array.isArray(value) ? value : [value]) search.append(key, String(item))
	}
	const header = JSON.stringify({
		project_id: project,
		query: search.toString(),
		task_ids: ids,
		to,
		previous: prior?.id,
		next: next?.id,
	})
	ids.splice(index, 1)
	ids.splice(to, 0, moved)
	return {
		headers: { 'X-Astering-List-Order': header },
		matches: (result: Card[]) => ids.length === result.length && ids.every((id, i) => result[i].id === id),
	}
}

export function between(task: Card, tasks: Card[], to: number, prior?: Card, next?: Card) {
	const original = tasks.findIndex((t) => t.id === task.id)
	if (original < 0 || original === to || to < 0 || to >= tasks.length) return
	const rest = tasks.filter((t) => t.id !== task.id)
	const lower = to === 0 ? prior : rest[to - 1]
	const upper = to === rest.length ? next : rest[to]
	const a = lower ? (lower.position ?? 0) : 0
	const b = upper ? (upper.position ?? 0) : a + 131072
	const middle = a + (b - a) * 0.5
	return Number.isFinite(middle) && middle > a && middle < b ? middle : undefined
}
