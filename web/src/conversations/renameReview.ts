import type { Operation } from '@sdk/types.gen'

// Collapse the technical inspector only for one complete, unambiguous change.
// Other operations retain their full review, including external tools and
// incomplete plans from older clients.
export function renameReview(op: Operation) {
	if (op.external || op.tool !== 'update_task' || op.project_ids?.length !== 1) return
	try {
		const previous = JSON.parse(op.before ?? '')
		if (!Array.isArray(previous) || previous.length !== 1) return
		const from = previous[0]
		const args = JSON.parse(op.arguments ?? '')
		const after = JSON.parse(op.after ?? '')
		if (
			!Number.isSafeInteger(from.id) ||
			from.id < 1 ||
			!Number.isSafeInteger(from.project_id) ||
			from.project_id < 1 ||
			from.project_id !== op.project_ids[0] ||
			from.target_project_id != null ||
			![args, after].every(
				(x) => x.id === from.id && Object.keys(x).length === 2 && x.title === args.title,
			) ||
			![from.title, from.project_title, args.title].every(
				(x) => typeof x === 'string' && x.trim() && x.length <= 280,
			) ||
			args.title === from.title
		)
			return
		return {
			id: Number(from.id),
			project: String(from.project_title),
			before: String(from.title),
			after: String(args.title),
		}
	} catch {
		return
	}
}
