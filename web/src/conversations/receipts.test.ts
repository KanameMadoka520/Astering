import { it, expect } from 'vitest'
import type { Action, Operation } from '@sdk/types.gen'
import { receipts, orderLink, verifiedDeletedTasks } from './receipts'
import type { Navigation } from '../core/navigation.svelte'

const digest = 'f'.repeat(64)
const project_id = 3,
	view_id = 7,
	bucket_id = 5,
	task_ids = [1, 2],
	permission = 'write',
	user_id = 44,
	username = 'synthetic'
const order = { project_id, view_id, bucket_id, task_ids }
const outcome = {
	...order,
	verified: true,
	manual_order_saved: true,
	order_version: digest,
	view_kind: 'kanban',
	position_recalculated: true,
	changed_positions: [{ task_id: 1, project_view_id: 7, position: 1 }],
}
function run(tool: string, args: object, data: object) {
	const action: Action = {
		result_ref: 'synthetic',
		arguments: JSON.stringify(args),
		result: JSON.stringify(data),
		success: true,
		tool,
	}
	const op: Operation = {
		tool,
		id: action.result_ref,
		arguments: action.arguments,
		verified: true,
		status: 'succeeded',
		project_ids: tool === 'save_chat_image_to_drive' ? [] : [project_id],
	}
	return { actions: [action], operations: [op] }
}
it('never promotes model claims, ambiguous refs, failed or mismatched actions to receipt links', () => {
	const { actions, operations } = run('reorder_view_tasks', order, outcome)
	const [a] = actions,
		[o] = operations
	expect(receipts({ reply: 'verified', actions })).toEqual([])
	expect(receipts({ actions: [a, a], operations })).toEqual([])
	expect(receipts({ actions, operations: [o, o] })).toEqual([])
	for (const patch of [{ result_ref: 'bad' }, { arguments: '{}' }, { success: false }, { tool: 'other' }])
		expect(receipts({ actions: [{ ...a, ...patch }], operations })).toEqual([])
	for (const patch of [
		{ id: 'bad' },
		{ external: {} },
		{ verified: false },
		{ status: 'unknown' as const },
		{ project_ids: [12] },
		{ error_code: 'FAILED' },
	])
		expect(receipts({ actions, operations: [{ ...o, ...patch }] })).toEqual([])
	for (const patch of [
		{ error: 'no' },
		{ operation_id: 'different' },
		{ uncertain: true },
		{ executed: false },
		{ isError: true },
		{ verified: false },
		{ code: 'UNKNOWN' },
	])
		expect(receipts(run('reorder_view_tasks', order, { ...outcome, ...patch }))).toEqual([])
})
it('validates the ordered block and builds safe manual position links for the requested view', () => {
	const [entry] = receipts(run('reorder_view_tasks', order, outcome))
	if (entry.kind !== 'order') throw new Error('receipt expected')
	const nav = {
		current: { project: 3, view: 7 },
		url: new URL('https://example.test?junk=no&q=range&page=5&sort_by=title'),
	} as Navigation
	expect(orderLink(nav, entry)).toBe('/projects/3/7?bucket=5')
	const list = { ...order, bucket_id: 0 }
	const [second] = receipts(run('reorder_view_tasks', list, { ...outcome, ...list, view_kind: 'list' }))
	if (second.kind !== 'order') throw new Error('list receipt expected')
	expect(orderLink(nav, second)).toBe('/projects/3/7?q=range&sort_by=position&order_by=asc')
	expect(orderLink(nav, { ...second, view: 5 })).toBe('/projects/3/5?sort_by=position&order_by=asc')
	const legacy = {
		current: nav.current,
		url: new URL(
			'https://example.test?s=range&sort=title:asc&page=5&status=open&filter=priority%20%3E%3D%201&filter_include_nulls=true&task=55',
		),
	}
	const manual = new URL(orderLink(legacy, second), nav.url).searchParams
	expect(Object.fromEntries(manual)).toEqual({
		q: 'range',
		filter: 'priority >= 1',
		filter_include_nulls: 'true',
		status: 'open',
		sort_by: 'position',
		order_by: 'asc',
	})
	expect(orderLink(legacy, { ...second, project: 4 })).toBe('/projects/4/7?sort_by=position&order_by=asc')
	for (const patch of [
		{ view_kind: 'gantt' },
		{ task_ids: [2, 1] },
		{ task_ids: [1, 1] },
		{ bucket_id: 6 },
		{ view_id: 8 },
		{ changed_positions: [{ task_id: 1, project_view_id: 1, position: 1 }] },
		{ order_version: 'bad' },
		{ manual_order_saved: false },
	])
		expect(receipts(run('reorder_view_tasks', order, { ...outcome, ...patch }))).toEqual([])
})
it('renders .81 committed task image references as text and rejects fake success markers', () => {
	const result = { id: 6, project_id, description: '<img src="https://example.test/never">' }
	const tool = 'update_task_description_image'
	for (const [args, change] of [
		[{ position: 'end' }, 'moved'],
		[{ alt: 'new' }, 'updated'],
		[{ attachment_id: 'image' }, 'replaced'],
	] as const)
		expect(receipts(run(tool, { id: 6, ...args }, result))).toEqual([
			{ kind: 'image', label: '#6', task: 6, project: 3, change },
		])
	for (const patch of [
		{ verified: false },
		{ id: 7 },
		{ description: undefined },
		{ preserved_original: false },
	])
		expect(receipts(run('insert_chat_image', { id: 6 }, { ...result, ...patch }))).toEqual([])
})
it('separates direct and effective permissions and requires matching recipient identity', () => {
	const args = { project_id, user_id, username }
	const result = { ...args, verified: true, effective_permission: 'read' }
	expect(receipts(run('remove_project_share', args, { ...result, permission: 'none' }))).toEqual([
		{ kind: 'grant', project: 3, user: username, direct: 'none', effective: 'read' },
	])
	expect(receipts(run('share_project', args, { ...result, permission: 'read' }))[0]?.kind).toBe('grant')
	for (const patch of [
		{ username: 'different' },
		{ permission: 'admin' },
		{ effective_permission: 'invalid' },
		{ user_id: 2 },
	])
		expect(
			receipts(run('update_project_share', { ...args, permission }, { ...result, permission, ...patch })),
		).toEqual([])
})
it('binds project backgrounds to their exact source and treats Drive-only saves independently', () => {
	const source = { source_id: digest }
	const result = {
		...source,
		verified: true,
		drive_file_id: 8,
		file_name: 'banner.png',
		content_id: digest,
		reused: true,
	}
	expect(receipts(run('save_chat_image_to_drive', source, result))[0]?.kind).toBe('save')
	expect(
		receipts(
			run(
				'set_project_background',
				{ ...source, project_id },
				{ ...result, project_id, has_background: true },
			),
		)[0]?.kind,
	).toBe('background')
	expect(
		receipts(
			run('clear_project_background', { project_id }, { verified: true, project_id, has_background: false }),
		)[0]?.kind,
	).toBe('clear')
	for (const patch of [
		{ project_id },
		{ source_id: 'a'.repeat(64) },
		{ content_id: '' },
		{ drive_file_id: -1 },
		{ reused: null },
	])
		expect(receipts(run('save_chat_image_to_drive', source, { ...result, ...patch }))).toEqual([])
})

