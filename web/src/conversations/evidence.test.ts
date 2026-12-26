import { it, expect } from 'vitest'
import { evidence } from './evidence'
const record = {
	tool: 'insert_chat_image',
	arguments: '{"id":7}',
	success: true,
	result: JSON.stringify({
		id: 7,
		project_id: 3,
		title: '图集',
		description_version: 'c'.repeat(64),
		verified: true,
		preserved_original: true,
	}),
}
const receipt = {
	tool: record.tool,
	arguments: record.arguments,
	status: 'succeeded',
	verified: true,
	project_ids: [3],
} as const
it('binds task image links to verified, exact, local receipts', () => {
	const operation = { ...receipt, project_ids: [3] }
	const actions = [record]
	expect(evidence({ actions, operations: [operation] }).images[0]?.task).toBe(7)
	for (const patch of [
		{ verified: false },
		{ status: 'failed' as const },
		{ arguments: '{"id":6}' },
		{ project_ids: [4] },
		{ external: {} },
	]) {
		expect(evidence({ actions, operations: [{ ...operation, ...patch }] }).images).toEqual([])
	}
})
it('extracts clarifications only from successful answers', () => {
	const ask = {
		tool: 'ask_user',
		arguments: JSON.stringify({ question: '几点？' }),
		result: JSON.stringify({ answer: '三点' }),
		success: true,
	}
	expect(
		evidence({ actions: [ask, { ...ask, success: false }, { ...ask, result: 'partial' }] }).questions,
	).toEqual([{ question: '几点？', answer: '三点' }])
})
