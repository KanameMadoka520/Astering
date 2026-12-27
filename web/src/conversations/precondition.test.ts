import { describe, expect, it } from 'vitest'
import { chooseRemotes, precondition, versioned } from './precondition'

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
