import type { Bucket, BucketsWithTasksBodyBody, Task } from '@sdk/types.gen'

export const boardHeaders = { 'X-Astering-Board': 'shared-descriptions-v1' } as const

type BoardPage = BucketsWithTasksBodyBody & { shared_relation_descriptions?: boolean }

function indexPage(lanes: Bucket[]) {
	const cards = new Map<number, Task>()
	for (const lane of lanes) {
		for (const card of lane.tasks ?? []) {
			// A filtered view may show one task in several lanes.
			if (!card.id || !Number.isSafeInteger(card.id)) continue
			const seen = cards.get(card.id)
			if (seen && (seen.project_id !== card.project_id || seen.description !== card.description))
				throw new TypeError('Ambiguous board task')
			cards.set(card.id, card)
		}
	}
	return cards
}

// Decode before merging any cached pages or picking a single lane. The
// response owns the rows. Only the immutable text is shared between them.
export function readBoardPage(data: BoardPage): Bucket[] {
	const lanes = data.items ?? []
	if (data.shared_relation_descriptions !== true) return lanes
	let cards: Map<number, Task> | undefined
	for (const lane of lanes) {
		for (const card of lane.tasks ?? []) {
			if (!card.related_tasks) continue
			for (const group of Object.values(card.related_tasks)) {
				for (const related of group ?? []) {
					if (Object.hasOwn(related, 'description')) continue
					cards ??= indexPage(lanes)
					const source = related.id && cards.get(related.id)
					if (
						!source ||
						!Number.isSafeInteger(source.project_id) ||
						source.project_id !== related.project_id ||
						typeof source.description !== 'string'
					)
						throw new TypeError('Missing board relation description')
					related.description = source.description
				}
			}
		}
	}
	return lanes
}
