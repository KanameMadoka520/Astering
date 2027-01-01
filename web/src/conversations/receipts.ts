import { wellnessWrites, wellnessReceipt, type WellnessChange } from './wellnessChanges'
import type { TaskDeletion } from './taskDeletion'
import type { Action, Operation, RunResult } from '@sdk/types.gen'
import type { Navigation } from '../core/navigation.svelte'
import { readRule, writeRule } from '../views/rule'

export const attachFilesTool = 'attach_chat_files_to_task'
export const imageTools = new Set([
	'insert_chat_image',
	'update_task_description_image',
	'remove_task_description_image',
])
export const grantTools = new Set(['share_project', 'update_project_share', 'remove_project_share'])
export const backgroundTools = new Set([
	'set_project_background',
	'clear_project_background',
	'save_chat_image_to_drive',
])
const noteTools = new Set(['create_note', 'update_note', 'delete_note'])
const compassTools = new Set([
	'create_compass_space',
	'update_compass_space',
	'create_compass_entry',
	'update_compass_entry',
	'restore_compass_revision',
])
const tools = new Set([
	attachFilesTool,
	...imageTools,
	...grantTools,
	...backgroundTools,
	...wellnessWrites,
	...noteTools,
	...compassTools,
	'reorder_view_tasks',
])
const levels = ['none', 'read', 'write', 'admin'] as const
export type Level = (typeof levels)[number]
const level = (v: unknown): v is Level => levels.some((x) => x === v)
type Fields = Record<string, unknown>
export const positive = (n: unknown): n is number => typeof n === 'number' && Number.isSafeInteger(n) && n > 0
export const hash = (h: unknown): h is string => typeof h === 'string' && /^[a-f0-9]{64}$/.test(h)
export function fields(raw?: string): Fields | undefined {
	if (!raw) return
	try {
		const value: unknown = JSON.parse(raw)
		if (value && typeof value === 'object' && !Array.isArray(value)) return value as Fields
	} catch {
		/* A truncated legacy record remains visible in the execution log. */
	}
}

type Image = {
	kind: 'image'
	task: number
	project: number
	label: string
	change: 'inserted' | 'replaced' | 'moved' | 'removed' | 'updated'
}

type DriveFile = { name: string; id: number; reused: boolean }
export type Receipt =
	| WellnessChange
	| Image
	| { kind: 'files'; task: number; project: number; rows: { id: number; name: string; inserted: boolean }[] }
	| { kind: 'order'; project: number; view: number; count: number; bucket: number }
	| { kind: 'grant'; project: number; user: string; direct: Level; effective: Level }
	| { kind: 'clear'; project: number }
	| { kind: 'background'; project: number; file: DriveFile }
	| { kind: 'save'; file: DriveFile }
	| { kind: 'note'; id: number; revision: number; title: string; change: 'created' | 'updated' | 'deleted' }
	| {
			kind: 'compass'
			id: number
			space: number
			revision: number
			title: string
			scope: 'space' | 'entry'
			change: 'created' | 'updated' | 'restored'
	  }

function image(tool: string, args: Fields, result: Fields, project: number): Image | undefined {
	if (!positive(args.id) || args.id !== result.id) return
	// .81 returned the committed task including HTML. 3.0 projects the
	// description hash instead. Never render HTML or feed it to a URL.
	if (result.verified === true) {
		if (!hash(result.description_version) || result.preserved_original !== true) return
	} else if (
		'verified' in result ||
		'description_version' in result ||
		'preserved_original' in result ||
		typeof result.description !== 'string'
	)
		return
	const task = args.id
	const label = typeof result.title === 'string' && result.title ? result.title : '#' + task
	const base = { kind: 'image', project, task, label } as const
	if (tool === 'insert_chat_image') return { ...base, change: 'inserted' }
	if (tool === 'remove_task_description_image') return { ...base, change: 'removed' }
	if (typeof args.attachment_id === 'string' && args.attachment_id) return { ...base, change: 'replaced' }
	if (typeof args.position === 'string' && ['start', 'end', 'before', 'after'].includes(args.position))
		return { ...base, change: 'moved' }
	if (typeof args.alt === 'string' || typeof args.title === 'string') return { ...base, change: 'updated' }
}

