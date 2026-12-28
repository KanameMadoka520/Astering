import { describe, it, expect, vi } from 'vitest'
import { calendarPages } from './pages'

const check = () => {}
function page(index: number, count = 7, size = 2) {
	const items = Array.from(
		{ length: Math.max(0, Math.min(size, count - size * (index - 1))) },
		(_, offset) => ({ id: 1 + size * (index - 1) + offset }),
	)
	return {
		from: '2026-12-27',
		to: '2026-12-28',
		timezone: 'Asia/Shanghai',
		total: count,
		per_page: size,
		page: index,
		total_pages: Math.ceil(count / size),
		items,
	}
}

describe('authorized calendar pages', () => {
	it('steps by pages actually supplied, including a partial last page', async () => {
		const read = vi.fn(async (n: number) => ({ ...page(n), following_pages: [page(n + 1).items] }))
		const result = await calendarPages(read, check)
		expect(read.mock.calls).toEqual([
			[1, true],
			[3, true],
		])
		expect(result.items.map((x) => x.id)).toEqual([1, 2, 3, 4, 5, 6, 7])
	})
	it('keeps bounded two-way parallelism with an old or downgraded server', async () => {
		let active = 0,
			peak = 0
		const read = vi.fn(async (n: number) => {
			peak = Math.max(peak, ++active)
			await Promise.resolve()
			active--
			return page(n)
		})
		const result = await calendarPages(read, check)
		expect(read.mock.calls).toEqual([
			[1, true],
			[2, false],
			[3, false],
			[4, false],
		])
		expect(peak).toBe(2)
		expect(result.items).toHaveLength(7)
	})
	it('accepts empty authorized windows and no next pages', async () => {
		for (const total_pages of [0, 1]) {
			const read = vi.fn(async () => ({ ...page(1, 0), total_pages, items: null, following_pages: [] }))
			expect((await calendarPages(read, check)).items).toEqual([])
			expect(read).toHaveBeenCalledOnce()
		}
	})
	it('restarts from a new window on a page shift and returns none of the stale ids', async () => {
		let count = 7
		const read = vi.fn(async (n: number) => {
			if (n > 1) count = 3
			return page(n, count)
		})
		const result = await calendarPages(read, check)
		expect(result.items.map((x) => x.id)).toEqual([1, 2, 3])
		expect(read.mock.calls.filter(([n]) => n === 1)).toHaveLength(2)
	})
	it('cancels before requesting the next page, including a late arrival', async () => {
		const ctl = new AbortController()
		const read = vi.fn(async () => {
			ctl.abort()
			return page(1)
		})
		await expect(calendarPages(read, () => ctl.signal.throwIfAborted())).rejects.toMatchObject({
			name: 'AbortError',
		})
		expect(read).toHaveBeenCalledOnce()
	})
	it('does not reissue rejected or failed reads', async () => {
		for (const status of [401, 403, 429, 503]) {
			const error = { status }
			const read = vi.fn(async () => {
				throw error
			})
			await expect(calendarPages(read, check)).rejects.toBe(error)
			expect(read).toHaveBeenCalledOnce()
		}
	})
	it('never publishes duplicates, short secondary pages or malformed envelopes', async () => {
		for (const problem of [
			{ following_pages: [page(1).items] },
			{ following_pages: [[{ id: 3 }]] },
			{ items: [{ id: 2 }, { id: 2 }] },
			{ items: [{ id: 0 }, { id: 1 }] },
			{ total: 2 },
			{ page: 2 },
			{ per_page: 0 },
			{ total_pages: 8 },
		]) {
			const read = vi.fn(async () => ({ ...page(1), ...problem }))
			await expect(calendarPages(read, check)).rejects.toThrow('Calendar changed')
			expect(read).toHaveBeenCalledTimes(2)
		}
	})
	it('does not combine timezone changes or contradictory date metadata', async () => {
		for (const changed of [{ timezone: 'UTC' }, { from: '2026-12-26' }, { to: '2026-12-29' }]) {
			const read = async (n: number) => (n === 1 ? page(1) : { ...page(n), ...changed })
			await expect(calendarPages(read, check)).rejects.toThrow('Calendar changed')
		}
	})
})
