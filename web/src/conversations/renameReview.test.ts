import { it, expect } from 'vitest'
import { renameReview } from './renameReview'
const before = JSON.stringify([{ id: 7, title: '航线', project_id: 3, project_title: '海风' }])
const after = '{"id":7,"title":"测绘"}'
const op = { tool: 'update_task', project_ids: [3], before, after, arguments: after }

it('uses a compact review when exactly one title matches the prepared change', () => {
	expect(renameReview(op)).toEqual({ id: 7, project: '海风', before: '航线', after: '测绘' })
	expect(renameReview({ ...op, arguments: '{"title":"测绘","id":7}' })).toBeDefined()
})
it('retains the raw inspector when a change is broader or uncertain', () => {
	const changes = [
		{ after: '{"id":7,"title":"漂移"}' },
		{ arguments: '{"id":7,"title":"测绘","done":true}' },
		{ after: '{"id":7,"title":"测绘","done":true}' },
		{ external: {} },
		{ project_ids: [3, 4] },
		{ project_ids: [4] },
		{ before: '[' },
		{ before: '[]' },
		{ tool: 'delete_task' },
	]
	for (const change of changes) expect(renameReview({ ...op, ...change })).toBeUndefined()
})