function order(args: Fields, result: Fields, project: number): Receipt | undefined {
	const {
		view_kind: kind,
		view_id: view,
		task_ids: tasks,
		bucket_id: bucket,
		changed_positions: changes,
	} = result
	const ids = args.task_ids
	if (
		!positive(view) ||
		args.view_id !== view ||
		typeof kind !== 'string' ||
		!['kanban', 'table', 'list'].includes(kind) ||
		!(positive(bucket) || (kind !== 'kanban' && bucket === 0)) ||
		bucket !== (args.bucket_id ?? 0) ||
		result.manual_order_saved !== true ||
		!hash(result.order_version) ||
		typeof result.position_recalculated !== 'boolean' ||
		!Array.isArray(tasks) ||
		!tasks.length ||
		tasks.length > 100 ||
		!Array.isArray(ids) ||
		tasks.length !== ids.length ||
		tasks.some((task, i) => !positive(task) || task !== ids[i]) ||
		new Set(tasks).size !== tasks.length ||
		!Array.isArray(changes)
	)
		return
	const seen = new Set<number>()
	for (const row of changes) {
		if (
			!row ||
			!positive(row.task_id) ||
			row.project_view_id !== view ||
			!Number.isFinite(row.position) ||
			seen.has(row.task_id)
		)
			return
		seen.add(row.task_id)
	}
	return { kind: 'order', project, view, bucket, count: tasks.length }
}

function file(args: Fields, result: Fields): DriveFile | undefined {
	const { drive_file_id: id, file_name: name, reused } = result
	if (
		!positive(id) ||
		!hash(args.source_id) ||
		args.source_id !== result.source_id ||
		!hash(result.content_id) ||
		typeof name !== 'string' ||
		!name ||
		typeof reused !== 'boolean'
	)
		return
	return { id, name, reused }
}

function noteReceipt(tool: string, args: Fields, result: Fields): Receipt | undefined {
	const id = result.note_id
	if (!positive(id) || (tool !== 'create_note' && id !== args.id)) return
	if (tool === 'delete_note') {
		if (result.deleted !== true || !positive(result.revision) || args.expected_revision !== result.revision)
			return
		return { kind: 'note', id, revision: result.revision, title: '', change: 'deleted' }
	}
	if (!result.note || typeof result.note !== 'object' || Array.isArray(result.note)) return
	const { id: saved, title, revision } = result.note as Fields
	if (saved !== id || typeof title !== 'string' || !title.trim() || !positive(revision)) return
	if (tool === 'update_note' && (!positive(args.expected_revision) || revision <= args.expected_revision))
		return
	return { kind: 'note', id, title, revision, change: tool === 'create_note' ? 'created' : 'updated' }
}

function compassReceipt(tool: string, args: Fields, result: Fields): Receipt | undefined {
	const { id, title, revision } = result
	if (!positive(id) || typeof title !== 'string' || !title.trim() || !positive(revision)) return
	const scope = tool.endsWith('_space') ? 'space' : 'entry'
	const space = scope === 'space' ? id : result.space_id
	if (!positive(space) || (tool === 'create_compass_entry' && args.space_id !== space)) return
	const target = { kind: 'compass', id, space, title, revision, scope } as const
	if (tool.startsWith('create_')) return { ...target, change: 'created' }
	const restore = tool === 'restore_compass_revision'
	const previous = restore ? args.expected_revision : args.revision
	if (id !== args.id || !positive(previous) || revision <= previous) return
	return { ...target, change: restore ? 'restored' : 'updated' }
}

function chatFileIds(value: unknown): string[] | undefined {
	if (!Array.isArray(value) || !value.length || value.length > 16 || !value.every(hash)) return
	if (new Set(value).size !== value.length) return
	return value
}

