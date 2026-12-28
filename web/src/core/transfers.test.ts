import { beforeEach, afterEach, describe, it, expect, vi } from 'vitest'
import { resource, Transfers, metrics, type Transfer, describe as label } from './transfers'

const image = { kind: 'image', id: 53 } as const
function delayed(cancel = vi.fn()) {
	let sink!: ReadableStreamDefaultController<Uint8Array>
	const stream = new ReadableStream<Uint8Array>({
		start(controller) {
			sink = controller
		},
		cancel,
	})
	return { sink, response: (headers: HeadersInit = {}) => new Response(stream, { headers }) }
}
const step = async (t: number) => vi.advanceTimersByTimeAsync(t)

describe('network status', () => {
	beforeEach(() => vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] }))
	afterEach(() => vi.useRealTimers())
	it('never sends filenames, UUIDs, search clauses, query data or credentials to a label', () => {
		expect(resource('ai/conversations/abc?query=private')).toEqual({ kind: 'chat' })
		expect(resource('drive/files/53/preview?name=private')).toEqual(image)
		expect(resource('projects/6/views/5/tasks?filter=private')).toEqual({ kind: 'board', id: 6 })
		expect(resource('projects/reserved/versions')).toEqual({ kind: 'history', id: undefined })
		expect(resource('avatar/private')).toEqual({ kind: 'avatar' })
		expect(resource('ai/conversations/123/stream')).toBeUndefined()
		expect(resource('user/token/refresh')).toBeUndefined()
		expect(resource('notifications')).toBeUndefined()
		expect(label(image, true)).toBe('图片 #53')
	})
	it('reports actual SDK resources without persisting user-supplied route or query text', () => {
		const routes = [
			['projects/9/views/64/buckets/tasks?filter=private', '看板栏目与任务 #64'],
			['projects/9/announcement', '项目公告 #9'],
			['projects/9/users/search?s=private', '项目成员 #9'],
			['tasks/calendar', '日历'],
			['tasks/31/attachments', '任务附件 #31'],
			['tasks/31/routine/history?from=private', '打卡记录 #31'],
			['tasks/31/time-entries', '工时记录'],
			['drive/files/3/usages', '文件引用 #3'],
			['user/storage/files', '空间用量'],
			['notes/live-connections', '语音连接'],
			['notes/3/segments', '语音分段 #3'],
			['compass/spaces/8/entries?kind=private', '星图内容 #8'],
			['compass/spaces/8/images/private', '图片'],
			['ai/settings', '模型连接'],
			['ai/automations/private/runs/private', '执行记录'],
			['ai/conversations/private/export?format=md', '会话导出'],
		]
		for (const [path, expected] of routes) {
			const entry = resource(path)!
			expect(label(entry, true)).toBe(expected)
			expect(label(entry, false)).not.toContain('private')
			expect(JSON.stringify(entry)).not.toContain('private')
		}
		expect(resource('ai/conversations/private/events')).toBeUndefined()
	})
	it('does not replace quick JSON responses or report fast requests', async () => {
		const net = new Transfers(),
			fn = vi.fn()
		const stop = net.subscribe(fn)
		const r = new Response('{}', { headers: { 'content-type': 'application/json', 'content-length': '2' } })
		expect(await net.track(image, new AbortController().signal, async () => r)).toBe(r)
		await step(3000)
		expect(fn).not.toHaveBeenCalled()
		stop()
	})
	it('preserves bytes, validators and MIME, measures progress and clears stale speed after stalls', async () => {
		const net = new Transfers(),
			part = delayed()
		let rows: Transfer[] = []
		net.subscribe((data) => (rows = data))
		const r = await net.track(image, new AbortController().signal, async () =>
			part.response({ 'content-length': '8', etag: '"ok"', 'content-type': 'image/png' }),
		)
		expect(r.headers.get('etag')).toBe('"ok"')
		const done = r.blob()
		await step(1199)
		expect(rows.length).toBe(0)
		await step(1)
		expect(rows[0].received).toBe(0)
		part.sink.enqueue(new Uint8Array([0, 1]))
		await step(500)
		part.sink.enqueue(new Uint8Array([2, 3]))
		await step(500)
		expect(metrics(rows[0], performance.now())).toEqual({ rate: '4 B/s', percent: 50, total: 8 })
		await step(2500)
		expect(metrics(rows[0], performance.now()).rate).toBeUndefined()
		part.sink.enqueue(new Uint8Array([4, 5, 6, 7]))
		part.sink.close()
		const blob = await done
		expect(blob.type).toBe('image/png')
		expect([...new Uint8Array(await blob.arrayBuffer())]).toEqual([0, 1, 2, 3, 4, 5, 6, 7])
		expect(rows).toEqual([])
	})
	it('fences the response after sign-out and reports no total for content-encoded bytes', async () => {
		const cancel = vi.fn(),
			part = delayed(cancel),
			life = new AbortController(),
			net = new Transfers()
		let rows: Transfer[] = []
		net.subscribe((data) => (rows = data))
		const r = await net.track(image, life.signal, async () =>
			part.response({ 'content-length': '3', 'content-encoding': 'gzip' }),
		)
		const done = r.blob()
		part.sink.enqueue(new Uint8Array(8))
		await step(1200)
		expect(rows[0].received).toBe(8)
		expect(metrics(rows[0], performance.now()).percent).toBeUndefined()
		life.abort()
		await expect(done).rejects.toMatchObject({ name: 'AbortError' })
		expect(rows).toEqual([])
		expect(cancel).toHaveBeenCalledOnce()
	})
	it('removes just the failed or cancelled stream and can detach and resume a view', async () => {
		const a = delayed(),
			b = delayed(),
			net = new Transfers(),
			lifetime = new AbortController()
		let rows: Transfer[] = []
		const stop = net.subscribe((data) => (rows = data))
		const first = await net.track(image, lifetime.signal, async () => a.response())
		const second = await net.track(image, lifetime.signal, async () => b.response())
		await step(1200)
		expect(rows.length).toBe(2)
		await first.body!.cancel()
		expect(rows.length).toBe(1)
		stop()
		const next = vi.fn()
		net.subscribe(next)
		expect(next.mock.calls.at(-1)?.[0].length).toBe(1)
		b.sink.error(new Error('interrupted'))
		await expect(second.text()).rejects.toThrow('interrupted')
		expect(next.mock.calls.at(-1)?.[0]).toEqual([])
	})
})
