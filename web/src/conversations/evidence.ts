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
export async function syncImages(session: Session, run: RunResult) {
	const { images } = evidence(run)
	if (!images.length || session.signal.aborted) return
	const projects = new Set(images.map((v) => v.project))
	const tasks = new Set(images.map((v) => v.task))
	const predicate = ({ queryKey: [key, id] }: { queryKey: readonly unknown[] }) =>
		key === 'drive' ||
		key === 'storage' ||
		key === 'upcoming' ||
		key === 'calendar-tasks' ||
		(key === 'board' && projects.has(Number(id))) ||
		((key === 'task' || key === 'attachments') && tasks.has(Number(id)))
	await session.cache.cancelQueries({ predicate })
	if (!session.signal.aborted) await session.cache.invalidateQueries({ predicate })
}
