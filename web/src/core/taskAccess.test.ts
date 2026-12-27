import { describe, it, expect, vi } from 'vitest'
import { QueryClient } from '@tanstack/svelte-query'
import { checkTaskScope, revokeTaskRead } from './taskAccess'

function fixture() {
	const cache = new QueryClient()
	const s = { cache, workspaceChanged: vi.fn(), user: { id: 5 }, signal: new AbortController().signal }
	const t = { id: 6, project_id: 7, title: 'Station', description: 'Former text' }
	const rel = { id: 8, project_id: 9, related_tasks: { parenttask: [t] } }
	const other = { id: 12, project_id: 13 }
	cache.setQueryData(
		['projects'],
		[
			{ id: 7, max_permission: 2 },
			{ id: 13, max_permission: 1 },
		],
	)
	cache.setQueryData(['task', 6], t)
	cache.setQueryData(['task', 8], rel)
	cache.setQueryData(['task', 12], other)
	cache.setQueryData(['board', 7, 3], [{ tasks: [t] }])
	cache.setQueryData(['board', -4, 9], [{ tasks: [rel] }])
	cache.setQueryData(['views', 13, 17], { items: [other] })
	cache.setQueryData(['views', 7, 9], { items: [t] })
	cache.setQueryData(['upcoming', 'home', null], [t, other])
	cache.setQueryData(['calendar-tasks', { month: 8 }], [t])
	cache.setQueryData(['comments', 6, { page: 1 }], { items: ['old comment'] })
	cache.setQueryData(['comments', 12, { page: 1 }], { items: ['live comment'] })
	cache.setQueryData(['task-image', 6, 122], new Blob(['private data']))
	return { s, t, cache }
}
describe('task access projections', () => {
	it('immediately caps the effective permission and asks for fresh catalog without destroying read-only data', () => {
		const { s, t, cache } = fixture()
		checkTaskScope(s, { ...t, max_permission: 0 })
		expect(cache.getQueryData(['projects'])).toEqual([
			{ id: 7, max_permission: 0 },
			{ id: 13, max_permission: 1 },
		])
		expect(cache.getQueryState(['projects'])?.isInvalidated).toBe(true)
		expect(cache.getQueryData(['task', 6])).toBe(t)
		checkTaskScope(s, { ...t, max_permission: 0 })
		expect(s.workspaceChanged).toHaveBeenCalledTimes(1)
		checkTaskScope(s, { ...t, max_permission: 2 })
		expect(cache.getQueryData(['projects'])).toEqual([
			{ id: 7, max_permission: 0 },
			{ id: 13, max_permission: 1 },
		])
		cache.clear()
	})
	it('ignores unknown or guest access and stopped sessions', () => {
		const { s, t, cache } = fixture()
		checkTaskScope(s, t)
		checkTaskScope(s, { ...t, max_permission: -1 })
		checkTaskScope({ ...s, guest: 1 }, { ...t, max_permission: 0 })
		revokeTaskRead({ ...s, signal: AbortSignal.abort() }, 6)
		expect(cache.getQueryState(['projects'])?.isInvalidated).toBe(false)
		expect(cache.getQueryData(['task', 6])).toBe(t)
		cache.clear()
	})
	it('drops stale content and all related projections but preserves unrelated views and comments', () => {
		const { s, cache } = fixture()
		revokeTaskRead(s, 6)
		revokeTaskRead(s, 6)
		expect(s.workspaceChanged).toHaveBeenCalledTimes(1)
		expect(cache.getQueryData(['task', 6])).toBeNull()
		for (const key of [
			['task', 8],
			['board', 7, 3],
			['board', -4, 9],
			['views', 7, 9],
			['comments', 6, { page: 1 }],
			['task-image', 6, 122],
			['upcoming', 'home', null],
			['calendar-tasks', { month: 8 }],
		])
			expect(cache.getQueryData(key)).toBeUndefined()
		for (const key of [
			['task', 12],
			['comments', 12, { page: 1 }],
			['views', 13, 17],
		])
			expect(cache.getQueryData(key)).toBeDefined()
		expect(cache.getQueryState(['projects'])?.isInvalidated).toBe(true)
		cache.clear()
	})
})
