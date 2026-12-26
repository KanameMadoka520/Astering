import { expect, it } from 'vitest'
import { QueryClient } from '@tanstack/svelte-query'
import { patchRead } from './markRead'
it('patches just this task across independent projections without resetting cache age', () => {
	const cache = new QueryClient()
	const a = { id: 1, is_unread: true, title: 'after edit' },
		b = { id: 2, is_unread: true }
	const age = { updatedAt: 70 }
	cache.setQueryData(['task', 1], a, age)
	cache.setQueryData(['task', 2], b, age)
	cache.setQueryData(['views', 1], { items: [a, b], page: 2 }, age)
	cache.setQueryData(['board', 3], [{ tasks: [b] }, { tasks: [a] }], age)
	cache.setQueryData(['board', 4], [{ tasks: [b] }], age)
	const other = cache.getQueryData(['board', 4])
	const read = { ...a, is_unread: false }
	patchRead(cache, 1)
	expect(cache.getQueryData(['task', 1])).toEqual(read)
	expect(cache.getQueryData(['task', 2])).toBe(b)
	expect(cache.getQueryData(['board', 3])).toEqual([{ tasks: [b] }, { tasks: [read] }])
	expect(cache.getQueryData(['board', 4])).toBe(other)
	expect(cache.getQueryData(['views', 1])).toEqual({ items: [read, b], page: 2 })
	for (const key of [
		['views', 1],
		['task', 1],
		['board', 3],
	])
		expect(cache.getQueryState(key)?.dataUpdatedAt).toBe(70)
	cache.clear()
})
