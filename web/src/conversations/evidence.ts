import { boardScope, columns } from './boardProposal'
import { projectID } from '../filters/model'
import type { RunResult } from '@sdk/types.gen'
import type { Session } from '../core/session'
import { taskDeletionKey } from './taskDeletion'
import {
	wellnessAttachmentIds,
	wellnessChangeKey,
	wellnessLog,
	wellnessWrites,
	type WellnessRevision,
} from './wellnessChanges'
import { parseCalendarDate } from '../calendar/calendar'
import { noteDeletionKey } from './noteDeletion'
import { notifyNotebook } from '../notes/sync'
import {
	receipts,
	verifiedDeletedTasks,
	fields as snapshot,
	positive,
	hash,
	imageTools as changes,
	grantTools as sharingWrites,
	backgroundTools as backgrounds,
} from './receipts'
type Reply = { question: string; answer: string }
export function evidence(run: RunResult) {
	const questions: Reply[] = []
	const reviews = new Map<number, { id: number; from: string; until: string }>()
	for (const action of run.actions ?? []) {
		if (action.tool === 'get_wellness_review' && action.success && action.result_ref) {
			const args = snapshot(action.arguments)
			const item = snapshot(action.result)
			const from = parseCalendarDate(item?.date_from)
			const until = parseCalendarDate(item?.date_until)
			if (
				item &&
				positive(item.review_id) &&
				item.review_id === args?.id &&
				item.id === args.id &&
				from &&
				until &&
				from <= until &&
				!item.error &&
				!item.error_code &&
				!run.operations?.some((op) => op.id === action.result_ref)
			) {
				reviews.set(item.id, { id: item.id, from, until })
			}
			continue
		}
		if (action.tool !== 'ask_user' || action.success !== true) continue
		try {
			const args = JSON.parse(action.arguments ?? '')
			const result = JSON.parse(action.result ?? '')
			if (typeof args.question === 'string' && typeof result.answer === 'string')
				questions.push({ question: args.question, answer: result.answer })
		} catch {
			/* Older partial answers remain in the audit timeline. */
		}
	}
	const entries = receipts(run)
	return {
		questions,
		reviews: [...reviews.values()],
		entries,
		images: entries.filter((v) => v.kind === 'image'),
	}
}
const compassWrites = new Set([
	'create_compass_space',
	'update_compass_space',
	'create_compass_entry',
	'update_compass_entry',
	'restore_compass_revision',
])
const projectWrites = new Set(['create_project', 'update_project', 'set_project_completed'])
const noteWrites = new Set(['create_note', 'update_note', 'delete_note'])
const boardWrites = new Set([
	'create_task',
	'update_task',
	'bulk_update_tasks',
	'delete_task',
	'assign_task',
	'unassign_task',
	'relate_tasks',
	'unrelate_tasks',
	'add_task_label',
	'remove_task_label',
	'add_comment',
	'configure_task_routine',
	'check_in_task_routine',
	'set_task_routine_progress',
	'create_bucket',
	'update_bucket',
	'delete_bucket',
	'move_task_to_bucket',
	'set_view_buckets',
	'set_task_repeat_bucket',
	'reorder_view_tasks',
])
const taskDetails = new Set([
	'task',
	'task-reactions',
	'comments',
	'attachments',
	'routine',
	'routine-history',
	'time-tasks',
])
const regional = new Set(['board', 'columns', 'views', 'project-versions'])
// Cache invalidation only. Regardless of model prose and tool payloads, the
// server re-establishes the caller's access to every piece of freshly read data.
export function affectedResources(run: RunResult) {
	const { images, entries } = evidence(run)
	const wellness = entries.filter((entry) => entry.kind === 'wellness')
	const sleep = wellness.some((entry) => entry.sleep)
	const meals = wellness.filter((entry) => !entry.sleep)
	const mealFiles = meals.some((entry) => entry.logs.some((log) => 'photos' in log && log.kind !== 'water'))
	const mealIds = new Set(meals.flatMap((entry) => entry.logs.map((log) => log.id)))
	const noteIds = new Set(entries.filter((entry) => entry.kind === 'note').map((entry) => entry.id))
	// Individual Compass reads need the committed entry and space from the same receipt.
	const compassEntries = entries.filter((entry) => entry.kind === 'compass')
	const compassSpaceIds = new Set(compassEntries.map((entry) => entry.space))
	const compassEntryIds = new Set(
		compassEntries.filter((entry) => entry.scope === 'entry').map((entry) => entry.id),
	)
	const taskFiles = entries
		.filter((entry) => entry.kind === 'files')
		.filter((entry) => entry.rows.some((row) => row.inserted))
	const taskChanges = [...images, ...taskFiles]
	const taskFilesRemoved = verifiedDeletedTasks(run).length > 0
	const projects = new Set(taskChanges.map((item) => item.project)),
		tasks = new Set(taskChanges.map((item) => item.task)),
		covers = new Set<number>(),
		notices = new Set<number>(),
		orderedViews = new Set<string>()
	let shared = false,
		labels = false,
		compass = false,
		compassFiles = false,
		notes = false,
		linked = false,
		metadata = false
	for (const op of run.operations ?? []) {
		if (op.external || !op.tool || op.status !== 'succeeded' || !op.verified) continue
		if (backgrounds.has(op.tool)) {
			linked = true
			if (op.tool !== 'save_chat_image_to_drive')
				for (const project of op.project_ids ?? []) if (positive(project)) covers.add(project)
		}
		if (op.tool === 'update_project_announcement')
			for (const project of op.project_ids ?? []) if (positive(project)) notices.add(project)
		if (noteWrites.has(op.tool)) notes = true
		if (projectWrites.has(op.tool)) {
			metadata = true
			for (const project of op.project_ids ?? []) if (positive(project)) projects.add(project)
		}
		if (sharingWrites.has(op.tool) && op.project_ids?.length && op.project_ids.every(positive)) {
			shared = true
			for (const project of op.project_ids) projects.add(project)
		}
		if (op.tool === 'create_label' || op.tool.endsWith('_task_label')) labels = true
		if (compassWrites.has(op.tool)) {
			compass = true
			const args = snapshot(op.arguments)
			if (
				op.tool === 'restore_compass_revision' ||
				(op.tool === 'update_compass_space' && typeof args?.title === 'string') ||
				(op.tool === 'create_compass_entry' && typeof args?.content === 'string' && /<img\b/i.test(args.content)) ||
				(op.tool === 'update_compass_entry' &&
					(typeof args?.content === 'string' || typeof args?.state === 'string' || typeof args?.title === 'string'))
			)
				compassFiles = true
		}
		if (columns.has(op.tool) && op.project_ids?.length === 0) {
			const before = snapshot(op.before),
				after = snapshot(op.after)
			if (!before || !after) continue
			const scope = boardScope(op, before, after)
			if (!scope || scope.project >= -1) continue
			projects.add(scope.project)
			if (op.tool === 'set_view_buckets' || op.tool === 'delete_bucket') metadata = true
			if (op.tool === 'move_task_to_bucket' || op.tool === 'set_task_repeat_bucket') {
				const task = before.task as { id?: unknown; project_id?: unknown } | undefined
				if (task && positive(task.id) && task.id === after.task_id && positive(task.project_id)) {
					tasks.add(task.id)
					projects.add(task.project_id)
				}
			}
			continue
		}
		if (!boardWrites.has(op.tool) || !op.project_ids?.length || !op.project_ids.every(positive)) continue
		// Manual positions are scoped to a view. Its audit event still appears in the activity history.
		if (op.tool === 'reorder_view_tasks' && op.project_ids.length === 1) {
			const [project] = op.project_ids
			const args = snapshot(op.arguments)
			if (args?.project_id === project && positive(args.view_id)) {
				orderedViews.add(`${project}/${args.view_id}`)
				continue
			}
		}
		for (const project of op.project_ids) projects.add(project)
		if (op.tool === 'set_view_buckets' || op.tool === 'delete_bucket') metadata = true
		try {
			const fields = JSON.parse(op.arguments ?? '')
			for (const id of [
				fields.id,
				fields.task_id,
				fields.other_task_id,
				...(Array.isArray(fields.task_ids) ? fields.task_ids : []),
				...(op.tool === 'bulk_update_tasks' && Array.isArray(fields.updates)
					? fields.updates.map((item: { id?: unknown }) => item?.id)
					: []),
			])
				if (positive(id)) tasks.add(id)
		} catch {
			/* Refresh project-level data when older records contain no arguments. */
		}
	}
	if (
		!taskChanges.length &&
		!linked &&
		!projects.size &&
		!metadata &&
		!wellness.length &&
		!notes &&
		!compass &&
		!labels &&
		!notices.size &&
		!orderedViews.size
	)
		return
	// Filtered calendars read exactly one project. Unfiltered or unfamiliar
	// query shapes still need revalidation after a project change.
	const knownProjects = [...projects].every(positive)
	function affectsCalendar(filter: unknown) {
		if (projects.size === 0) return false
		if (!knownProjects || !filter || typeof filter !== 'object' || !('project_id' in filter)) return true
		return !positive(filter.project_id) || projects.has(filter.project_id)
	}
	return ({ queryKey: [key, id, entity] }: { queryKey: readonly unknown[] }) =>
		(key === 'wellness' &&
			((wellness.length > 0 && id === 'review-preview') ||
				(sleep && id === 'sleep') ||
				(meals.length > 0 &&
					(id === 'feed' ||
						id === 'days' ||
						id === 'my-comments' ||
						(id === 'comments' && positive(entity) && mealIds.has(entity)))))) ||
		((covers.size > 0 || metadata) && key === 'projects') ||
		((key === 'backdrop' || key === 'background-editor') && covers.has(Number(id))) ||
		((linked || mealFiles || compassFiles || taskFilesRemoved || taskChanges.length > 0) && key === 'drive') ||
		(key === 'storage' && (linked || mealFiles || taskChanges.length > 0 || notes || compass || projects.size > 0)) ||
		((metadata || projects.size > 0 || orderedViews.size > 0) && key === 'history') ||
		(key === 'announcement' && notices.has(Number(id))) ||
		(shared && key === 'assignable' && projects.has(Number(id))) ||
		(shared && key === 'sharing') ||
		(labels && key === 'labels') ||
		(notes &&
			key === 'notes' &&
			(id === 'list' ||
				((id === 'record' || id === 'segments') && positive(entity) && noteIds.has(entity)))) ||
		(compass &&
			key === 'compass' &&
			(id === 'index' ||
				(positive(entity) &&
					((id === 'space' && compassSpaceIds.has(entity)) ||
						(id === 'entry' && compassEntryIds.has(entity)))))) ||
		(projects.size > 0 && key === 'upcoming') ||
		(key === 'calendar-tasks' && affectsCalendar(id)) ||
		(key === 'saved-filter' && typeof id === 'number' && positive(id) && projects.has(projectID(id))) ||
		((key === 'board' || key === 'views') &&
			positive(id) &&
			positive(entity) &&
			orderedViews.has(`${id}/${entity}`)) ||
		(regional.has(String(key)) && projects.has(Number(id))) ||
		(projects.size > 0 && (key === 'board' || key === 'views') && typeof id === 'number' && id < 0) ||
		(taskDetails.has(String(key)) && tasks.has(Number(id)))
}
export async function syncActions(session: Session, run: RunResult) {
	if (session.signal.aborted) return
	for (const deletion of verifiedDeletedTasks(run)) {
		session.cache.setQueryData(taskDeletionKey(deletion.project, deletion.task), deletion)
	}
	let noteChanged = false
	let mealChanged = false
	if (!session.guest) {
		for (const entry of receipts(run)) {
			if (entry.kind === 'wellness' && !entry.sleep && entry.logs.some((log) => log.kind !== 'water'))
				mealChanged = true
			if (entry.kind === 'wellness' && entry.change !== 'created') {
				const [log] = entry.logs
				// Only notify mounted editors. Their unsaved text stays local and keeps its original revision.
				session.cache.setQueriesData<WellnessRevision>(
					{ queryKey: wellnessChangeKey(entry.sleep, log.id), exact: true },
					(prior) =>
						prior && (prior.deleted || prior.revision > log.revision)
							? prior
							: { revision: log.revision, deleted: entry.change === 'deleted' },
				)
			}
			if (entry.kind !== 'note') continue
			noteChanged = true
			if (entry.change === 'deleted') {
				session.cache.setQueryData(noteDeletionKey(entry.id), { id: entry.id, revision: entry.revision })
			}
		}
	}
	const predicate = affectedResources(run)
	if (!predicate) return
	await session.cache.cancelQueries({ predicate })
	if (session.signal.aborted) return
	if (noteChanged) notifyNotebook(session)
	if (mealChanged) session.workspaceChanged('wellness')
	await session.cache.invalidateQueries({ predicate })
}

