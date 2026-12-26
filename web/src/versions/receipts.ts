import type { Action, Operation, RunResult } from '@sdk/types.gen'
import { positive } from '../drive/model'
type ObjectValue = Record<string, unknown>
const record = (v: unknown): v is ObjectValue => !!v && typeof v === 'object' && !Array.isArray(v)
export const digest = (v: unknown): v is string => typeof v === 'string' && /^[0-9a-f]{64}$/.test(v)
function ids(value: unknown) {
	if (!Array.isArray(value) || !value.every(positive)) return
	return new Set<number>(value)
}
export function activity(changed: unknown, removed: unknown) {
	const active = ids(changed),
		off = ids(removed)
	if (!active || !off) return
	for (const n of off) if (active.has(n)) return
	return { active, removed: off }
}
export type VersionReceipt = {
	project: number
	version: number
	name: string
	before?: number
	tasks?: NonNullable<ReturnType<typeof activity>>
}
const tools = new Set(['save_project_version', 'restore_project_version'])
export function parseReceipt(action: Action, operation?: Operation): VersionReceipt | undefined {
	if (
		action.success !== true ||
		!tools.has(action.tool ?? '') ||
		(operation &&
			(operation.external ||
				operation.tool !== action.tool ||
				operation.status !== 'succeeded' ||
				operation.verified === false))
	)
		return
	try {
		const args: unknown = JSON.parse(action.arguments ?? ''),
			data: unknown = JSON.parse(action.result ?? '')
		if (
			!record(args) ||
			!record(data) ||
			data.success === false ||
			data.executed === false ||
			data.uncertain === true ||
			data.isError === true ||
			data.code ||
			data.error
		)
			return
		const project = args.project_id
		if (
			!positive(project) ||
			data.project_id !== project ||
			(operation?.project_ids?.length && !operation.project_ids.includes(project))
		)
			return
		const saved = action.tool === 'save_project_version'
		const snapshot = saved ? data : data.version
		if (!record(snapshot) || snapshot.project_id !== project || !positive(snapshot.id)) return
		const summary = {
			project,
			version: snapshot.id,
			name: typeof snapshot.name === 'string' && snapshot.name ? snapshot.name : '#' + snapshot.id,
		}
		if (saved) return summary
		if (
			!positive(args.version_id) ||
			data.restored_from_version_id !== args.version_id ||
			data.verified !== true ||
			!positive(data.before_version_id) ||
			snapshot.id === data.before_version_id ||
			snapshot.id === args.version_id ||
			data.before_version_id === args.version_id ||
			!digest(data.current_hash) ||
			(snapshot.content_hash !== undefined && snapshot.content_hash !== data.current_hash)
		)
			return
		const tasks = activity(data.changed_task_ids, data.removed_task_ids)
		if (tasks) return { ...summary, before: data.before_version_id, tasks }
	} catch {
		return
	}
}
export function receipts(run: RunResult) {
	const result: VersionReceipt[] = []
	const ops = (run.operations ?? []).filter((op) => tools.has(op.tool ?? ''))
	for (const action of run.actions ?? []) {
		if (!tools.has(action.tool ?? '')) continue
		let op: Operation | undefined
		if (ops.length) {
			const index = ops.findIndex((o) => o.tool === action.tool && o.arguments === action.arguments)
			if (index >= 0) [op] = ops.splice(index, 1)
			else if (ops.length === 1 && !ops[0].arguments) op = ops.pop()
			else continue
		} else if (run.operations?.some((o) => tools.has(o.tool ?? ''))) continue
		const row = parseReceipt(action, op)
		if (row) result.push(row)
	}
	return result
}

// Validate the structured pre-execution snapshot independently from the editable
// arguments. Changing a proposal must obtain a fresh server preview to approve.
function counts(value: unknown, keys: string[]) {
	if (!record(value)) return
	const values = keys.map((k) => value[k])
	if (values.every((n): n is number => Number.isSafeInteger(n) && Number(n) >= 0)) return values
}
export function proposal(operation: Operation) {
	if (
		operation.external ||
		!tools.has(operation.tool ?? '') ||
		(operation.status && operation.status !== 'prepared')
	)
		return
	try {
		const args: unknown = JSON.parse(operation.arguments ?? ''),
			previous: unknown = JSON.parse(operation.before ?? '')
		if (!record(args) || !positive(args.project_id) || !Array.isArray(previous) || previous.length !== 1)
			return
		const p = previous[0]
		if (
			!record(p) ||
			p.project_id !== args.project_id ||
			(operation.project_ids?.length && !operation.project_ids.includes(args.project_id))
		)
			return
		const restoring = operation.tool === 'restore_project_version'
		const version = restoring && positive(args.version_id) ? args.version_id : undefined
		if (restoring && !version) return
		const name = restoring ? p.version_name : args.name
		if (!restoring && (!name || typeof name !== 'string')) return
		return {
			project: args.project_id,
			title: typeof p.title === 'string' ? p.title : '',
			name: typeof name === 'string' ? name : '',
			version,
			sequence: positive(p.target_sequence) ? p.target_sequence : undefined,
			effects: restoring ? counts(p.summary, ['added_tasks', 'updated_tasks', 'removed_tasks']) : undefined,
			preserved:
				restoring && record(p.preserved) && p.preserved.permissions === true
					? counts(p.preserved, ['comments', 'checkins', 'progress', 'time_entries'])
					: undefined,
		}
	} catch {
		return
	}
}
