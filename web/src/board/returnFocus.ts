import type { Row } from './hierarchy'

export interface Place {
	lane: number
	task?: number
	row?: number
}

// Prefer the exact card. It may have been deleted, moved, or hidden by a
// filter. Return to the nearest actual sibling, never a group context row.
export function nearby(rows: readonly Row[], previous: Place, removed?: number) {
	const valid = (row: Row) => !row.context && row.task.id !== removed
	if (rows.some((row) => valid(row) && row.task.id === previous.task)) return previous.task
	const at = Math.min(rows.length - 1, Math.max(0, previous.row ?? 0))
	for (let offset = 0; offset < rows.length; offset++) {
		const next = rows[at + offset]
		if (next && valid(next)) return next.task.id
		const prev = offset && rows[at - offset]
		if (prev && valid(prev)) return prev.task.id
	}
	return undefined
}
