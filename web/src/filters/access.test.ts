import { describe, it, expect, vi } from 'vitest'
import { QueryClient } from '@tanstack/svelte-query'
import type { BoardProps, Project } from '../board/types'
import { canUpdate, blockedMove, ownsColumns, writable } from '../board/cards'
import { ownsFilter, refreshTaskLists, scopeFor } from './access'

const projects: Project[] = [
	{ id: 4, max_permission: 1 },
	{ id: 5, max_permission: 2 },
	{ id: 6, max_permission: 0 },
	{ id: 7, max_permission: 2, is_archived: true },
	{ id: -13, max_permission: 2 },
]
const filter = { id: 12, owner: { id: 99 } }
const props: BoardProps = {
	project: { id: -13, max_permission: 0 },
	userId: 99,
	lang: 'en',
	selection: null,
	view: { bucket_configuration_mode: 'manual', done_bucket_id: 51 },
	buckets: [],
	onselect: vi.fn(),
	oncreate: vi.fn(),
	onupdate: vi.fn(),
	onmove: vi.fn(),
	scope: scopeFor(-13, 99, projects, filter),
}
describe('saved board authority', () => {
	it('distinguishes ownership of the column from write permission on the source task', () => {
		expect(ownsColumns(props)).toBe(true)
		expect(writable(props)).toBe(false)
		expect(writable({ ...props, project: { ...props.project, max_permission: 2 } })).toBe(false)
		for (const id of [4, 5]) expect(blockedMove(props, { project_id: id }, 32, { id: 34 })).toBeNull()
		for (const id of [6, 7, 9, 0, -13]) {
			expect(canUpdate(props, { project_id: id })).toBe(false)
			expect(blockedMove(props, { project_id: id }, 32, { id: 34 })).toBe('forbidden')
		}
	})
	it('rejects stale grants and mismatched or unverified filter identities', () => {
		for (const id of [-14, -1, 0, 13]) expect(ownsFilter(id, 99, filter)).toBe(false)
		for (const p of [
			{ ...props, userId: 2 },
			{ ...props, identityType: 2 },
			{ ...props, project: { id: -18 } },
			{ ...props, scope: undefined },
		]) {
			expect(ownsColumns(p)).toBe(false)
			expect(canUpdate(p, { project_id: 4 })).toBe(false)
		}
		expect(scopeFor(-13, 99, projects)).toBeUndefined()
		expect(scopeFor(-13, 99, projects, { id: 12 })).toBeUndefined()
		expect(scopeFor(-13, 33, projects, filter)).toBeUndefined()
		const scope = scopeFor(-13, 99, projects.slice(1), filter)
		expect(canUpdate({ ...props, scope }, { project_id: 4 })).toBe(false)
	})
	it('still enforces filter-driven columns, routine, WIP and reorder rules', () => {
		const task = { project_id: 4 }
		expect(blockedMove(props, task, 32, { id: 31, limit: 1, count: 1 })).toBe('full')
		expect(blockedMove(props, task, 32, { id: 32, limit: 1, count: 1 })).toBeNull()
		expect(blockedMove(props, { ...task, routine: { enabled: true } }, 32, { id: 51 })).toBe('noRoutine')
		expect(
			blockedMove({ ...props, view: { bucket_configuration_mode: 'filter' } }, task, 32, { id: 31 }),
		).toBe('forbidden')
	})
	it('invalidates source and derived lists without broad cache expiry', async () => {
		const cache = new QueryClient()
		for (const k of ['board', 'views', 'task'])
			for (const id of [-13, -2, 4, 5]) cache.setQueryData([k, id, 1], id)
		await refreshTaskLists(cache, 4)
		for (const k of ['board', 'views', 'task'])
			for (const id of [-13, -2, 4, 5])
				expect(cache.getQueryState([k, id, 1])?.isInvalidated).toBe(k !== 'task' && id !== 5)
		cache.clear()
	})
})

it('favorites cannot own columns, and individual edits require fresh source access', () => {
	const scope = { project: -1, user: 99, sources: new Map(projects.map((p) => [p.id!, p])) }
	const panel = { ...props, project: { id: -1, max_permission: 0 as const }, scope }
	expect(writable(panel)).toBe(false)
	expect(ownsColumns(panel)).toBe(false)
	expect(canUpdate(panel, { project_id: 4 })).toBe(true)
	for (const id of [6, 7, 8, -13]) expect(canUpdate(panel, { project_id: id })).toBe(false)
	expect(canUpdate({ ...panel, userId: 2 }, { project_id: 4 })).toBe(false)
	expect(canUpdate({ ...panel, scope: undefined }, { project_id: 4 })).toBe(false)
	expect(blockedMove(panel, { project_id: 4 }, 31, { id: 32 })).toBe('forbidden')
})
