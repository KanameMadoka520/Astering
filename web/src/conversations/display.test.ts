import { afterEach, expect, it, vi } from 'vitest'
import { get } from 'svelte/store'
import { cloudValue, saveCloud } from '../core/cloudPreferences'
import type { Session } from '../core/session'
import { defaults, display, displayKey, parseDisplay, phases } from './display'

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

afterEach(() => vi.unstubAllGlobals())

it('imports only known display fields for the current endpoint and account when the cloud value is absent', () => {
	const controller = new AbortController()
	const session = { signal: controller.signal, user: { id: 8 } } as Session
	vi.stubGlobal('location', { origin: 'https://site.test' })
	vi.stubGlobal('localStorage', {
		getItem: (key: string) =>
			key === displayKey('/api/v2', 8)
				? '{"expandReasoning":true,"secret":"omit","showIntermediate":3}'
				: '{"showIntermediate":false}',
	})
	const board = display(session)
	expect(get(board)).toEqual({ ...defaults, expandReasoning: true })
	expect(cloudValue(session, 'arona.display')).toEqual({ expandReasoning: true })
	const guest = { signal: controller.signal, user: { id: 8 }, guest: 2 } as Session
	expect(get(display(guest))).toEqual(defaults)
	controller.abort()
})

it('reacts to cloud changes, patches individual fields and disconnects on logout', () => {
	const controller = new AbortController()
	const session = { signal: controller.signal, user: { id: 9 } } as Session
	const getItem = vi.fn(() => '{"expandReasoning":true}')
	vi.stubGlobal('localStorage', { getItem })
	vi.stubGlobal('location', { origin: 'https://site.test' })
	saveCloud(session, 'arona.display', { showIntermediate: false })
	const board = display(session)
	expect(get(board)).toEqual({ ...defaults, showIntermediate: false })
	expect(display(session)).toBe(board)
	expect(getItem).not.toHaveBeenCalled()
	board.set('expandReasoning', true)
	expect(cloudValue(session, 'arona.display')).toEqual({ showIntermediate: false, expandReasoning: true })
	saveCloud(session, 'arona.display', { expandToolDetails: true })
	expect(get(board)).toEqual({ showIntermediate: false, expandReasoning: true, expandToolDetails: true })
	board.reset()
	expect(cloudValue(session, 'arona.display')).toEqual(defaults)
	controller.abort()
	board.set('showIntermediate', false)
	expect(get(board)).toEqual(defaults)
	expect(cloudValue(session, 'arona.display')).toBeUndefined()
})
