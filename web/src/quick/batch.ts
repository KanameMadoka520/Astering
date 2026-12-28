import type { Project, Task } from '@sdk/types.gen'
import type { Relation } from '../board/types'
import { apply, Ineligible, plan, target } from './plan'
import type { Action, Directory, Options, Ready, Receipt } from './plan'
import type { Plan } from './parse'
import type { service } from './service'

type Group = { ready: Ready; indices: number[] }
export type RelationTarget = { task: Task & { id: number }; kind: Relation }
export type Batch = {
	groups: Group[]
	parents: Plan['parents']
	relation?: RelationTarget
}
export type Recovery = {
	receipts: Map<number, Receipt>
	rejected: Set<number>
	unknown: Set<number>
	relations: Set<number>
	linked: Set<number>
}
export const recovery = (): Recovery => ({
	receipts: new Map(),
	rejected: new Set(),
	unknown: new Set(),
	relations: new Set(),
	linked: new Set(),
})
const inverse: Record<Relation, Relation> = {
	subtask: 'parenttask',
	parenttask: 'subtask',
	related: 'related',
	blocked: 'blocking',
	blocking: 'blocked',
	duplicateof: 'duplicates',
	duplicates: 'duplicateof',
	precedes: 'follows',
	follows: 'precedes',
	copiedfrom: 'copiedto',
	copiedto: 'copiedfrom',
}

export async function planBatch(
	source: Project,
	parsed: Plan,
	directory: Directory,
	relation?: RelationTarget,
): Promise<Batch> {
	if (parsed.rows.length > 100) throw new Ineligible('count')
	for (const row of parsed.rows) if (row.issue) throw new Ineligible(row.issue, row.source)
	const projects = parsed.rows.some((r) => r.project) ? await directory.projects() : []
	const buckets = new Map<number, number[]>()
	for (const [i, row] of parsed.rows.entries()) {
		const project = target(source, row.project, projects).id
		const items = buckets.get(project) ?? []
		buckets.set(project, [...items, i])
	}
	const groups: Group[] = []
	for (const indices of buckets.values()) {
		const lookup = { ...directory, projects: async () => projects }
		const ready = await plan(
			source,
			indices.map((i) => parsed.rows[i]),
			lookup,
		)
		groups.push({ ready, indices })
	}
	return { groups, relation, parents: parsed.parents }
}

export function created(batch: Batch, result: Recovery) {
	const entries = new Map<number, Task>()
	for (const { ready, indices } of batch.groups) {
		const receipt = result.receipts.get(ready.target.id)
		receipt?.tasks.forEach((task, i) => entries.set(indices[i], task))
	}
	return entries
}

export function missing(result: Recovery): Action[] {
	return [...result.receipts.values()].flatMap((receipt) => receipt.missing)
}

export async function saveBatch(
	batch: Batch,
	previous: Recovery,
	api: ReturnType<typeof service>,
	options: Options,
	update: (state: Recovery) => void,
	check: () => void,
) {
	const result: Recovery = {
		receipts: new Map(previous.receipts),
		rejected: new Set(previous.rejected),
		unknown: new Set(previous.unknown),
		relations: new Set(previous.relations),
		linked: new Set(previous.linked),
	}
	const publish = () =>
		update({
			receipts: new Map(result.receipts),
			rejected: new Set(result.rejected),
			unknown: new Set(result.unknown),
			relations: new Set(result.relations),
			linked: new Set(result.linked),
		})
	for (const { ready } of batch.groups) {
		const id = ready.target.id
		if (result.unknown.has(id) || result.receipts.has(id)) continue
		check()
		try {
			result.receipts.set(id, await api.create(ready, options))
			result.rejected.delete(id)
		} catch (error) {
			api.bindings.check()
			const code = typeof error === 'object' && error && 'status' in error ? Number(error.status) : 0
			if (error instanceof Ineligible || (code >= 400 && code < 500 && code !== 408)) result.rejected.add(id)
			else {
				result.unknown.add(id)
				result.rejected.delete(id)
			}
		}
		publish()
	}
	for (const { ready } of batch.groups) {
		const id = ready.target.id
		const receipt = result.receipts.get(id)
		if (receipt?.missing.length) {
			check()
			result.receipts.set(id, await apply(ready, receipt, previous.receipts.has(id), api.bindings, () => {}))
			publish()
		}
	}
	const entries = created(batch, result)
	async function attach(row: number, anchor: Task | undefined, kind: Relation) {
		if (result.linked.has(row)) return
		const item = entries.get(row)
		if (!item?.id || !anchor?.id) return
		check()
		result.relations.add(row)
		try {
			const stored = previous.relations.has(row) ? await api.bindings.read(item.id) : item
			if (stored.project_id !== item.project_id || stored.id !== item.id) throw new Ineligible('changed')
			if (!stored.related_tasks?.[kind]?.some((task) => task.id === anchor.id))
				await api.relate(item, anchor, kind)
			result.linked.add(row)
			result.relations.delete(row)
		} catch {
			api.bindings.check()
		}
		publish()
	}
	if (batch.relation) {
		await attach(0, batch.relation.task, inverse[batch.relation.kind])
	} else {
		for (const [row, parent] of batch.parents ?? []) await attach(row, entries.get(parent), 'parenttask')
	}
}
