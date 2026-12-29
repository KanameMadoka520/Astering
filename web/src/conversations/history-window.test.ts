import { describe, expect, it, vi } from 'vitest'
import { parseWindow } from './history-window'

vi.mock('../core/session', () => ({ Failure: class Failure extends Error {} }))

const id = '018cf7ac-cee6-798d-9888-000000000001'
const revision = 'ab'.repeat(32)
const turns = (start: number, count: number) =>
	Array.from({ length: count }, (_, index) => ({ id: 'turn-' + (start + index), status: 'completed' }))

function window(start = 984, count = 16) {
	return { mode: 'window', conversation: { id, turns: turns(start, count) }, total_turns: 1000, start, revision }
}

describe('conversation history response', () => {
	it('accepts a complete empty record or the latest sixteen turns', () => {
		const empty = { mode: 'full', conversation: { id, turns: [] }, total_turns: 0, start: 0, revision: '' }
		expect(parseWindow(empty, id)).toEqual(empty)
		expect(parseWindow(window(), id)).toEqual(window())
	})

	it('accepts a short final continuation with the same revision and origin', () => {
		const final = window(992, 8)
		expect(parseWindow(final, id, { start: 992, limit: 16, revision })).toEqual(final)
	})

	it('rejects a mismatched revision, identity, duplicate turn, or incomplete middle slice', () => {
		const fullMiddle = window(496)
		const middle = { start: 496, limit: 16, revision }
		expect(() => parseWindow(fullMiddle, id, { ...middle, revision: 'cd'.repeat(32) })).toThrow()
		expect(() => parseWindow(fullMiddle, 'other conversation', middle)).toThrow()
		fullMiddle.conversation.turns[1] = fullMiddle.conversation.turns[0]
		expect(() => parseWindow(fullMiddle, id, middle)).toThrow()
		expect(() => parseWindow(window(496, 15), id, middle)).toThrow()
	})

	it('keeps partially projected records out of the complete result', () => {
		const partial = { ...window(), mode: 'full', start: 0, revision: '' }
		expect(() => parseWindow(partial, id)).toThrow()
		const complete = { mode: 'full', conversation: { id, turns: turns(0, 3) }, total_turns: 3, start: 0, revision: '' }
		expect(() => parseWindow(complete, id, { start: 0, limit: 16, revision })).toThrow()
	})
})
