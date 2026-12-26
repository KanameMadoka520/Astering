import { describe, it, expect } from 'vitest'
import { changedMcp, writableMcp } from './mcp'
describe('private servers', () => {
	const first = {
		id: 'a',
		name: 'A',
		url: 'https://test.invalid/mcp',
		revision: 'server',
		has_key: true,
		read_tools: ['one'],
	}
	const other = { id: 'b', name: 'B' }
	const snapshot = { connections: [first, other], revision: 4 }
	it('never sends read-only fields back or edits cached allowlists', () => {
		const editable = writableMcp(first)
		expect(editable).not.toHaveProperty('revision')
		expect(editable).not.toHaveProperty('has_key')
		editable.read_tools?.push('two')
		expect(first.read_tools).toEqual(['one'])
		const update = changedMcp(snapshot, 'a', editable)
		expect(update.revision).toBe(4)
		expect(update.connections[0].read_tools).toEqual(['one', 'two'])
		expect(update.connections[1].id).toBe('b')
	})
	it('selectively removes the requested entry', () => {
		expect(changedMcp(snapshot, 'a').connections.map((v) => v.id)).toEqual(['b'])
		expect(snapshot.connections).toHaveLength(2)
	})
})