export function wellnessPlan(op: import('@sdk/types.gen').Operation) {
	if (op.external || op.project_ids?.length || !op.tool || !wellnessWrites.has(op.tool)) return
	const sleep = op.tool.endsWith('_sleep')
	const adding = op.tool.startsWith('log_')
	const deleting = op.tool.startsWith('delete_')
	const args = snapshot(op.arguments)
	const prior = snapshot(op.before)
	const next = snapshot(op.after)
	if (!args || !next) return
	const before = prior && !adding ? wellnessLog(prior, sleep) : undefined
	if (
		!adding &&
		(!before ||
			!positive(args.id) ||
			args.id !== prior?.id ||
			!positive(args.expected_revision) ||
			args.expected_revision !== prior.revision)
	)
		return
	const after = deleting ? undefined : wellnessLog(next, sleep, true)
	if (deleting ? next.deleted !== true || next.id !== args.id : !after) return
	if (after && args.kind != null && args.kind !== after.kind) return
	const attachments = wellnessAttachmentIds(args)
	const proposed = wellnessAttachmentIds(next)
	if (
		!attachments ||
		!proposed ||
		attachments.length !== proposed.length ||
		attachments.some((hash, index) => proposed[index] !== hash) ||
		(attachments.length > 0 && (!after || !('photos' in after) || attachments.length > after.photos))
	)
		return
	if (!adding && next.id != null && next.id !== args.id) return
	return { before, after, sleep, deleting }
}

