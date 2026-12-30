import { expect, it } from 'vitest'
import { coverRange } from './coverRange'

const view = (startIndex: number, count = 10000) => ({
	startIndex,
	endIndex: startIndex + 1,
	overscan: 1,
	count,
})

it('keeps only previously displayed covers while a scroll jump passes through estimated rows', () => {
	const loaded = new Set([0, 1, 200])
	const rows = coverRange(2, (index) => loaded.has(index))
	expect(rows(view(0))).toEqual([0, 1, 2])
	expect(rows(view(50))).toEqual([0, 1, 49, 50, 51, 52])
	expect(rows(view(200))).toEqual([0, 1, 199, 200, 201, 202])
	expect(rows(view(9998))).toEqual([1, 200, 9997, 9998, 9999])
	expect(rows(view(0))).toEqual([0, 1, 2, 200])
})

it('remains bounded when every card in a large lane has a cover', () => {
	const rows = coverRange(4, () => true)
	for (let start = 1; start < 9997; start += 7) {
		const group = rows(view(start))
		expect(group.length).toBeLessThanOrEqual(8)
		expect(group).toContain(start)
	}
})
