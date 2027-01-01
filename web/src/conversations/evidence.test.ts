import type { Operation } from '@sdk/types.gen'
import { filesPlan } from './receipts'
import { it, expect } from 'vitest'
import { evidence, imageProposal, affectedResources, deletionPlan, taskPlan, grantPlan, assignmentPlan } from './evidence'

it('previews the member and task from a matched native assignment only', () => {
	const op: Operation = {
		tool: 'assign_task',
		project_ids: [4],
		before: '{"task":{"id":17,"title":"Review","project_id":4},"username":"viewer"}',
		arguments: '{"id":17,"user_id":32}',
		after: '{"id":17,"user_id":32}',
	}
	expect(assignmentPlan(op)).toEqual({ task: 17, title: 'Review', username: 'viewer', user: 32, remove: false })
	expect(assignmentPlan({ ...op, tool: 'unassign_task' })?.remove).toBe(true)
	expect(assignmentPlan({ ...op, external: { server_id: 'mirror' } })).toBeUndefined()
	expect(assignmentPlan({ ...op, project_ids: [1] })).toBeUndefined()
	expect(assignmentPlan({ ...op, after: '{"id":17,"user_id":33}' })).toBeUndefined()
	expect(assignmentPlan({ ...op, before: '{' })).toBeUndefined()
})

it('refreshes only the ordered view and the audit history after a verified reorder', () => {
	const operation = {
		tool: 'reorder_view_tasks',
		status: 'succeeded' as const,
		verified: true,
		project_ids: [3],
		arguments: '{"project_id":3,"view_id":2,"task_ids":[7]}',
	}
	const affects = affectedResources({ operations: [operation] })!
	for (const queryKey of [['views', 3, 2, { page: 2 }], ['board', 3, 2], ['history']])
		expect(affects({ queryKey })).toBe(true)
	for (const queryKey of [
		['views', 3, 4],
		['board', 4, 2],
		['board', -5],
		['columns', 3, 2],
		['task', 7],
	])
		expect(affects({ queryKey })).toBe(false)
	expect(affectedResources({ operations: [{ ...operation, verified: false }] })).toBeUndefined()
	const historical = affectedResources({ operations: [{ ...operation, arguments: undefined }] })!
	expect(historical({ queryKey: ['board', 3, 2] })).toBe(true)
})

const record = {
	result_ref: 'synthetic-image',
	tool: 'insert_chat_image',
	arguments: '{"id":7}',
	success: true,
	result: JSON.stringify({
		id: 7,
		project_id: 3,
		title: '图集',
		description_version: 'c'.repeat(64),
		verified: true,
		preserved_original: true,
	}),
}
const receipt = {
	id: record.result_ref,
	tool: record.tool,
	arguments: record.arguments,
	status: 'succeeded',
	verified: true,
	project_ids: [3],
} as const
it('binds task image links to verified, exact, local receipts', () => {
	const operation = { ...receipt, project_ids: [3] }
	const actions = [record]
	expect(evidence({ actions, operations: [operation] }).images[0]?.task).toBe(7)
	for (const patch of [
		{ verified: false },
		{ status: 'failed' as const },
		{ arguments: '{"id":6}' },
		{ project_ids: [4] },
		{ external: {} },
	]) {
		expect(evidence({ actions, operations: [{ ...operation, ...patch }] }).images).toEqual([])
	}
})
it('extracts clarifications only from successful answers', () => {
	const ask = {
		tool: 'ask_user',
		arguments: JSON.stringify({ question: '几点？' }),
		result: JSON.stringify({ answer: '三点' }),
		success: true,
	}
	expect(
		evidence({ actions: [ask, { ...ask, success: false }, { ...ask, result: 'partial' }] }).questions,
	).toEqual([{ question: '几点？', answer: '三点' }])
})

it('accepts a bounded local JPEG preview and never embeds external addresses', () => {
	const draft = {
		tool: 'set_project_background',
		before: JSON.stringify({ project_id: 7, project_title: '海风' }),
		project_ids: [7],
	}
	const proposal = (preview_jpeg: string) => ({
		...draft,
		after: JSON.stringify({ preview_jpeg, source_id: 'a'.repeat(64), content_id: 'b'.repeat(64) }),
	})
	expect(imageProposal(proposal('/9j/AAAA'))?.preview).toBe('data:image/jpeg;base64,/9j/AAAA')
	for (const src of ['https://example.test/1.jpg', 'data:text/html,Hello', '/9j/' + 'a'.repeat(65536)]) {
		expect(imageProposal(proposal(src))?.preview).toBe('')
	}
	expect(imageProposal({ ...proposal('/9j/AAAA'), external: {} })).toBeUndefined()
	expect(imageProposal({ ...proposal('/9j/AAAA'), project_ids: [8] })).toBeUndefined()
})