it('links notes only after their verified operation, identity and revision agree', () => {
	const args = { id: 8, expected_revision: 3 }
	const data = {
		verified: true,
		operation_id: 'synthetic',
		note_id: 8,
		note: { id: 8, title: 'Field note', revision: 4 },
	}
	const read = (tool: string, value: object) => {
		const fixture = run(tool, args, value)
		fixture.operations[0].project_ids = []
		return receipts(fixture)
	}
	expect(read('update_note', data)).toEqual([
		{ kind: 'note', id: 8, title: 'Field note', revision: 4, change: 'updated' },
	])
	for (const patch of [
		{ verified: false },
		{ operation_id: 'wrong' },
		{ operation_id: undefined },
		{ note_id: 11 },
		{ note: { ...data.note, id: 11 } },
		{ note: { ...data.note, revision: 3 } },
	])
		expect(read('update_note', { ...data, ...patch })).toEqual([])
	expect(read('delete_note', { ...data, revision: 3, deleted: true })).toEqual([
		{ kind: 'note', id: 8, title: '', revision: 3, change: 'deleted' },
	])
})

it('validates Compass space, entry and restored revision IDs before linking', () => {
	const base = { verified: true, operation_id: 'synthetic', id: 7, title: 'Survey', revision: 2 }
	const read = (tool: string, args: object, data: object) => {
		const fixture = run(tool, args, data)
		fixture.operations[0].project_ids = []
		return receipts(fixture)
	}
	expect(read('create_compass_space', {}, base)[0]).toMatchObject({
		kind: 'compass',
		scope: 'space',
		space: 7,
		change: 'created',
	})
	expect(read('create_compass_entry', { space_id: 3 }, { ...base, space_id: 3 })[0]).toMatchObject({
		kind: 'compass',
		scope: 'entry',
		space: 3,
		change: 'created',
	})
	expect(read('create_compass_entry', { space_id: 4 }, { ...base, space_id: 3 })).toEqual([])
	const restore = { id: 7, revision: 1, expected_revision: 2 }
	expect(read('restore_compass_revision', restore, { ...base, space_id: 3 })).toEqual([])
	expect(read('restore_compass_revision', restore, { ...base, space_id: 3, revision: 3 })[0]).toMatchObject({
		kind: 'compass',
		scope: 'entry',
		space: 3,
		change: 'restored',
	})
})

