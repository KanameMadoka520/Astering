import { describe, it, expect, vi } from 'vitest'
import type { Task, Project } from '@sdk/types.gen'
import { parse } from './parse'
import { target, request, plan, receipt, apply, type Bindings, type Directory } from './plan'
const source: Project = { title: 'Home', id: 10, max_permission: 2 }
const destination: Project = { title: 'Red Sky', identifier: 'RED', id: 20, max_permission: 1 }
function directory(): Directory {
	return {
		projects: vi.fn(async () => [source, destination]),
		labels: vi.fn(async () => [{ id: 11, title: 'First' }]),
		people: vi.fn(async () => [
			{ id: 12, username: 'Kai', name: 'Bob' },
			{ id: 13, username: 'other' },
		]),
	}
}
const parseRows = (...rows: string[]) => parse(rows)!.rows
const inputs = () => parseRows('One *first *second @kai @Bob +red', 'Two *First *second +RED')
const output: Task[] = [
	{ id: 125, project_id: 20, title: 'One' },
	{ id: 210, project_id: 20, title: 'Two' },
]
function bindings(): Bindings {
	return {
		check: vi.fn(),
		read: vi.fn(async (id: number) => output.find((t) => t.id === id)!),
		newLabel: vi.fn(async () => 14),
		apply: vi.fn(async () => {}),
	}
}
describe('Confirm exact task targets and recover partial responses', () => {
	it('never silently selects an ambiguous, archived or read-only target', () => {
		expect(() => target(source, 'red', [destination, { ...destination, id: 3 }])).toThrow('project')
		for (const targetProject of [
			{ ...destination, is_archived: true },
			{ ...destination, max_permission: 0 },
			{ ...destination, max_permission: null },
		])
			expect(() => target(source, 'red', [targetProject])).toThrow('permission')
		expect(() => target(source, 're', [destination])).toThrow('project')
		expect(() => target(source, 'unknown', [destination])).toThrow('project')
	})
	it('rejects mixed targets, ambiguous people and labels before any write', async () => {
		await expect(plan(source, parseRows('Write +red', 'Review'), directory())).rejects.toThrow('mixed')
		await expect(plan(source, parseRows('Review @ka'), directory())).rejects.toThrow('person')
		await expect(
			plan(source, parseRows('Review @kai'), {
				...directory(),
				people: async () => [
					{ id: 1, name: 'Kai' },
					{ id: 2, username: 'kai' },
				],
			}),
		).rejects.toThrow('person')
		await expect(
			plan(source, parseRows('Review *two'), {
				...directory(),
				labels: async () => [
					{ id: 1, title: 'Two' },
					{ id: 2, title: 'TWO' },
				],
			}),
		).rejects.toThrow('label')
	})
	it('deduplicates labels and people, drops original bucket on cross writes and preserves schedule', async () => {
		const api = directory()
		const result = await plan(source, inputs(), api)
		expect(result.target).toEqual(destination)
		expect(result.cross).toBe(true)
		expect(result.rows.map((r) => r.links.length)).toEqual([3, 2])
		expect(api.labels).toHaveBeenCalledTimes(2)
		expect(request(result, { bucket_id: 123, start_date: 'start' })).toEqual([
			{ title: 'One', start_date: 'start' },
			{ title: 'Two', start_date: 'start' },
		])
		const single = await plan(source, parseRows('One !1'), api)
		expect(request(single, { bucket_id: 123 })).toEqual([{ title: 'One', priority: 1, bucket_id: 123 }])
	})
	it('requires complete, ordered server receipts with distinct positive IDs', async () => {
		const ready = await plan(source, inputs(), directory())
		for (const tasks of [
			output.slice(0, 1),
			[...output].reverse(),
			[output[0], { ...output[1], id: 125 }],
			[output[0], { ...output[1], project_id: 10 }],
		])
			expect(() => receipt(ready, tasks)).toThrow(TypeError)
	})
	it('keeps task IDs and retries only links still missing, including a lost response', async () => {
		const ready = await plan(source, inputs(), directory())
		const api = bindings()
		api.apply = vi.fn(async (id, type, label) => {
			if (type === 'person' || label === 14) throw Error('offline')
		})
		const result = await apply(ready, receipt(ready, output), false, api, () => {})
		expect(api.newLabel).toHaveBeenCalledTimes(1)
		expect(result.missing.map((a) => a.task)).toEqual([125, 125, 210])
		const second = bindings()
		second.read = vi.fn(async (id) => (id === 125 ? { ...output[0], assignees: [{ id: 12 }] } : output[1]))
		const done = await apply(ready, result, true, second, () => {})
		expect(done.missing).toHaveLength(0)
		expect(second.newLabel).not.toHaveBeenCalled()
		expect(second.apply).toHaveBeenCalledTimes(2)
		expect(second.apply).toHaveBeenCalledWith(125, 'label', 14)
		expect(second.apply).toHaveBeenCalledWith(210, 'label', 14)
		expect(second.read).toHaveBeenCalledTimes(2)
	})
	it('never attaches to moved, deleted or unauthorized tasks on retry', async () => {
		const ready = await plan(source, inputs(), directory())
		const api = bindings()
		api.read = vi.fn(async (id) => {
			if (id === 125) throw Error('forbidden')
			return { ...output[1], project_id: 10 }
		})
		const result = await apply(ready, receipt(ready, output), true, api, () => {})
		expect(api.newLabel).not.toHaveBeenCalled()
		expect(api.apply).not.toHaveBeenCalled()
		expect(result.missing).toHaveLength(5)
	})
})
