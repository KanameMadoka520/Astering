import type {
	Project,
	ProjectVersionEntitiesListData,
	ProjectVersionEntityReadData,
	ProjectVersionSummary,
	ProjectVersionPreview,
	ProjectVersionRestoreResult,
} from '@sdk/types.gen'
import type { Session } from '../core/session'
import type { Navigation } from '../core/navigation.svelte'
import type { Lang } from '../board/types'
import { activity, digest } from './receipts'
import { positive } from '../drive/model'
export type Context = { session: Session; nav: Navigation; lang: Lang; project: Project }
export type Scope = { project: number; version: number }
export type Entity = ProjectVersionEntityReadData['path']
export type Kind = NonNullable<NonNullable<ProjectVersionEntitiesListData['query']>['kind']>
export const kinds: Kind[] = [
	'',
	'project',
	'task',
	'view',
	'bucket',
	'position',
	'announcement',
	'attachment',
	'relation',
	'routine',
	'label',
	'assignee',
	'reminder',
]
export type Route = { page: number; version: number; content: boolean; kind: Kind; sheet: number }
const base: Route = { page: 1, version: 0, content: false, kind: '', sheet: 1 }
function natural(s: string | null, fallback: number) {
	return s && /^[1-9]\d*$/.test(s) && Number.isSafeInteger(Number(s)) ? Number(s) : fallback
}
export function readURL(url: URL): Route {
	const params = url.searchParams
	const page = natural(params.get('page'), 1)
	const version = natural(params.get('version'), 0)
	if (!version) return { ...base, page }
	const content = params.get('section') === 'content'
	const kind = params.get('kind') as Kind
	return {
		page,
		version,
		content,
		kind: content && kinds.includes(kind) ? kind : '',
		sheet: natural(params.get('sheet'), 1),
	}
}
export function address(project: number, params: Partial<Route> = {}) {
	const q = new URLSearchParams()
	if (params.page && params.page > 1) q.set('page', String(params.page))
	if (params.version) {
		q.set('version', String(params.version))
		if (params.content) {
			q.set('section', 'content')
			if (params.kind) q.set('kind', params.kind)
		}
		if (params.sheet && params.sheet > 1) q.set('sheet', String(params.sheet))
	}
	return '/projects/' + project + '/versions' + (q.size ? '?' + q : '')
}
export function validName(name: string) {
	return !!name.trim() && [...name.trim()].length <= 160 && !name.includes('\0')
}
export function validEntity(kind: string | undefined, id: string | undefined): kind is Entity['kind'] {
	return !!kind && kinds.includes(kind as Kind) && !!id && id !== '.' && id !== '..' && !/[\/\\?#\0]/.test(id)
}
export function snapshot(row: ProjectVersionSummary, p: number, id?: number) {
	if (
		row.project_id !== p ||
		!positive(row.id) ||
		(id !== undefined && row.id !== id) ||
		!row.name ||
		!digest(row.content_hash) ||
		!positive(row.sequence)
	)
		throw new Error('Invalid snapshot metadata')
	return { ...row, id: row.id, name: row.name, content_hash: row.content_hash, sequence: row.sequence }
}
export type Snapshot = ReturnType<typeof snapshot>
function count(n: unknown) {
	return typeof n === 'number' && Number.isSafeInteger(n) && n >= 0
}
export function review(plan: ProjectVersionPreview, path: Scope) {
	const { changes, preserved, summary, current_hash, plan_hash, target_hash } = plan
	if (
		!positive(path.project) ||
		!positive(path.version) ||
		path.project !== plan.project_id ||
		path.version !== plan.target_version_id ||
		!digest(current_hash) ||
		!digest(plan_hash) ||
		!digest(target_hash) ||
		typeof plan.can_restore !== 'boolean' ||
		!changes ||
		!count(changes.total) ||
		!summary ||
		!preserved ||
		preserved.permissions !== true ||
		![preserved.checkins, preserved.comments, preserved.progress, preserved.time_entries].every(count) ||
		changes.items?.some(
			(row) =>
				!validEntity(row.kind, row.entity_id) ||
				!row.operation ||
				!['add', 'update', 'remove'].includes(row.operation),
		)
	)
		throw new Error('Invalid restore plan')
	return { ...plan, changes, preserved, summary, current_hash, plan_hash, target_hash }
}
export type Plan = ReturnType<typeof review>
export function eligible(p: Project, target: Snapshot, plan?: Plan) {
	return (
		!!plan &&
		p.id === target.project_id &&
		p.max_permission === 2 &&
		!p.is_archived &&
		plan.project_id === p.id &&
		plan.target_version_id === target.id &&
		plan.target_hash === target.content_hash &&
		plan.can_restore === true &&
		!plan.conflicts?.length &&
		(plan.changes.total ?? 0) > 0
	)
}
export function receipt(result: ProjectVersionRestoreResult, scope: Scope) {
	if (
		result.verified !== true ||
		result.project_id !== scope.project ||
		result.restored_from_version_id !== scope.version ||
		!positive(result.before_version_id) ||
		!result.version ||
		result.version.kind !== 'restored' ||
		!digest(result.current_hash) ||
		result.current_hash !== result.version.content_hash ||
		result.version.id === result.before_version_id
	)
		throw new Error('Unconfirmed restore')
	const tasks = activity(result.changed_task_ids, result.removed_task_ids)
	if (!tasks || result.before_version_id === scope.version || result.version.id === scope.version)
		throw new Error('Unconfirmed scope')
	return { before: result.before_version_id, after: snapshot(result.version, scope.project).id, tasks }
}
export function fileRef(raw: string, scope: Scope, origin: string) {
	try {
		const u = new URL(raw, origin)
		if (u.origin !== origin || u.password || u.username || u.search || u.hash) return
		const path = '/api/v2/projects/' + scope.project + '/versions/' + scope.version + '/files/'
		if (!u.pathname.startsWith(path)) return
		return natural(u.pathname.slice(path.length), 0) || undefined
	} catch {
		return
	}
}
export type Intent =
	| { mode: 'save' }
	| { mode: 'delete'; snapshot: Snapshot }
	| { mode: 'restore'; snapshot: Snapshot; plan: Plan }
export type Outcome =
	{ mode: 'save'; id: number } | { mode: 'delete' } | { mode: 'restore'; before: number; after: number }