it('takes a deleted-task receipt only for the exact verified operation, task, and project', () => {
	const args = JSON.stringify({ id: 7 })
	const op: Operation = {
		id: 'deleted-task',
		tool: 'delete_task',
		status: 'succeeded',
		verified: true,
		arguments: args,
		project_ids: [3],
	}
	const result = { id: 7, project_id: 3, verified: true, deleted: true, operation_id: op.id }
	const action: Action = {
		result_ref: op.id,
		tool: op.tool,
		arguments: args,
		success: true,
		result: JSON.stringify(result),
	}
	expect(verifiedDeletedTasks({ operations: [op], actions: [action] })).toEqual([{ project: 3, task: 7 }])
	expect(receipts({ operations: [op], actions: [action] })).toEqual([])
	for (const patch of [
		{ id: 8 },
		{ project_id: 4 },
		{ verified: false },
		{ deleted: false },
		{ operation_id: 'other' },
	]) {
		const invalid = { ...action, result: JSON.stringify({ ...result, ...patch }) }
		expect(verifiedDeletedTasks({ operations: [op], actions: [invalid] })).toEqual([])
	}
	for (const patch of [{ external: {} }, { verified: false }, { project_ids: [3, 4] }]) {
		expect(verifiedDeletedTasks({ operations: [{ ...op, ...patch }], actions: [action] })).toEqual([])
	}
	expect(verifiedDeletedTasks({ operations: [op], actions: [{ ...action, result_ref: 'other' }] })).toEqual(
		[],
	)
	expect(verifiedDeletedTasks({ operations: [op], actions: [action, action] })).toEqual([])
})

it('confirms a task file receipt only for the precise set of approved references and task', () => {
	const tool = 'attach_chat_files_to_task'
	const ids = [digest, 'c'.repeat(64)]
	const args = { id: 33, attachment_ids: ids }
	const rows = [
		{ id: 52, attachment_id: ids[0], name: 'drawings.zip', inserted: true },
		{ id: 68, attachment_id: ids[1], name: 'minutes.docx', inserted: false },
	]
	const result = {
		project_id,
		task_id: args.id,
		operation_id: 'synthetic',
		verified: true,
		attachments: rows,
	}
	expect(receipts(run(tool, args, result))).toEqual([
		{
			kind: 'files',
			task: 33,
			project: 3,
			rows: [
				{ id: 52, name: 'drawings.zip', inserted: true },
				{ id: 68, name: 'minutes.docx', inserted: false },
			],
		},
	])
	for (const patch of [
		{ operation_id: undefined },
		{ task_id: 35 },
		{ project_id: 8 },
		{ attachments: rows.slice(0, 1) },
		{ attachments: rows.slice().reverse() },
		{ attachments: [rows[0], { ...rows[1], id: rows[0].id }] },
		{ attachments: [rows[0], { ...rows[1], inserted: undefined }] },
	])
		expect(receipts(run(tool, args, { ...result, ...patch }))).toEqual([])
})
