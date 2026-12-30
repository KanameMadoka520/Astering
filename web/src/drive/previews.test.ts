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

describe('Viewport preview sets', () => {
	it('publishes GIF data from single and grouped preview responses', async () => {
		const { queue, leave } = library()
		const animation = new Blob(['GIF89a'], { type: 'image/gif' })
		vi.spyOn(service, 'groupedPreviews').mockReturnValueOnce(false).mockReturnValue(true)
		vi.spyOn(service, 'preview').mockResolvedValue(animation)
		const grouped = vi.spyOn(service, 'previewSet').mockImplementation(async (_session, ids) => {
			const data = new FormData()
			for (const id of ids) data.append(String(id), animation, 'preview.gif')
			return data
		})
		const seen = [vi.fn(), vi.fn(), vi.fn()]
		const off = seen.map((fn, i) => queue.subscribe(i + 1, 'sm', fn))
		await vi.waitFor(() => {
			for (const fn of seen) expect(fn).toHaveBeenCalledWith(expect.stringMatching(/^blob:/))
		})
		expect(grouped.mock.calls[0][1]).toEqual([2, 3])
		for (const fn of seen) {
			const loaded = await fetch(fn.mock.lastCall?.[0])
			expect(loaded.headers.get('content-type')).toBe('image/gif')
			expect(await loaded.text()).toBe('GIF89a')
		}
		for (const close of off) close()
		leave()
	})

	it('shows the leading photo while both four-photo sets are still decoding', async () => {
		const { queue, leave } = library()
		vi.spyOn(service, 'groupedPreviews').mockReturnValue(true)
		const single = vi.spyOn(service, 'preview').mockResolvedValue(picture)
		const decoders: (() => void)[] = []
		const grouped = vi.spyOn(service, 'previewSet').mockImplementation((_session, ids) => {
			return new Promise<FormData>((resolve) => {
				decoders.push(() => {
					const data = new FormData()
					for (const id of ids) data.append(String(id), picture, 'preview.jpg')
					resolve(data)
				})
			})
		})
		const visible = Array.from({ length: 9 }, () => vi.fn())
		const off = visible.map((fn, i) => queue.subscribe(i + 1, 'sm', fn))
		await vi.waitFor(() => expect(grouped).toHaveBeenCalledTimes(2))
		expect(single.mock.calls.map((call) => call[1])).toEqual([1])
		expect(grouped.mock.calls.map((call) => call[1])).toEqual([
			[2, 3, 4, 5],
			[6, 7, 8, 9],
		])
		expect(visible[0]).toHaveBeenCalledWith(expect.stringMatching(/^blob:/))
		for (const fn of visible.slice(1)) expect(fn).not.toHaveBeenCalled()
		for (const decode of decoders.reverse()) decode()
		await vi.waitFor(() => {
			for (const fn of visible) expect(fn).toHaveBeenCalledOnce()
		})
		for (const close of off) close()
		leave()
	})

	it('combines same-size misses, joins by file ID and retries only unavailable parts', async () => {
		const { queue, leave } = library()
		vi.spyOn(service, 'groupedPreviews').mockReturnValue(true)
		const single = vi.spyOn(service, 'preview').mockResolvedValue(picture)
		const grouped = vi.spyOn(service, 'previewSet').mockImplementation(async (_session, ids) => {
			const data = new FormData()
			for (const id of [...ids].reverse()) if (id !== 12) data.append(String(id), picture, 'preview.jpg')
			return data
		})
		const seen = [vi.fn(), vi.fn(), vi.fn(), vi.fn(), vi.fn(), vi.fn()]
		const off = seen.map((fn, i) => queue.subscribe(i + 10, i === 5 ? 'md' : 'sm', fn))
		await vi.waitFor(() => {
			for (const fn of seen) expect(fn).toHaveBeenCalledOnce()
		})
		expect(grouped).toHaveBeenCalledTimes(1)
		expect(grouped.mock.calls[0][1]).toEqual([10, 11, 12, 13])
		expect(single.mock.calls.map((call) => call[1])).toEqual([14, 15])
		for (const [i, fn] of seen.entries()) {
			if (i === 2) expect(fn).toHaveBeenCalledWith('')
			else expect(fn).toHaveBeenCalledWith(expect.stringMatching(/^blob:/))
		}
		queue.retryFailed()
		await vi.waitFor(() => expect(seen[2]).toHaveBeenCalledTimes(2))
		expect(single.mock.calls.at(-1)?.[1]).toBe(12)
		for (const close of off) close()
		leave()
	})

	it('discards individual late parts without cancelling siblings and aborts a fully unused group', async () => {
		const { queue, leave } = library()
		vi.spyOn(service, 'groupedPreviews').mockReturnValue(true)
		let complete!: (data: FormData) => void
		const batch = vi
			.spyOn(service, 'previewSet')
			.mockImplementation(() => new Promise<FormData>((resolve) => (complete = resolve)))
		const callbacks = [vi.fn(), vi.fn(), vi.fn(), vi.fn()]
		const close = callbacks.map((fn, i) => queue.subscribe(i + 1, 'lg', fn))
		await Promise.resolve()
		const signal = batch.mock.calls[0][2]
		close[0]()
		queue.evict(2)
		expect(signal.aborted).toBe(false)
		const data = new FormData()
		for (const id of ['1', '2', '3', '4']) data.append(id, picture, 'preview.jpg')
		complete(data)
		await vi.waitFor(() => expect(callbacks[3]).toHaveBeenCalledOnce())
		expect(callbacks[0]).not.toHaveBeenCalled()
		expect(callbacks[1].mock.calls).toEqual([['']])
		expect(callbacks[2]).toHaveBeenCalledWith(expect.stringMatching(/^blob:/))
		for (const off of close) off()
		const one = queue.subscribe(1, 'lg', vi.fn())
		const two = queue.subscribe(2, 'lg', vi.fn())
		await Promise.resolve()
		const nextSignal = batch.mock.calls[1][2]
		one()
		expect(nextSignal.aborted).toBe(false)
		two()
		expect(nextSignal.aborted).toBe(true)
		complete(data)
		leave()
	})

	it('drops every returned byte when the account changes', async () => {
		const { queue, life, leave } = library()
		vi.spyOn(service, 'groupedPreviews').mockReturnValue(true)
		const data = new FormData()
		for (const id of ['1', '2']) data.append(id, picture, 'preview.jpg')
		const batch = vi.spyOn(service, 'previewSet').mockResolvedValue(data)
		const create = vi.spyOn(URL, 'createObjectURL')
		const receive = vi.fn()
		queue.subscribe(1, 'lg', receive)
		queue.subscribe(2, 'lg', receive)
		await Promise.resolve()
		life.abort()
		await Promise.resolve()
		expect(batch.mock.calls[0][2].aborted).toBe(true)
		expect(create).not.toHaveBeenCalled()
		expect(receive.mock.calls).toEqual([[''], ['']])
		leave()
	})
})
