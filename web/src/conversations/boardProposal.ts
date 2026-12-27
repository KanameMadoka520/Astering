import type { Operation } from '@sdk/types.gen'
import { fields, hash, positive } from './receipts'

type Fields = Record<string, unknown>
const object = (value: unknown): value is Fields =>
	!!value && typeof value === 'object' && !Array.isArray(value)
const count = (n: unknown): n is number => typeof n === 'number' && Number.isSafeInteger(n) && n >= 0
const text = (name: unknown) => (typeof name === 'string' ? name.trim() : '')
const label = (id: number, name: unknown) => (id ? ('#' + id + ' ' + text(name)).trim() : '')
export const columns = new Set([
	'create_bucket',
	'update_bucket',
	'delete_bucket',
	'move_task_to_bucket',
	'set_view_buckets',
	'set_task_repeat_bucket',
])

// Saved filters use a negative project scope. It must not be interpreted as a
// grant on the real project of a card or used to resolve hidden task names.
export function boardScope(op: Operation, before: Fields, after: Fields) {
	const project = before.project_id,
		view = before.view_id,
		ids = op.project_ids
	if (
		!positive(view) ||
		view !== after.view_id ||
		typeof project !== 'number' ||
		!Number.isSafeInteger(project) ||
		project !== after.project_id
	)
		return
	if (
		project > 0
			? ids?.length !== 1 || ids[0] !== project
			: project >= -1 || ids?.length !== 0 || !columns.has(op.tool ?? '')
	)
		return
	return { project, view }
}
function order(op: Operation, b: Fields, a: Fields) {
	const { items } = b,
		ids = a.task_ids
	if (
		!Array.isArray(items) ||
		!Array.isArray(ids) ||
		!ids.length ||
		ids.length > 100 ||
		ids.length !== items.length ||
		!ids.every(positive) ||
		new Set(ids).size !== ids.length ||
		!hash(b.order_version) ||
		b.order_version !== a.order_version ||
		op.version !== b.order_version ||
		!count(b.bucket_id) ||
		(a.bucket_id ?? 0) !== b.bucket_id
	)
		return
	const rows: { id: number; title: string; was: number; now: number }[] = []
	const seen = new Set<number>()
	let prev = 0
	for (const item of items) {
		if (
			!object(item) ||
			!positive(item.id) ||
			seen.has(item.id) ||
			!ids.includes(item.id) ||
			!positive(item.rank) ||
			item.rank <= prev ||
			!positive(item.next_rank) ||
			item.project_id !== b.project_id
		)
			return
		seen.add(item.id)
		prev = item.rank
		rows.push({ id: item.id, title: text(item.title), was: item.rank, now: item.next_rank })
	}
	rows.sort((a, b) => a.now - b.now)
	if (rows.some((item, index) => item.id !== ids[index] || item.now !== rows[0].now + index)) return
	return { kind: 'order', rows, bucket: b.bucket_id } as const
}
function move(b: Fields, a: Fields) {
	const task = b.task
	if (
		!object(task) ||
		!positive(task.id) ||
		task.id !== a.task_id ||
		!positive(task.project_id) ||
		!positive(a.bucket_id) ||
		!count(b.bucket_id) ||
		!positive(a.target_bucket_id) ||
		typeof task.done !== 'boolean' ||
		typeof a.done !== 'boolean' ||
		!count(b.done_bucket_id)
	)
		return
	const { effect, other_board_count: otherBoards = 0 } = a
	if (!count(otherBoards) || (otherBoards > 0 && effect !== 'complete' && effect !== 'advance')) return
	if (positive(b.project_id) && b.project_id !== task.project_id) return
	if (
		effect !== 'complete' &&
		effect !== 'advance' &&
		effect !== 'reopen' &&
		effect !== 'move' &&
		effect !== 'unchanged'
	)
		return
	const changed = b.bucket_id !== a.bucket_id
	const entering = a.bucket_id === b.done_bucket_id
	const expected = !changed
		? 'unchanged'
		: entering && !task.done
			? positive(task.repeat_after) || task.repeat_mode === 1
				? 'advance'
				: 'complete'
			: b.bucket_id === b.done_bucket_id && task.done
				? 'reopen'
				: 'move'
	if (
		effect !== expected ||
		a.done !== (effect === 'complete' || (task.done && effect !== 'reopen')) ||
		(effect === 'advance' ? a.target_bucket_id === a.bucket_id : a.target_bucket_id !== a.bucket_id)
	)
		return
	return {
		kind: 'move',
		effect,
		otherBoards,
		task: label(task.id, task.title),
		source: task.project_id,
		from: label(b.bucket_id, b.bucket_title),
		to: label(a.bucket_id, a.bucket_title),
		target: label(a.target_bucket_id, a.target_title),
	} as const
}
function column(tool: string, b: Fields, a: Fields) {
	if (tool === 'move_task_to_bucket') return move(b, a)
	if (tool === 'set_view_buckets') {
		if (
			!count(b.default_bucket_id) ||
			!count(a.default_bucket_id) ||
			!count(b.done_bucket_id) ||
			!count(a.done_bucket_id)
		)
			return
		return {
			kind: 'links',
			oldDefault: label(b.default_bucket_id, b.default_title),
			nextDefault: label(a.default_bucket_id, a.default_title),
			oldDone: label(b.done_bucket_id, b.done_title),
			nextDone: label(a.done_bucket_id, a.done_title),
		} as const
	}
	if (tool === 'set_task_repeat_bucket') {
		const task = b.task,
			mode = a.repeat_return_mode
		if (!object(task) || !positive(task.id) || task.id !== a.task_id) return
		if (mode === 'keep' || mode === 'default')
			return { kind: 'repeat', task: label(task.id, task.title), mode, to: '' } as const
		if (mode === 'bucket' && positive(a.repeat_return_bucket_id))
			return {
				kind: 'repeat',
				task: label(task.id, task.title),
				mode,
				to: label(a.repeat_return_bucket_id, a.bucket_title),
			} as const
		return
	}
	if (!count(a.limit) || !text(a.title)) return
	if (tool === 'create_bucket' && positive(a.order))
		return { kind: 'create', title: text(a.title), order: a.order, limit: a.limit } as const
	const old = b.bucket
	if (
		tool !== 'update_bucket' ||
		!object(old) ||
		!positive(old.id) ||
		old.id !== a.bucket_id ||
		!count(old.limit) ||
		!positive(old.order) ||
		!count(old.count) ||
		(a.order !== undefined && !positive(a.order))
	)
		return
	return {
		kind: 'update',
		title: text(a.title),
		order: a.order ?? old.order,
		limit: a.limit,
		count: old.count,
		oldTitle: label(old.id, old.title),
		oldOrder: old.order,
		oldLimit: old.limit,
	} as const
}

export function boardProposal(op: Operation) {
	const tool = op.tool
	if (
		op.external ||
		op.status !== 'prepared' ||
		!tool ||
		tool === 'delete_bucket' ||
		(!columns.has(tool) && tool !== 'reorder_view_tasks')
	)
		return
	const b = fields(op.before),
		a = fields(op.after),
		args = fields(op.arguments)
	if (!b || !a || !args) return
	const scope = boardScope(op, b, a)
	if (!scope || args.project_id !== scope.project || args.view_id !== scope.view) return
	// Match every submitted argument. Added fields (titles, effect and ranks)
	// are generated by the server, never inferred from an assistant message.
	if (
		Object.keys(args).some((key) =>
			key === 'title' && typeof args.title === 'string'
				? text(a.title) !== args.title.trim()
				: JSON.stringify(a[key]) !== JSON.stringify(args[key]),
		)
	)
		return
	const change = tool === 'reorder_view_tasks' ? order(op, b, a) : column(tool, b, a)
	if (change) return { ...scope, change }
}
export type BoardProposal = NonNullable<ReturnType<typeof boardProposal>>
