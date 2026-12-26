import type { RunResult } from '@sdk/types.gen'
import type { Session } from '../core/session'
const changes = new Set([
	'insert_chat_image',
	'update_task_description_image',
	'remove_task_description_image',
])
const positive = (n: unknown): n is number => typeof n === 'number' && Number.isSafeInteger(n) && n > 0
const hash = (h: unknown): h is string => typeof h === 'string' && /^[a-f0-9]{64}$/.test(h)
type ImageChange = { task: number; project: number; label: string; tool: string }
type Reply = { question: string; answer: string }
export function evidence(run: RunResult) {
	const questions: Reply[] = []
	const images: ImageChange[] = []
	// Only local, verified receipts can produce navigation and cache updates.
	const trusted = new Map<string, Set<number>>()
	for (const op of run.operations ?? []) {
		if (
			!op.external &&
			op.tool &&
			changes.has(op.tool) &&
			op.verified &&
			op.status === 'succeeded' &&
			op.project_ids?.length === 1
		) {
			const key = op.tool + ' ' + op.arguments
			const projects = trusted.get(key) ?? new Set<number>()
			projects.add(op.project_ids[0])
			trusted.set(key, projects)
		}
	}
	for (const action of run.actions ?? []) {
		const tool = action.tool
		if (!tool || !action.success || (!changes.has(tool) && tool !== 'ask_user')) continue
		try {
			const args = JSON.parse(action.arguments ?? '')
			const result = JSON.parse(action.result ?? '')
			if (tool === 'ask_user') {
				if (typeof args.question === 'string' && typeof result.answer === 'string')
					questions.push({ question: args.question, answer: result.answer })
			} else if (
				positive(result.id) &&
				result.id === args.id &&
				positive(result.project_id) &&
				trusted.get(tool + ' ' + action.arguments)?.has(result.project_id) &&
				hash(result.description_version) &&
				result.verified === true &&
				result.preserved_original === true
			) {
				images.push({
					tool,
					task: result.id,
					project: result.project_id,
					label: typeof result.title === 'string' && result.title ? result.title : '#' + result.id,
				})
			}
		} catch {
			/* Old or incomplete audit entries remain visible in the execution log. */
		}
	}
	return { questions, images }
}
const boardWrites = new Set([
	'create_task',
	'update_task',
	'create_bucket',
	'update_bucket',
	'delete_bucket',
	'move_task_to_bucket',
	'set_view_buckets',
	'set_task_repeat_bucket',
	'reorder_view_tasks',
])
const regional = new Set(['board', 'columns', 'views', 'project-versions'])
// Cache invalidation only. Regardless of model prose and tool payloads, the
// server re-establishes the caller's access to every piece of freshly read data.
export function affectedResources(run: RunResult) {
	const { images } = evidence(run)
	const projects = new Set(images.map((i) => i.project)),
		tasks = new Set(images.map((i) => i.task))
	let linked = false,
		metadata = false
	for (const op of run.operations ?? []) {
		if (op.external || !op.tool || op.status !== 'succeeded' || !op.verified) continue
		if (backgrounds.has(op.tool)) linked = true
		if (!boardWrites.has(op.tool) || op.project_ids?.length !== 1 || !positive(op.project_ids[0])) continue
		projects.add(op.project_ids[0])
		if (op.tool === 'set_view_buckets' || op.tool === 'delete_bucket') metadata = true
		try {
			const fields = JSON.parse(op.arguments ?? '')
			for (const id of [
				fields.id,
				fields.task_id,
				...(Array.isArray(fields.task_ids) ? fields.task_ids : []),
			])
				if (positive(id)) tasks.add(id)
		} catch {
			/* Refresh project-level data when older records contain no arguments. */
		}
	}
	if (!images.length && !linked && !projects.size) return
	return ({ queryKey: [key, id] }: { queryKey: readonly unknown[] }) =>
		((linked || metadata) && key === 'projects') ||
		((linked || images.length > 0) && key === 'drive') ||
		key === 'storage' ||
		(projects.size > 0 && (key === 'upcoming' || key === 'calendar-tasks')) ||
		(regional.has(String(key)) && projects.has(Number(id))) ||
		((key === 'task' || key === 'attachments') && tasks.has(Number(id)))
}
export async function syncActions(session: Session, run: RunResult) {
	const predicate = affectedResources(run)
	if (!predicate || session.signal.aborted) return
	await session.cache.cancelQueries({ predicate })
	if (!session.signal.aborted) await session.cache.invalidateQueries({ predicate })
}

export function deletionPlan(op: import('@sdk/types.gen').Operation) {
	if (op.external || op.tool !== 'delete_bucket' || op.project_ids?.length !== 1) return
	try {
		const before = JSON.parse(op.before ?? ''),
			after = JSON.parse(op.after ?? '')
		if (
			before.project_id !== op.project_ids[0] ||
			before.project_id !== after.project_id ||
			before.view_id !== after.view_id ||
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
const backgrounds = new Set([
	'save_chat_image_to_drive',
	'set_project_background',
	'clear_project_background',
])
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
		const preview =
			!remove &&
			!onTask &&
			hash(after.content_id) &&
			hash(after.source_id) &&
			typeof after.preview_jpeg === 'string' &&
			after.preview_jpeg.length < 65536 &&
			/^\/9j\/[a-zA-Z0-9+/]+={0,2}$/.test(after.preview_jpeg)
				? 'data:image/jpeg;base64,' + after.preview_jpeg
				: ''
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
