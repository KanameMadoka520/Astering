import { rememberRemovedViews, syncSnapshots } from './refresh'
import * as sdk from '@sdk/sdk.gen'
import type { Project, ProjectVersionIdMap } from '@sdk/types.gen'
import { guard, invalidateDrive } from '../drive/service'
import { positive } from '../drive/model'
import { Failure, type Session } from '../core/session'
import {
	snapshot,
	review,
	receipt,
	validName,
	validEntity,
	type Scope,
	type Entity,
	type Kind,
	type Plan,
	type Snapshot,
} from './model'
import { faultText } from './labels'
const defaults = {
	retry: false,
	staleTime: 0,
	gcTime: 0,
	refetchOnWindowFocus: false,
	refetchOnReconnect: false,
} as const
const prefix = 'project-versions'
type Request = { signal: AbortSignal }
function assertPath(row: { project_id?: number; version_id?: number }, scope: Scope) {
	if (
		!positive(scope.project) ||
		!positive(scope.version) ||
		row.project_id !== scope.project ||
		row.version_id !== scope.version
	)
		throw new Failure(404)
}
export function archive(s: Session, project: number, page: number) {
	return {
		...defaults,
		queryKey: [prefix, project, 'list', page],
		refetchOnWindowFocus: 'always' as const,
		queryFn: async ({ signal }: Request) => {
			const { data } = await sdk.projectVersionsList({
				client: s.client,
				path: { project },
				query: { page, per_page: 24 },
				signal,
			})
			guard(s, signal)
			return {
				items: (data.items ?? []).map((row) => snapshot(row, project)),
				total: data.total ?? 0,
				pages: Math.max(data.total_pages ?? 1, 1),
			}
		},
	}
}
export function scheduled(s: Session, project: number) {
	return {
		...defaults,
		queryKey: [prefix, project, 'daily'],
		queryFn: async ({ signal }: Request) => {
			const { data } = await sdk.projectVersionScheduleRead({ client: s.client, path: { project }, signal })
			guard(s, signal)
			if (typeof data.enabled !== 'boolean' || !data.time_zone) throw new Failure(500)
			return data
		},
	}
}
export async function schedule(s: Session, project: number, enabled: boolean) {
	const { data } = await sdk.projectVersionScheduleUpdate({
		client: s.client,
		path: { project },
		body: { enabled },
		signal: s.signal,
	})
	s.check()
	if (data.enabled !== enabled) throw new Failure(500)
	s.cache.setQueryData([prefix, project, 'daily'], data)
}
export function selected(s: Session, path: Scope) {
	return {
		...defaults,
		queryKey: [prefix, path.project, path.version, 'summary'],
		refetchOnWindowFocus: 'always' as const,
		queryFn: async ({ signal }: Request) => {
			const { data } = await sdk.projectVersionsRead({ client: s.client, path, signal })
			guard(s, signal)
			return snapshot(data, path.project, path.version)
		},
	}
}
export function impact(s: Session, path: Scope, page: number, enabled: boolean) {
	return {
		...defaults,
		queryKey: [prefix, path.project, path.version, 'plan', page],
		enabled,
		queryFn: async ({ signal }: Request) => {
			const { data } = await sdk.projectVersionsPreview({
				client: s.client,
				path,
				query: { page, per_page: 50 },
				signal,
			})
			guard(s, signal)
			return review(data, path)
		},
	}
}
export function index(s: Session, path: Scope, page: number, kind: Kind, enabled: boolean) {
	return {
		...defaults,
		queryKey: [prefix, path.project, path.version, 'index', kind, page],
		enabled,
		queryFn: async ({ signal }: Request) => {
			const { data } = await sdk.projectVersionEntitiesList({
				client: s.client,
				path,
				query: { page, kind, per_page: 50 },
				signal,
			})
			guard(s, signal)
			if (data.items?.some((row) => !validEntity(row.kind, row.entity_id))) throw new Failure(500)
			return data
		},
	}
}
export function entity(s: Session, path: Entity) {
	return {
		...defaults,
		queryKey: [prefix, path.project, path.version, 'item', path.kind, path.entity],
		queryFn: async ({ signal }: Request) => {
			const { data } = await sdk.projectVersionEntityRead({ client: s.client, path, signal })
			guard(s, signal)
			assertPath(data, path)
			if (data.kind !== path.kind || data.entity_id !== path.entity) throw new Failure(404)
			return data
		},
	}
}
export async function file(s: Session, scope: Scope, file: number, signal: AbortSignal) {
	if (!positive(file)) throw new Failure(400)
	const { data } = await sdk.projectVersionFileRead({
		client: s.client,
		path: { project: scope.project, version: scope.version, file },
		signal,
		parseAs: 'blob',
	})
	guard(s, signal)
	if (!(data instanceof Blob)) throw new Failure(500)
	return data
}
async function refresh(s: Session, p: number) {
	s.check()
	await Promise.all([s.cache.invalidateQueries({ queryKey: [prefix, p, 'list'] }), invalidateDrive(s)])
}
export async function save(s: Session, project: number, name: string, request_id: string) {
	if (!validName(name) || !request_id) throw new Failure(400)
	const { data } = await sdk.projectVersionsCreate({
		client: s.client,
		path: { project },
		body: { name: name.trim(), request_id },
		signal: s.signal,
	})
	s.check()
	const result = snapshot(data, project)
	if (result.kind !== 'manual' || result.name !== name.trim()) throw new Failure(500)
	await refresh(s, project)
	return result
}
export async function remove(s: Session, path: Scope, version: Snapshot, confirm_name: string) {
	if (
		!confirm_name ||
		confirm_name !== version.name ||
		version.project_id !== path.project ||
		version.id !== path.version
	)
		throw new Failure(400)
	await sdk.projectVersionsDelete({ client: s.client, path, body: { confirm_name }, signal: s.signal })
	await refresh(s, path.project)
}

