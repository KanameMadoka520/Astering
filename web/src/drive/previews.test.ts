import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Session } from '../core/session'
import { previews } from './previews'
import * as service from './service'

function library() {
	const life = new AbortController()
	const session = { signal: life.signal, check: () => life.signal.throwIfAborted() } as Session
	const queue = previews(session)
	const leave = queue.mount()
	return { queue, life, leave }
}

const picture = new Blob(['fixture'], { type: 'image/jpeg' })
afterEach(() => vi.restoreAllMocks())

describe('Drive thumbnails', () => {
	it('uses the size of the cell and mobile network hints', () => {
		const { previewSize } = service
		expect(previewSize(true, 2, {})).toBe('sm')
		expect(previewSize(true, 3, {})).toBe('md')
		expect(previewSize(false, 2, {})).toBe('lg')
		expect(previewSize(false, 2, { effectiveType: '4g', downlink: 0.8 })).toBe('md')
		expect(previewSize(true, 3, { downlink: 0.8 })).toBe('sm')
		expect(previewSize(false, 3, { effectiveType: '3g' })).toBe('sm')
		expect(previewSize(false, 3, { saveData: true })).toBe('sm')
	})

	it('upgrades a list image for details and releases shared URLs at the last unsubscribe', async () => {
		const { queue, leave } = library()
		const get = vi.spyOn(service, 'preview').mockResolvedValue(picture)
		const release = vi.spyOn(URL, 'revokeObjectURL')
		const thumb = vi.fn(),
			detail = vi.fn(),
			again = vi.fn()
		const closeList = queue.subscribe(8, 'sm', thumb)
		await vi.waitFor(() => expect(thumb).toHaveBeenCalledOnce())
		const closeDetail = queue.subscribe(8, 'lg', detail)
		await vi.waitFor(() => expect(detail).toHaveBeenCalledOnce())
		const stop = queue.subscribe(8, 'sm', again)
		expect(detail.mock.calls[0][0]).toBe(again.mock.calls[0][0])
		expect(thumb.mock.calls[0][0]).not.toBe(detail.mock.calls[0][0])
		expect(get.mock.calls.map((args) => args[3])).toEqual(['sm', 'lg'])
		closeList()
		closeDetail()
		expect(release).toHaveBeenCalledTimes(1)
		stop()
		expect(release).toHaveBeenCalledTimes(2)
		leave()
		const end = queue.mount()
		const off = queue.subscribe(8, 'sm', vi.fn())
		expect(get).toHaveBeenCalledTimes(3)
		off()
		end()
	})

	it('retries failed active thumbnails once per refresh and rejects broken decodes', async () => {
		const { queue, leave } = library()
		const get = vi
			.spyOn(service, 'preview')
			.mockRejectedValueOnce(new Error('offline'))
			.mockResolvedValue(picture)
		const first = vi.fn(),
			second = vi.fn()
		const off1 = queue.subscribe(1, 'sm', first)
		const off2 = queue.subscribe(2, 'sm', second)
		await vi.waitFor(() => expect(first).toHaveBeenCalledWith(''))
		expect(get).toHaveBeenCalledTimes(2)
		queue.retryFailed()
		queue.retryFailed()
		await vi.waitFor(() => expect(first.mock.lastCall?.[0]).toMatch(/^blob:/))
		expect(get).toHaveBeenCalledTimes(3)
		expect(second).toHaveBeenCalledOnce()
		queue.decodeFailed(second.mock.lastCall?.[0])
		expect(second.mock.lastCall?.[0]).toBe('')
		queue.retryFailed()
		await vi.waitFor(() => expect(second.mock.lastCall?.[0]).toMatch(/^blob:/))
		expect(get).toHaveBeenCalledTimes(4)
		off1()
		off2()
		leave()
	})

	it('limits concurrent requests to two and drops queued and late results after sign out', async () => {
		const { queue, life, leave } = library()
		let finish!: (value: Blob) => void
		const pending = {
			promise: new Promise<Blob>((resolve) => {
				finish = resolve
			}),
		}
		const get = vi.spyOn(service, 'preview').mockReturnValue(pending.promise)
		const result = vi.fn()
		for (const id of [1, 2, 3]) queue.subscribe(id, 'lg', result)
		expect(get).toHaveBeenCalledTimes(2)
		life.abort()
		finish(picture)
		await pending.promise
		await Promise.resolve()
		expect(get).toHaveBeenCalledTimes(2)
		expect(get.mock.calls.every((args) => args[2].aborted)).toBe(true)
		expect(result.mock.calls.map((call) => call[0])).toEqual(['', '', ''])
		leave()
	})
})
