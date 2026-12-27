import { expect, it } from 'vitest'
import { defaults, displayKey, parseDisplay, phases } from './display'

it('isolates .81 settings by endpoint and user and rejects malformed fields', () => {
	expect(displayKey('/api/v2', 17)).toBe('arona-display:v1:["/api/v2",1,17]')
	expect(displayKey('/api/v2', 17)).not.toBe(displayKey('/api/v2', 1))
	expect(displayKey('/api/v2', 17)).not.toBe(displayKey('https://example.test/api/v2', 17))
	expect(parseDisplay('{')).toEqual(defaults)
	expect(parseDisplay(null)).toEqual(defaults)
	expect(
		parseDisplay('{"expandToolDetails":true,"expandReasoning":1,"showIntermediate":"no","token":"ignored"}'),
	).toEqual({ ...defaults, expandToolDetails: true })
})
it('keeps only the public text before the final answer and does not infer extra receipts', () => {
	const rows = phases({
		reply: 'done',
		steps: [
			{
				round: 1,
				text: 'looking up',
				reasoning: 'not-displayed',
				tool_calls: [{ function: { name: 'invoke_tool', arguments: 'not-displayed' } }],
			},
			{ round: 2, text: 'done\n' },
		],
		actions: [
			{ round: 1, tool: 'list_tasks', result: '[]', arguments: 'not-displayed' },
			{ round: 8, tool: 'unmatched' },
		],
	})
	expect(rows.map((r) => r.text)).toEqual(['looking up', ''])
	expect(rows[0]?.tools).toEqual(['invoke_tool'])
	expect(rows[0]?.calls[0]?.tool).toEqual('list_tasks')
	expect(JSON.stringify(rows)).not.toMatch(/not-displayed|unmatched/)
})
it('retains the final partial output on interruptions and does not join repeated numbers', () => {
	const rows = phases({
		steps: [
			{ round: 1, text: 'one' },
			{ round: 1, text: 'two' },
		],
		actions: [{ round: 1, tool: 'ambiguous' }],
	})
	expect(rows.map((r) => r.text)).toEqual(['one', 'two'])
	expect(rows.flatMap((r) => r.calls)).toEqual([])
	expect(phases({ question: 'choose', steps: [{ text: 'choose' }] })[0]?.text).toBe('')
})