async function recordRemovedViews(s: Session, path: Scope, mapping?: ProjectVersionIdMap['views']) {
	const mapped = Object.values(mapping ?? {})
	if (!mapping || !mapped.every(positive)) return
	const kept = new Set(mapped)
	const project = s.cache.getQueryData<Project[]>(['projects'])?.find((p) => p.id === path.project)
	const candidates = new Set(
		project?.views?.flatMap((view) => (positive(view.id) && !kept.has(view.id) ? [view.id] : [])),
	)
	if (!candidates.size) return
	const removed = new Set<number>()
	let pages = 1
	for (let page = 1; page <= pages && candidates.size; page++) {
		const { data } = await sdk.projectVersionEntitiesList({
			client: s.client,
			path,
			query: { kind: 'view', page, per_page: 100 },
			signal: s.signal,
		})
		s.check()
		for (const view of data.items ?? []) {
			const id = Number(view.entity_id)
			if (view.kind === 'view' && candidates.delete(id)) removed.add(id)
		}
		pages = data.total_pages ?? 1
	}
	rememberRemovedViews(s, path.project, removed)
}

export async function restore(s: Session, path: Scope, plan: Plan, request_id: string) {
	if (
		!request_id ||
		!plan.can_restore ||
		plan.target_version_id !== path.version ||
		plan.project_id !== path.project ||
		!plan.current_hash ||
		!plan.plan_hash ||
		!plan.changes.total ||
		plan.conflicts?.length
	)
		throw new Failure(409)
	const { data } = await sdk.projectVersionsRestore({
		client: s.client,
		path,
		body: { request_id, expected_current_hash: plan.current_hash, plan_hash: plan.plan_hash },
		signal: s.signal,
	})
	s.check()
	const result = receipt(data, path)
	await Promise.all([
		recordRemovedViews(s, { ...path, version: result.before }, data.id_map?.views).catch(() => undefined),
		syncSnapshots(s, [
			{
				project: path.project,
				version: result.after,
				name: data.version?.name ?? '',
				before: result.before,
				tasks: result.tasks,
			},
		]),
	])
	s.check()
	return result
}
export function errorText(error: unknown, zh: boolean) {
	if (error instanceof Failure) {
		if (error.status === 401 || error.status === 403)
			return zh ? '访问权限已变更，请刷新后核对。' : 'Access changed. Refresh to check your permissions.'
		const specific = faultText(error.detail, zh)
		if (specific) return specific
		if (error.status === 404)
			return zh ? '未找到这个保存点或原文件。' : 'Snapshot or original file unavailable.'
		if (error.status === 409)
			return zh
				? '项目或权限有变化，请重新预览。'
				: 'The project or permissions changed. Review the latest preview.'
		if (error.status === 422 || error.status === 400)
			return zh ? '请检查请求中的名称和确认内容。' : 'Check the name and confirmation.'
	}
	return zh
		? '无法核实服务器响应，请检查网络后重试。'
		: 'Could not verify the response. Check your connection.'
}
