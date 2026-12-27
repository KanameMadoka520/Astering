import { describe, it, expect } from 'vitest'
import type { Row } from './hierarchy'
import { nearby } from './returnFocus'

const list = (...ids: number[]): Row[] =>
	ids.map((id) => ({ key: String(id), task: { id: Math.abs(id) }, depth: 0, context: id < 0 }))
describe('card focus on return', () => {
	const anchor = { lane: 4, task: 2, row: 1 }
	it('keeps the task after reorder or external insertion', () => {
		expect(nearby(list(2, 1, 3), anchor)).toBe(2)
		expect(nearby(list(8, 4, 1, 2), anchor)).toBe(2)
	})
	it('chooses the next sibling on confirmed deletion, before or after refetch', () => {
		expect(nearby(list(1, 2, 3), anchor, 2)).toBe(3)
		expect(nearby(list(1, 3), anchor)).toBe(3)
	})
	it('walks back from the end or a grouped placeholder', () => {
		expect(nearby(list(1, 2, -3), anchor, 2)).toBe(1)
		expect(nearby(list(2, 3, 7), { ...anchor, task: 10, row: 100 })).toBe(7)
	})
	it('leaves focus with the header in an empty lane', () => {
		expect(nearby(list(2), anchor, 2)).toBeUndefined()
		expect(nearby(list(-2), anchor)).toBeUndefined()
		expect(nearby([], anchor)).toBeUndefined()
	})
})
