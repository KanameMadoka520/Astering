import { expect, it } from 'vitest'
import type { Task } from '@sdk/types.gen'
import { readBoardPage } from './boardDescriptions'

const parent = { id: 8, project_id: 7, description: '<p>晨会 ☀️</p>' }
const link = { id: 8, project_id: 7, title: 'Linked row' }
function response(targets: Task[], links: Task[] = [{ ...link }]) {
	return {
		shared_relation_descriptions: true,
		items: [{ tasks: [{ id: 1, related_tasks: { parenttask: links, other: null } }] }, { tasks: targets }],
	}
}

it('does not infer a protocol from a missing field on old or unmarked responses', () => {
	const { items } = response([parent])
	expect(readBoardPage({ items })).toBe(items)
	expect(readBoardPage({ shared_relation_descriptions: false, items })).toBe(items)
	expect(items[0].tasks[0]).toEqual({ id: 1, related_tasks: { parenttask: [link], other: null } })
	expect(readBoardPage({ items: null })).toEqual([])
})

it('keeps explicit empty strings, other text and off-page rows intact across overlapping lanes', () => {
	const missing = { ...link }
	const existing = [
		{ ...link, description: '' },
		{ ...link, description: 'Existing' },
		{ id: 10, description: 'Off page' },
	]
	const before = structuredClone(existing)
	const data = response([parent], [missing, ...existing])
	data.items.push({ tasks: [{ ...parent }] })
	expect(readBoardPage(data)).toBe(data.items)
	expect(missing).toEqual({ ...link, description: parent.description })
	expect(existing).toEqual(before)
	expect(missing).not.toBe(parent)
})

it.each([
	{ targets: [] },
	{ targets: [{ ...parent, description: undefined }] },
	{ targets: [parent, { ...parent, description: 'Conflict' }] },
	{ targets: [{ ...parent, project_id: 12 }] },
	{ targets: [{ ...parent, id: Number.MAX_SAFE_INTEGER + 1 }] },
])('rejects missing or ambiguous references without consulting earlier pages ($targets)', ({ targets }) => {
	readBoardPage(response([parent]))
	expect(() => readBoardPage(response(targets))).toThrow(TypeError)
})