export function filesPlan(op: Operation) {
	if (op.external || op.tool !== attachFilesTool) return
	const args = fields(op.arguments)
	const before = fields(op.before)
	const after = fields(op.after)
	const task = args?.id
	const project = after?.project_id
	const ids = chatFileIds(args?.attachment_ids)
	if (
		!ids ||
		!positive(task) ||
		before?.id !== task ||
		after?.id !== task ||
		typeof before.title !== 'string' ||
		!positive(project) ||
		before.project_id !== project ||
		op.project_ids?.length !== 1 ||
		op.project_ids[0] !== project ||
		after.sharing !== 'task_readers' ||
		!Array.isArray(after.attachment_ids) ||
		!Array.isArray(before.attachments) ||
		!Array.isArray(after.attachments) ||
		[after.attachment_ids, before.attachments, after.attachments].some((list) => list.length !== ids.length)
	)
		return
	const rows: { id: string; name: string; mime: string; size: number; existing: boolean }[] = []
	for (const [index, id] of ids.entries()) {
		const current = before.attachments[index]
		const next = after.attachments[index]
		if (
			after.attachment_ids[index] !== id ||
			current?.attachment_id !== id ||
			next?.attachment_id !== id ||
			typeof next.name !== 'string' ||
			!next.name.trim() ||
			typeof next.mime !== 'string' ||
			!next.mime ||
			!positive(next.size) ||
			current.name !== next.name ||
			current.mime !== next.mime ||
			current.size !== next.size ||
			(current.task_attachment_id !== null && !positive(current.task_attachment_id))
		)
			return
		rows.push({
			id,
			name: next.name,
			mime: next.mime,
			size: next.size,
			existing: current.task_attachment_id !== null,
		})
	}
	return { task, project, title: before.title, rows }
}

function fileReceipt(op: Operation, args: Fields, result: Fields, project: number): Receipt | undefined {
	const task = args.id
	const ids = chatFileIds(args.attachment_ids)
	if (
		!ids ||
		!positive(task) ||
		result.task_id !== task ||
		!op.id ||
		result.operation_id !== op.id ||
		result.verified !== true ||
		op.project_ids?.length !== 1 ||
		!Array.isArray(result.attachments) ||
		result.attachments.length !== ids.length
	)
		return
	const rows: { id: number; name: string; inserted: boolean }[] = []
	const seen = new Set<number>()
	for (const [index, id] of ids.entries()) {
		const row = result.attachments[index]
		if (
			row?.attachment_id !== id ||
			!positive(row.id) ||
			seen.has(row.id) ||
			typeof row.name !== 'string' ||
			!row.name.trim() ||
			typeof row.inserted !== 'boolean'
		)
			return
		seen.add(row.id)
		rows.push({ id: row.id, name: row.name, inserted: row.inserted })
	}
	return { kind: 'files', task, project, rows }
}

function verifiedAction(action: Action, op: Operation) {
	const tool = action.tool
	if (
		!tool ||
		(!tools.has(tool) && tool !== 'delete_task') ||
		action.success !== true ||
		op.external ||
		op.error_code ||
		op.status !== 'succeeded' ||
		op.verified !== true ||
		op.tool !== tool ||
		op.arguments !== action.arguments
	)
		return
	const args = fields(action.arguments),
		result = fields(action.result)
	if (
		!args ||
		!result ||
		result.error ||
		result.error_code ||
		result.uncertain ||
		result.success === false ||
		result.executed === false ||
		result.isError ||
		result.code ||
		('operation_id' in result && result.operation_id !== op.id)
	)
		return
	return { tool, op, args, result }
}