it('prefers a bounded GIF preview and falls back to the local JPEG for invalid animation data', () => {
	const jpeg = '/9j/AAAA'
	const proposal = (gif: unknown, source = 'a'.repeat(64), tool = 'set_project_background') => ({
		tool,
		project_ids: [7],
		before: JSON.stringify({ project_id: 7 }),
		after: JSON.stringify({
			preview_jpeg: jpeg,
			preview_gif: gif,
			content_id: 'b'.repeat(64),
			source_id: source,
		}),
	})
	for (const gif of ['R0lGODlhAA==', 'R0lGODdhAA=='])
		expect(imageProposal(proposal(gif))?.preview).toBe('data:image/gif;base64,' + gif)
	for (const gif of [
		'R0lGODlh' + 'a'.repeat(65528),
		'R0lGODlhAA=',
		'R0lGODlhAA==\n',
		'R0lGODlhAAA\n',
		'data:image/gif;base64,R0lGODlhAA==',
		'https://example.test/preview.gif',
		['R0lGODlhAA=='],
	])
		expect(imageProposal(proposal(gif))?.preview).toBe('data:image/jpeg;base64,' + jpeg)
	expect(imageProposal(proposal('R0lGODlhAA==', 'external'))?.preview).toBe('')
	expect(imageProposal(proposal('R0lGODlhAA==', 'a'.repeat(64), 'clear_project_background'))?.preview).toBe(
		'',
	)
})

it('previews the confirmed destination and refreshes only the affected board', () => {
	const operation = {
		...receipt,
		tool: 'delete_bucket',
		project_ids: [3],
		before: JSON.stringify({ project_id: 3, view_id: 2, bucket: { id: 4, title: '日程' } }),
		after: JSON.stringify({
			project_id: 3,
			view_id: 2,
			bucket_id: 4,
			destination_bucket_id: 7,
			destination_title: '收纳',
			moved_task_count: 32,
			tasks_preserved: true,
			clears_done: true,
		}),
	}
	expect(deletionPlan(operation)).toEqual({ title: '日程', to: '收纳', count: 32, clear: true })
	expect(deletionPlan({ ...operation, project_ids: [4] })).toBeUndefined()
	const affected = affectedResources({ operations: [operation] })!
	expect(affected({ queryKey: ['board', 3] })).toBe(true)
	expect(affected({ queryKey: ['board', 8] })).toBe(false)
	expect(affected({ queryKey: ['projects'] })).toBe(true)
	expect(affectedResources({ operations: [{ ...operation, external: {} }] })).toBeUndefined()
})
it('separates notes, space, and unrelated query families for verified edits', () => {
	const verified = { status: 'succeeded' as const, verified: true }
	const note = {
		...verified,
		id: 'checked-note-delete',
		tool: 'delete_note',
		arguments: '{"id":3,"expected_revision":2}',
	}
	const action = {
		tool: note.tool,
		arguments: note.arguments,
		success: true,
		result_ref: note.id,
		result: JSON.stringify({ note_id: 3, revision: 2, deleted: true, verified: true, operation_id: note.id }),
	}
	const notes = affectedResources({ operations: [note], actions: [action] })!
	const space = affectedResources({ operations: [{ ...verified, tool: 'restore_compass_revision' }] })!
	expect(notes({ queryKey: ['notes', 'record', 3] })).toBe(true)
	expect(notes({ queryKey: ['notes', 'segments', 3] })).toBe(true)
	expect(notes({ queryKey: ['notes', 'record', 4] })).toBe(false)
	expect(notes({ queryKey: ['notes', 'list', 1] })).toBe(true)
	expect(affectedResources({ operations: [note] })!({ queryKey: ['notes', 'record', 3] })).toBe(false)
	expect(notes({ queryKey: ['compass', 'entry', 3] })).toBe(false)
	expect(space({ queryKey: ['compass', 'index'] })).toBe(true)
	expect(space({ queryKey: ['compass', 'entry', 3] })).toBe(false)
	expect(space({ queryKey: ['compass', 'teams'] })).toBe(false)
	expect(space({ queryKey: ['board', 3] })).toBe(false)
	expect(
		affectedResources({ operations: [{ ...verified, tool: 'delete_note', verified: false }] }),
	).toBeUndefined()
})

