import { describe, it, expect } from 'vitest'
import type { Operation } from '@sdk/types.gen'
import { QueryClient } from '@tanstack/svelte-query'
import type { Session } from '../core/session'
import { receipts, parseReceipt, proposal } from './receipts'
import { syncSnapshots } from './refresh'
const result = {
	project_id: 1,
	restored_from_version_id: 7,
	before_version_id: 8,
	version: { project_id: 1, id: 9, name: 'confirmed' },
	verified: true,
	current_hash: 'a'.repeat(64),
	changed_task_ids: [3, 4, 4],
	removed_task_ids: [5],
}
const action = {
	tool: 'restore_project_version',
	success: true,
	arguments: '{"project_id":1,"version_id":7}',
	result: JSON.stringify(result),
}
const receipt = {
	tool: action.tool,
	arguments: action.arguments,
	status: 'succeeded' as const,
	project_ids: [1],
}
const subject = {
	project_id: 1,
	title: 'Projects',
	version_name: 'Base',
	target_sequence: 2,
	summary: { added_tasks: 2, updated_tasks: 1, removed_tasks: 3 },
	preserved: { comments: 1, checkins: 0, progress: 2, time_entries: 0, permissions: true },
}
const pending = { ...receipt, status: 'prepared' as const, before: JSON.stringify([subject]) }
describe('Version actions', () => {
	it('exposes native server-confirmed snapshots only', () => {
		const save = {
			tool: 'save_project_version',
			arguments: '{"project_id":1}',
			success: true,
			result: '{"project_id":1,"id":2}',
		}
		expect(parseReceipt(save)).toEqual({ project: 1, version: 2, name: '#2' })
		expect(parseReceipt({ ...save, success: false })).toBeUndefined()
		expect(parseReceipt({ ...save, result: '{"project_id":10,"id":2}' })).toBeUndefined()
		expect(parseReceipt({ ...action, tool: 'remote_restore_project_version' })).toBeUndefined()
		expect(receipts({ actions: [action, action], operations: [receipt] })).toHaveLength(1)
	})
	it('does not interpret external, pending, stale or failed operations as snapshots', () => {
		const cases: Operation[] = [
			pending,
			{ ...receipt, status: 'failed' },
			{ ...receipt, verified: false },
			{ ...receipt, project_ids: [3] },
			{ ...receipt, external: {} },
			{ ...receipt, arguments: '{"project_id":8}' },
		]
		for (const op of cases) expect(receipts({ actions: [action], operations: [op] })).toHaveLength(0)
	})
	it('rejects ambiguous project, task membership and result state', () => {
		for (const patch of [
			{ verified: false },
			{ error: 'x' },
			{ success: false },
			{ uncertain: true },
			{ isError: true },
			{ executed: false },
			{ before_version_id: 7 },
			{ before_version_id: 9 },
			{ project_id: 4 },
			{ version: { id: 3, project_id: 4 } },
			{ restored_from_version_id: 6 },
			{ current_hash: 'unknown' },
			{ removed_task_ids: [0] },
			{ removed_task_ids: [3] },
			{ changed_task_ids: [1.2] },
		])
			expect(parseReceipt({ ...action, result: JSON.stringify({ ...result, ...patch }) })).toBeUndefined()
		const msg = parseReceipt(action)
		expect(msg?.tasks?.active).toEqual(new Set([3, 4]))
		expect(msg?.tasks?.removed).toEqual(new Set([5]))
	})
	it('fields a scoped, server-generated pending review, excluding cross-project and invalid counts', () => {
		expect(proposal(pending)).toMatchObject({
			project: 1,
			version: 7,
			sequence: 2,
			effects: [2, 1, 3],
			preserved: [1, 0, 2, 0],
		})
		expect(proposal({ ...pending, before: JSON.stringify([{ ...subject, project_id: 3 }]) })).toBeUndefined()
		expect(
			proposal({
				...pending,
				before: JSON.stringify([{ ...subject, preserved: { ...subject.preserved, comments: -1 } }]),
			})?.preserved,
		).toBeUndefined()
		expect(proposal({ ...pending, external: {} })).toBeUndefined()
	})
	it('removes stale inactive tasks, refreshes the restored project and keeps other projects untouched', async () => {
		const cache = new QueryClient()
		const session = { cache, signal: new AbortController().signal } as Session
		for (const key of [
			['board', 1, 21],
			['board', 10, 22],
			['comments', 5],
			['task', 3],
			['task', 6],
			['history'],
			['drive'],
			['storage'],
			['project-versions', 1],
			['project-versions', 10],
		])
			cache.setQueryData(key, 'value')
		await syncSnapshots(session, receipts({ actions: [action] }))
		expect(cache.getQueryData(['task', 3])).toBeUndefined()
		expect(cache.getQueryData(['comments', 5])).toBeUndefined()
		for (const key of [['board', 1, 21], ['project-versions', 1], ['history'], ['drive'], ['storage']])
			expect(cache.getQueryState(key)?.isInvalidated).toBe(true)
		for (const key of [
			['board', 10, 22],
			['project-versions', 10],
			['task', 6],
		])
			expect(cache.getQueryState(key)?.isInvalidated).toBe(false)
		cache.clear()
	})
})