function committed({
	tool,
	op,
	args,
	result,
}: NonNullable<ReturnType<typeof verifiedAction>>): Receipt | undefined {
	if (!tools.has(tool)) return
	if (noteTools.has(tool) || compassTools.has(tool) || wellnessWrites.has(tool)) {
		if (op.project_ids?.length || result.verified !== true || result.operation_id !== op.id) return
		if (wellnessWrites.has(tool)) return wellnessReceipt(tool, args, result)
		return noteTools.has(tool) ? noteReceipt(tool, args, result) : compassReceipt(tool, args, result)
	}
	const project = result.project_id
	if (tool === 'save_chat_image_to_drive') {
		if (
			result.verified !== true ||
			'project_id' in args ||
			'project_id' in result ||
			'has_background' in result ||
			op.project_ids?.length
		)
			return
		const saved = file(args, result)
		if (saved) return { kind: 'save', file: saved }
		return
	}
	if (!positive(project) || !op.project_ids?.includes(project)) return
	if (imageTools.has(tool)) return image(tool, args, result, project)
	if (tool === attachFilesTool) return fileReceipt(op, args, result, project)
	if (args.project_id !== project || result.verified !== true) return
	if (tool === 'reorder_view_tasks') return order(args, result, project)
	if (grantTools.has(tool)) {
		const direct =
			tool === 'remove_project_share'
				? 'none'
				: tool === 'share_project' && !('permission' in args)
					? 'read'
					: args.permission
		const user = args.username,
			effective = result.effective_permission
		if (
			!level(direct) ||
			!level(effective) ||
			result.permission !== direct ||
			!positive(args.user_id) ||
			result.user_id !== args.user_id ||
			typeof user !== 'string' ||
			!user ||
			user !== result.username ||
			(direct === 'none' && tool !== 'remove_project_share')
		)
			return
		return { kind: 'grant', project, user, direct, effective }
	}
	if (tool === 'clear_project_background' && result.has_background === false)
		return { kind: 'clear', project }
	if (tool === 'set_project_background' && result.has_background === true) {
		const saved = file(args, result)
		if (saved) return { kind: 'background', project, file: saved }
	}
}

// A successful action by itself is not a trusted receipt. Bind the unique,
// server-issued reference to the exact operation, tool, input and scope.
// Never join by tool name or arguments alone, even for an old transcript.
function* verifiedActions(run: RunResult) {
	if (!run.operations?.length || !run.actions?.length) return
	const byId = new Map<string, Operation | null>()
	for (const op of run.operations) if (op.id) byId.set(op.id, byId.has(op.id) ? null : op)
	const refs = new Map<string, Action | null>()
	for (const a of run.actions) if (a.result_ref) refs.set(a.result_ref, refs.has(a.result_ref) ? null : a)
	for (const [id, action] of refs) {
		const op = byId.get(id)
		if (!op || !action) continue
		const record = verifiedAction(action, op)
		if (record) yield record
	}
}

export function receipts(run: RunResult) {
	const entries: Receipt[] = []
	for (const record of verifiedActions(run)) {
		const receipt = committed(record)
		if (receipt) entries.push(receipt)
	}
	return entries
}

export function verifiedDeletedTasks(run: RunResult) {
	const tasks: TaskDeletion[] = []
	for (const { tool, op, args, result } of verifiedActions(run)) {
		if (
			tool === 'delete_task' &&
			result.deleted === true &&
			result.verified === true &&
			result.operation_id === op.id &&
			positive(result.id) &&
			args.id === result.id &&
			positive(result.project_id) &&
			op.project_ids?.length === 1 &&
			op.project_ids[0] === result.project_id
		) {
			tasks.push({ project: result.project_id, task: result.id })
		}
	}
	return tasks
}

// .81 linked to "sort=position:asc". Use the equivalent 3.0 view controls
// and preserve only explicitly supported same-view filters.
export function orderLink(
	nav: Pick<Navigation, 'current' | 'url'>,
	entry: Extract<Receipt, { kind: 'order' }>,
) {
	const query = new URLSearchParams()
	if (entry.bucket) query.set('bucket', String(entry.bucket))
	else {
		if (nav.current.project === entry.project && nav.current.view === entry.view) {
			const active = nav.url.searchParams
			writeRule(query, readRule(active))
			const status = active.get('status')
			if (status === 'open' || status === 'done') query.set('status', status)
		}
		query.set('sort_by', 'position')
		query.set('order_by', 'asc')
	}
	return '/projects/' + entry.project + '/' + entry.view + '?' + query
}
