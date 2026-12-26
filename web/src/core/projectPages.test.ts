import { describe, expect, it, vi } from 'vitest'
import { projectPages } from './projectPages'
const first = { items: [{ id: 1 }], total_pages: 5 }
const lifetime = () => new AbortController().signal
describe('project catalog', () => {
	it('orders mixed projects and filters after out-of-order delivery, keeping the first copy', async () => {
		let pending = 0,
			peak = 0
		const seen: number[] = []
		const data = await projectPages(async (page) => {
			seen.push(page)
			peak = Math.max(peak, ++pending)
			await new Promise((resolve) => setTimeout(resolve, 7 - page))
			pending--
			return page === 1
				? first
				: { items: [{ id: page === 5 ? -14 : page }, { id: 1, title: 'duplicate' }], total_pages: 999 }
		}, lifetime())
		expect(data.map((p) => p.id)).toEqual([1, 2, 3, 4, -14])
		expect(data[0].title).toBeUndefined()
		expect(peak).toBe(3)
		expect(seen).toEqual([1, 2, 3, 4, 5])
	})
	it.each([undefined, -1, 0, 1.3, 1, Infinity, NaN])(
		'avoids speculation without a finite page count (%s)',
		async (total_pages) => {
			const read = vi.fn(async () => ({ ...first, total_pages }))
			expect(await projectPages(read, lifetime())).toEqual(first.items)
			expect(read).toHaveBeenCalledOnce()
		},
	)
	it('refuses to queue an arbitrary number of duplicate pages', async () => {
		const read = vi.fn(async () => ({ ...first, total_pages: 1000000 }))
		expect(await projectPages(read, lifetime())).toEqual(first.items)
		expect(read).toHaveBeenCalledTimes(4)
	})
	it('stops at a shortened list even if a later response arrived early', async () => {
		const data = await projectPages(
			async (page) => (page === 1 ? first : { items: [{ id: page }], total_pages: page === 2 ? 2 : 5 }),
			lifetime(),
		)
		expect(data.map((item) => item.id)).toEqual([1, 2])
	})
	it('aborts sibling reads on errors and never publishes partial records', async () => {
		const aborted: number[] = []
		const read = vi.fn(async (page: number, signal: AbortSignal) => {
			if (page === 1) return first
			if (page === 3) throw new Error('denied')
			return new Promise<never>((_, reject) =>
				signal.addEventListener('abort', () => {
					aborted.push(page)
					reject(signal.reason)
				}),
			)
		})
		await expect(projectPages(read, lifetime())).rejects.toThrow('denied')
		expect(aborted).toEqual([2, 4])
		expect(read).toHaveBeenCalledTimes(4)
	})
	it('rejects late successful replies after a session or route change', async () => {
		const controller = new AbortController()
		const read = vi.fn(async (page: number) => {
			if (page === 2) queueMicrotask(() => controller.abort())
			return first
		})
		await expect(projectPages(read, controller.signal)).rejects.toMatchObject({ name: 'AbortError' })
		expect(read).toHaveBeenCalledTimes(4)
		await expect(projectPages(read, controller.signal)).rejects.toMatchObject({ name: 'AbortError' })
		expect(read).toHaveBeenCalledTimes(4)
	})
})
