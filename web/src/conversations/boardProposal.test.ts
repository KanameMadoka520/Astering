import { expect, it } from 'vitest'
import type { Operation } from '@sdk/types.gen'
import { boardProposal } from './boardProposal'
import { affectedResources, deletionPlan } from './evidence'

const version = 'a'.repeat(64)
const view = { project_id: 3, view_id: 8 }
const before = {
	...view,
	bucket_id: 5,
	order_version: version,
	items: [
		{ id: 11, project_id: 3, title: '甲', rank: 4, next_rank: 8 },
		{ id: 12, project_id: 3, title: '乙', rank: 8, next_rank: 7 },
	],
}
const args = { ...view, bucket_id: 5, task_ids: [12, 11], order_version: version }
const order: Operation = {
	tool: 'reorder_view_tasks',
	status: 'prepared',
	before: JSON.stringify(before),
	after: JSON.stringify(args),
	arguments: JSON.stringify(args),
	version,
	project_ids: [3],
}
it('shows old and proposed manual ranks and rejects an inconsistent snapshot', () => {
	expect(boardProposal(order)?.change).toEqual({
		kind: 'order',
		rows: [
			{ id: 12, title: '乙', was: 8, now: 7 },
			{ id: 11, title: '甲', was: 4, now: 8 },
		],
		bucket: 5,
	})
	for (const change of [
		{ version: 'x' },
		{ status: 'succeeded' as const },
		{ project_ids: [] },
		{ external: {} },
		{ before: 'bad' },
		{ before: JSON.stringify({ ...before, items: [...before.items].reverse() }) },
		{ before: JSON.stringify({ ...before, items: [before.items[0], before.items[0]] }) },
		{ after: JSON.stringify({ ...args, task_ids: [11, 12] }) },
		{ arguments: JSON.stringify({ ...args, task_ids: [11] }) },
	])
		expect(boardProposal({ ...order, ...change })).toBeUndefined()
})

const saved = { project_id: -6, view_id: 8 }
const changed = { ...saved, task_id: 12, bucket_id: 4 }
const requested = {
	...changed,
	done: false,
	effect: 'advance',
	bucket_title: '已完成',
	target_bucket_id: 7,
	target_title: '复核',
}
const move: Operation = {
	status: 'prepared',
	tool: 'move_task_to_bucket',
	project_ids: [],
	version,
	arguments: JSON.stringify(changed),
	before: JSON.stringify({
		...saved,
		bucket_id: 5,
		bucket_title: '待办',
		done_bucket_id: 4,
		task: { id: 12, title: '每日复核', project_id: 3, done: false, repeat_after: 86400 },
	}),
	after: JSON.stringify(requested),
}
it('uses the authorized target of a returning recurring task on a personal board', () => {
	expect(boardProposal(move)).toMatchObject({
		project: -6,
		view: 8,
		change: {
			kind: 'move',
			effect: 'advance',
			from: '#5 待办',
			to: '#4 已完成',
			target: '#7 复核',
			source: 3,
		},
	})
	for (const change of [{ done: true }, { effect: 'complete' }, { target_bucket_id: 4 }])
		expect(boardProposal({ ...move, after: JSON.stringify({ ...requested, ...change }) })).toBeUndefined()
	expect(boardProposal({ ...move, project_ids: [3] })).toBeUndefined()
	const changedResources = affectedResources({
		operations: [{ ...move, status: 'succeeded', verified: true }],
	})!
	for (const key of [
		['saved-filter', 5],
		['views', -6],
		['board', 3],
		['task', 12],
	])
		expect(changedResources({ queryKey: key })).toBe(true)
	for (const key of [
		['saved-filter', 4],
		['views', 3_333],
		['board', 7],
		['task', 11],
	])
		expect(changedResources({ queryKey: key })).toBe(false)
	expect(
		affectedResources({ operations: [{ ...move, status: 'succeeded', verified: true, external: {} }] }),
	).toBeUndefined()
})
it('previews a saved-filter deletion without assuming it is a project grant', () => {
	const before = { ...saved, bucket: { id: 4, title: '草稿' } }
	const after = {
		...saved,
		bucket_id: 4,
		destination_bucket_id: 5,
		destination_title: '收纳',
		moved_task_count: 7,
		tasks_preserved: true,
		clears_done: false,
	}
	const op = { ...move, tool: 'delete_bucket', before: JSON.stringify(before), after: JSON.stringify(after) }
	expect(deletionPlan(op)).toEqual({ title: '草稿', to: '收纳', count: 7, clear: false })
	expect(deletionPlan({ ...op, project_ids: [-6] })).toBeUndefined()
})
it('reads pending create, rename, default column and recurrence rules', () => {
	const parse = (tool: string, b: object, a: object) =>
		boardProposal({
			...order,
			tool,
			before: JSON.stringify({ ...view, ...b }),
			after: JSON.stringify({ ...view, ...a }),
			arguments: JSON.stringify(view),
		})?.change
	expect(parse('create_bucket', {}, { title: '草稿', order: 2, limit: 0 })).toMatchObject({
		kind: 'create',
		limit: 0,
	})
	expect(
		parse(
			'update_bucket',
			{ bucket: { id: 2, title: '草稿', count: 5, order: 1, limit: 0 } },
			{ title: '复核', order: 2, limit: 2, bucket_id: 2 },
		),
	).toMatchObject({ kind: 'update', oldTitle: '#2 草稿', oldOrder: 1, count: 5, limit: 2 })
	expect(
		parse(
			'set_view_buckets',
			{ default_bucket_id: 2, done_bucket_id: 3 },
			{ default_bucket_id: 4, done_bucket_id: 0, default_title: '收纳' },
		),
	).toMatchObject({ kind: 'links', oldDone: '#3', nextDefault: '#4 收纳', nextDone: '' })
	expect(
		parse(
			'set_task_repeat_bucket',
			{ task: { id: 3, title: '复核' } },
			{ task_id: 3, repeat_return_mode: 'keep' },
		),
	).toMatchObject({ kind: 'repeat', task: '#3 复核', mode: 'keep' })
})

it('shows only counts for secondary moves and refuses inconsistent cross-project approvals', () => {
	const next = (other_board_count: unknown) => ({
		...move,
		after: JSON.stringify({ ...requested, other_board_count }),
	})
	expect(boardProposal(next(2))?.change).toMatchObject({ kind: 'move', otherBoards: 2 })
	for (const n of [null, -1, 0.5, '1', Number.MAX_SAFE_INTEGER + 1])
		expect(boardProposal(next(n))).toBeUndefined()
	const changeProject = (part: string) => JSON.stringify({ ...JSON.parse(part), project_id: 10 })
	const mismatch = {
		...move,
		project_ids: [10],
		arguments: changeProject(move.arguments!),
		before: changeProject(move.before!),
		after: changeProject(move.after!),
	}
	expect(boardProposal(mismatch)).toBeUndefined()
})
