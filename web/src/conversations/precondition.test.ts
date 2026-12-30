import { describe, expect, it } from 'vitest'
import type { Conversation } from '@sdk/types.gen'
import { chooseRemotes, precondition, stopTarget, versioned } from './precondition'

describe('stop preconditions', () => {
	it('keeps only the pause the reader saw, even when the last turn changes in place', () => {
		const turn = { id: 'a', status: 'awaiting_input' as const, prompt: 'private', finished: '1' }
		const chat: Conversation = { turns: [turn] }
		const target = stopTarget(chat)
		turn.finished = '2'
		const current = { id: 'b', status: 'running' as const, execution_id: 'first' }
		chat.turns!.push(current)
		expect(target).toEqual({ paused: { id: 'a', status: 'awaiting_input', finished: '1' } })
		const stop = stopTarget(chat)
		current.execution_id = 'retry'
		expect(stop).toEqual({ running: { id: 'b', execution: 'first' } })
		expect(stopTarget(chat)).toEqual({ running: { id: 'b', execution: 'retry' } })
	})
	it('guards a manual compact by its own start and sends nothing for incomplete or terminal records', () => {
		const chat: Conversation = { compacting: true, turns: [{ id: 'a', status: 'completed' }] }
		expect(stopTarget(chat)).toBeUndefined()
		expect(stopTarget({ ...chat, compact_progress: { started: '1' } })).toEqual({ compact: '1' })
		expect(stopTarget({ ...chat, compacting: false })).toBeUndefined()
		expect(stopTarget({ turns: [{ status: 'running' }] })).toBeUndefined()
		expect(stopTarget({ turns: [{ id: 'a', status: 'running' }] })).toBeUndefined()
		expect(stopTarget({})).toBeUndefined()
	})
})

describe('request scope preconditions', () => {
	it('pins selected revisions without forwarding secrets or endpoint metadata', () => {
		const old = chooseRemotes(
			[],
			['a'],
			[{ id: 'a', url: 'https://synthetic.invalid/endpoint', name: 'personal', revision: 'one' }],
		)
		const second = [
			{ id: 'a', revision: 'two' },
			{ id: 'b', revision: 'three' },
		]
		const both = chooseRemotes(old, ['a', 'b'], second)
		expect(both).toEqual([
			['a', 'one'],
			['b', 'three'],
		])
		const keep = chooseRemotes(both, ['b'], second)
		expect(chooseRemotes(keep, ['b', 'a'], second)).toEqual([
			['b', 'three'],
			['a', 'two'],
		])
		const stamp = 'a'.repeat(64)
		const cfg = versioned(
			{ preferences: { revision: 0, default_profile: 'ask' }, connections: [{ name: 'personal' }] },
			new Response(null, { headers: { 'x-astering-settings-version': stamp } }),
		)
		expect(precondition(cfg, both)).toEqual({
			'x-astering-mcp-revisions': '[["a","one"],["b","three"]]',
			'x-astering-profile-version': '0',
			'x-astering-settings-version': stamp,
		})
	})
	it('never invents a revision or a new connection for a removed server', () => {
		expect(precondition(undefined, [])).toEqual({})
		expect(chooseRemotes([], ['gone'], [])).toEqual([['gone', '']])
	})
})