export function deletionPlan(op: import('@sdk/types.gen').Operation) {
	if (op.external || op.tool !== 'delete_bucket') return
	try {
		const before = JSON.parse(op.before ?? ''),
			after = JSON.parse(op.after ?? '')
		if (
			!boardScope(op, before, after) ||
			before.bucket?.id !== after.bucket_id ||
			!positive(after.bucket_id) ||
			!positive(after.destination_bucket_id) ||
			after.tasks_preserved !== true ||
			!Number.isSafeInteger(after.moved_task_count) ||
			after.moved_task_count < 0
		)
			return
		return {
			title: String(before.bucket.title ?? ''),
			to: String(after.destination_title ?? ''),
			count: Number(after.moved_task_count),
			clear: after.clears_default === true || after.clears_done === true,
		}
	} catch {
		return
	}
}
export function imageProposal(op: import('@sdk/types.gen').Operation) {
	if (op.external || !op.tool || !(changes.has(op.tool) || backgrounds.has(op.tool))) return
	try {
		const before = JSON.parse(op.before ?? ''),
			after = JSON.parse(op.after ?? '')
		const drive = op.tool === 'save_chat_image_to_drive'
		const remove = ['clear_project_background', 'remove_task_description_image'].includes(op.tool)
		const onTask = changes.has(op.tool)
		const id = onTask ? before.id : before.project_id
		if (!drive && (!positive(id) || op.project_ids?.length !== 1 || (!onTask && op.project_ids[0] !== id)))
			return
		const name = drive ? 'Drive' : '#' + id + ' · ' + String(before.title ?? before.project_title ?? '')
		let preview = ''
		if (!remove && !onTask && hash(after.content_id) && hash(after.source_id)) {
			const { preview_gif: gif, preview_jpeg: jpeg } = after
			if (
				typeof gif === 'string' &&
				gif.length < 65536 &&
				gif.length % 4 === 0 &&
				gif === gif.trim() &&
				/^R0lGOD(?:dh|lh)[a-zA-Z0-9+/]+={0,2}$/.test(gif)
			)
				preview = 'data:image/gif;base64,' + gif
			else if (typeof jpeg === 'string' && jpeg.length < 65536 && /^\/9j\/[a-zA-Z0-9+/]+={0,2}$/.test(jpeg))
				preview = 'data:image/jpeg;base64,' + jpeg
		}
		return {
			name,
			drive,
			remove,
			preview,
			file: String(after.file_name ?? ''),
			dimensions: positive(after.width) && positive(after.height) ? after.width + ' × ' + after.height : '',
			host: typeof after.host === 'string' ? after.host : '',
			reused: after.reused === true,
		}
	} catch {
		return
	}
}