it('refreshes only the Compass entry, its parent space and the directory for a verified revision', () => {
	const operation = {
		id: 'checked-compass-revision',
		tool: 'restore_compass_revision',
		arguments: '{"id":7,"revision":1,"expected_revision":3}',
		project_ids: [],
		status: 'succeeded' as const,
		verified: true,
	}
	const result = {
		id: 7,
		space_id: 4,
		title: 'Field survey',
		revision: 4,
		verified: true,
		operation_id: operation.id,
	}
	const action = {
		tool: operation.tool,
		arguments: operation.arguments,
		success: true,
		result_ref: operation.id,
		result: JSON.stringify(result),
	}
	const affects = affectedResources({ operations: [operation], actions: [action] })!
	for (const queryKey of [
		['compass', 'index'],
		['compass', 'space', 4, 'entries', { page: 2 }],
		['compass', 'space', 4, 'topics'],
		['compass', 'entry', 7, 'article'],
		['compass', 'entry', 7, 'history', 2],
		['drive', 'references', 42],
		['storage'],
	])
		expect(affects({ queryKey })).toBe(true)
	for (const queryKey of [
		['compass', 'space', 6, 'entries'],
		['compass', 'entry', 8, 'article'],
		['compass', 'teams', 4],
		['compass', 'team-author', 4, 7],
	])
		expect(affects({ queryKey })).toBe(false)
	const mismatched = { ...action, result: JSON.stringify({ ...result, operation_id: 'different' }) }
	const unbound = affectedResources({ operations: [operation], actions: [mismatched] })!
	expect(unbound({ queryKey: ['compass', 'index'] })).toBe(true)
	expect(unbound({ queryKey: ['compass', 'entry', 7, 'article'] })).toBe(false)
})

it('refreshes Drive after a task deletion with a matching verified receipt', () => {
	const op = {
		id: 'deleted-task',
		tool: 'delete_task',
		status: 'succeeded' as const,
		verified: true,
		arguments: '{"id":7}',
		project_ids: [3],
	}
	const result = { id: 7, project_id: 3, verified: true, deleted: true, operation_id: op.id }
	const action = {
		result_ref: op.id,
		tool: op.tool,
		arguments: op.arguments,
		success: true,
		result: JSON.stringify(result),
	}
	const query = { queryKey: ['drive', 'references', 42] }
	expect(affectedResources({ operations: [op], actions: [action] })?.(query)).toBe(true)
	const inconsistent = { ...action, result: JSON.stringify({ ...result, id: 8 }) }
	expect(affectedResources({ operations: [op], actions: [inconsistent] })?.(query)).toBe(false)
})

it('distinguishes a changed Compass space from an entry with the same numeric ID', () => {
	const operation = {
		id: 'checked-compass-space',
		tool: 'update_compass_space',
		arguments: '{"id":7,"revision":1}',
		project_ids: [],
		status: 'succeeded' as const,
		verified: true,
	}
	const action = {
		tool: operation.tool,
		arguments: operation.arguments,
		success: true,
		result_ref: operation.id,
		result: JSON.stringify({
			id: 7,
			title: 'Field survey',
			revision: 2,
			verified: true,
			operation_id: operation.id,
		}),
	}
	const affects = affectedResources({ operations: [operation], actions: [action] })!
	expect(affects({ queryKey: ['compass', 'space', 7, 'header'] })).toBe(true)
	expect(affects({ queryKey: ['compass', 'entry', 7, 'article'] })).toBe(false)
})

