import type { Card } from '../board/hierarchy'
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