// Approval summaries use the verified server plan only. Incomplete historical
// data falls back to the full argument inspector. Never render task HTML.
export function assignmentPlan(op: import('@sdk/types.gen').Operation) {
	if (op.external || (op.tool !== 'assign_task' && op.tool !== 'unassign_task')) return
	const before = snapshot(op.before)
	const task = before?.task as Record<string, unknown> | undefined
	const args = snapshot(op.arguments)
	const after = snapshot(op.after)
	if (
		!positive(task?.id) ||
		!positive(task.project_id) ||
		typeof task.title !== 'string' ||
		!op.project_ids?.includes(task.project_id) ||
		typeof before?.username !== 'string' ||
		!before.username ||
		args?.id !== task.id ||
		!positive(args.user_id) ||
		after?.id !== task.id ||
		after.user_id !== args.user_id
	)
		return
	return {
		task: task.id,
		title: task.title,
		username: before.username,
		user: args.user_id,
		remove: op.tool === 'unassign_task',
	}
}

export function grantPlan(op: import('@sdk/types.gen').Operation) {
	if (op.external || !op.tool || !sharingWrites.has(op.tool) || !op.project_ids?.length) return
	try {
		const before = JSON.parse(op.before ?? ''),
			after = JSON.parse(op.after ?? ''),
			args = JSON.parse(op.arguments ?? '')
		const levels = ['none', 'read', 'write', 'admin']
		if (
			!positive(before.project_id) ||
			!positive(before.user_id) ||
			before.user_id !== args.user_id ||
			before.username !== args.username ||
			before.project_id !== args.project_id ||
			!op.project_ids.includes(before.project_id) ||
			before.descendant_count !== op.project_ids.length - 1 ||
			typeof before.username !== 'string' ||
			!levels.includes(before.permission) ||
			!levels.includes(before.effective_permission) ||
			!levels.includes(after.permission) ||
			after.permission !== (op.tool === 'remove_project_share' ? 'none' : (args.permission ?? 'read'))
		)
			return
		return {
			project: String(before.project_title ?? ''),
			projectId: Number(before.project_id),
			count: Number(before.descendant_count),
			user: String(before.username),
			name: String(before.name ?? ''),
			userId: Number(before.user_id),
			prior: String(before.permission),
			effective: String(before.effective_permission),
			desired: String(after.permission),
			notify: after.may_notify === true,
		}
	} catch {
		return
	}
}
type Patch = {
	id: number
	title: string
	project: string
	target?: string
	changes: { field: string; before: string; after: string }[]
}
function excerpt(value: unknown) {
	if (value == null) return '—'
	const text = typeof value === 'string' ? value : JSON.stringify(value)
	return text.length > 140 ? text.slice(0, 137) + '…' : text
}
export function taskPlan(op: import('@sdk/types.gen').Operation) {
	if (
		op.external ||
		!op.tool ||
		!['update_task', 'bulk_update_tasks', 'delete_task'].includes(op.tool) ||
		!op.project_ids?.length
	)
		return
	try {
		const before = JSON.parse(op.before ?? ''),
			args = JSON.parse(op.arguments ?? '')
		if (!Array.isArray(before) || !before.length || before.length > 25) return
		const { id, ...fields } = args
		const updates = op.tool === 'bulk_update_tasks' ? args.updates : [{ id, changes: fields }]
		if (!Array.isArray(updates) || updates.length !== before.length) return
		const rows: Patch[] = []
		for (const entry of updates) {
			const prior = before.find((t) => t.id === entry.id)
			if (
				!prior ||
				!positive(entry.id) ||
				typeof prior.title !== 'string' ||
				!op.project_ids.includes(prior.project_id) ||
				rows.some((r) => r.id === entry.id)
			)
				return
			const to = entry.changes.project_id
			if (
				to != null &&
				(!positive(to) || !op.project_ids.includes(to) || typeof prior.destination_title !== 'string')
			)
				return
			rows.push({
				id: entry.id,
				title: prior.title,
				project: String(prior.project_title ?? '#' + prior.project_id),
				target: to && to !== prior.project_id ? String(prior.destination_title) : undefined,
				changes: Object.keys(entry.changes)
					.filter((k) => k !== 'project_id')
					.map((field) => ({ field, before: excerpt(prior[field]), after: excerpt(entry.changes[field]) })),
			})
		}
		return { rows, remove: op.tool === 'delete_task', move: rows.some((r) => r.target) }
	} catch {
		return
	}
}