it('limits project sharing previews to consistent, direct account grants', () => {
	const op = {
		tool: 'share_project',
		project_ids: [3, 4],
		before: JSON.stringify({
			project_id: 3,
			project_title: '研究',
			username: 'alice',
			user_id: 5,
			permission: 'none',
			effective_permission: 'read',
			descendant_count: 1,
		}),
		arguments: JSON.stringify({ project_id: 3, user_id: 5, username: 'alice' }),
		after: '{"permission":"read"}',
	}
	expect(grantPlan(op)?.user).toBe('alice')
	expect(grantPlan({ ...op, external: {} })).toBeUndefined()
	expect(grantPlan({ ...op, project_ids: [3] })).toBeUndefined()
	expect(grantPlan({ ...op, after: '{"permission":"admin"}' })).toBeUndefined()
})
it('previews local bulk moves by actual ID and clears all affected task and board queries', () => {
	const op = {
		...receipt,
		tool: 'bulk_update_tasks',
		project_ids: [3, 4],
		before: JSON.stringify([
			{ id: 7, project_id: 3, title: '早班', destination_title: '实验' },
			{ id: 8, project_id: 3, title: '晚班' },
		]),
		arguments: JSON.stringify({
			updates: [
				{ id: 8, changes: { title: '休息' } },
				{ id: 7, changes: { project_id: 4 } },
			],
		}),
	}
	expect(taskPlan(op)?.rows[0].changes[0].before).toBe('晚班')
	expect(taskPlan(op)?.move).toBe(true)
	expect(taskPlan({ ...op, project_ids: [3] })).toBeUndefined()
	expect(taskPlan({ ...op, external: {} })).toBeUndefined()
	const changed = affectedResources({ operations: [op] })
	expect(changed?.({ queryKey: ['task', 7] })).toBe(true)
	expect(changed?.({ queryKey: ['task', 8] })).toBe(true)
	expect(changed?.({ queryKey: ['board', 4] })).toBe(true)
	expect(changed?.({ queryKey: ['board', 5] })).toBe(false)
	for (const project_id of [3, 4, undefined]) {
		expect(changed?.({ queryKey: ['calendar-tasks', { project_id }] })).toBe(true)
	}
	expect(changed?.({ queryKey: ['calendar-tasks'] })).toBe(true)
	expect(changed?.({ queryKey: ['calendar-tasks', { project_id: 5 }] })).toBe(false)
})
it('refreshes routines and virtual boards, and limits covers and notices to their project', () => {
	const edit = { verified: true, status: 'succeeded' as const, project_ids: [3] }
	const check = affectedResources({
		operations: [{ ...edit, tool: 'check_in_task_routine', arguments: '{"id":7}' }],
	})!
	for (const key of ['task', 'routine', 'routine-history']) {
		expect(check({ queryKey: [key, 7] })).toBe(true)
		expect(check({ queryKey: [key, 8] })).toBe(false)
	}
	for (const key of ['board', 'views']) expect(check({ queryKey: [key, -3] })).toBe(true)
	const notice = affectedResources({ operations: [{ ...edit, tool: 'update_project_announcement' }] })!
	expect(notice({ queryKey: ['announcement', 3] })).toBe(true)
	for (const key of [['announcement', 4], ['projects'], ['history'], ['board', 3], ['storage']])
		expect(notice({ queryKey: key })).toBe(false)
	const cover = affectedResources({ operations: [{ ...edit, tool: 'set_project_background' }] })!
	for (const key of ['backdrop', 'background-editor']) {
		expect(cover({ queryKey: [key, 3] })).toBe(true)
		expect(cover({ queryKey: [key, 8] })).toBe(false)
	}
})

it('renders sharing from a matching file preview and refreshes the affected task, board and Drive after commit', () => {
	const attachment = 'a'.repeat(64)
	const tool = 'attach_chat_files_to_task'
	const item = { attachment_id: attachment, name: 'plans.zip', size: 402, mime: 'application/zip' }
	const args = { id: 33, attachment_ids: [attachment] }
	const scope = { id: 33, project_id: 3 }
	const before = { ...scope, title: 'Plans', attachments: [{ ...item, task_attachment_id: null }] }
	const after = { ...scope, ...args, attachments: [item], sharing: 'task_readers' }
	const operation: Operation = {
		id: 'file-receipt',
		tool,
		status: 'prepared',
		project_ids: [3],
		arguments: JSON.stringify(args),
		before: JSON.stringify(before),
		after: JSON.stringify(after),
	}
	expect(filesPlan(operation)?.rows).toEqual([
		{ id: attachment, name: 'plans.zip', size: 402, mime: 'application/zip', existing: false },
	])
	expect(filesPlan({ ...operation, project_ids: [4] })).toBeUndefined()
	expect(
		filesPlan({ ...operation, after: JSON.stringify({ ...after, sharing: 'workspace' }) }),
	).toBeUndefined()
	expect(affectedResources({ operations: [operation] })).toBeUndefined()
	const outcome = {
		task_id: 33,
		project_id: 3,
		operation_id: operation.id,
		verified: true,
		attachments: [{ id: 52, attachment_id: attachment, name: item.name, inserted: true }],
	}
	const committed: Operation = { ...operation, status: 'succeeded', verified: true }
	const action = { tool, success: true, arguments: operation.arguments, result_ref: operation.id }
	const changed = affectedResources({
		operations: [committed],
		actions: [{ ...action, result: JSON.stringify(outcome) }],
	})
	for (const queryKey of [
		['task', 33],
		['attachments', 33],
		['board', 3],
		['views', 3],
		['drive', 'list'],
	])
		expect(changed?.({ queryKey })).toBe(true)
	for (const queryKey of [
		['task', 22],
		['attachments', 34],
		['board', 4],
	])
		expect(changed?.({ queryKey })).toBe(false)
	expect(
		affectedResources({
			operations: [committed],
			actions: [
				{
					...action,
					result: JSON.stringify({
						...outcome,
						attachments: [{ ...outcome.attachments[0], inserted: false }],
					}),
				},
			],
		}),
	).toBeUndefined()
})
