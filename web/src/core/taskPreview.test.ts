import { QueryClient } from '@tanstack/svelte-query'
import { afterEach, expect, it, vi } from 'vitest'
import { taskAttachmentsPreview } from '@sdk/sdk.gen'
import { taskPreview } from './taskPreview'
import type { Session } from './session'

vi.mock('@sdk/sdk.gen', () => ({ taskAttachmentsPreview: vi.fn() }))
const read = vi.mocked(taskAttachmentsPreview)
const picture = new Blob(['frame'], { type: 'image/gif' })
const result = { data: picture, request: new Request('http://127.0.0.1/'), response: new Response(picture) }
const file = { id: 8, file: { id: 10, size: 5 } }

function fixture() {
	const owner = new AbortController()
	const cache = new QueryClient()
	const site = { epoch: 0 }
	const session = { signal: owner.signal, cache, site } as Session
	const mount = (attachment = file) => {
		const life = new AbortController()
		return { close: () => life.abort(), ready: taskPreview(session, 12, attachment, life.signal) }
	}
	return { owner, site, cache, mount }
}

afterEach(() => vi.resetAllMocks())

it('shares a pending download and the mounted image, then revalidates even on an immediate reopen', async () => {
	const { mount, owner, cache } = fixture()
	let finish!: (value: typeof result) => void
	const pending = new Promise<typeof result>((resolve) => (finish = resolve))
	read.mockResolvedValue(result).mockReturnValueOnce(pending)
	const card = mount()
	const detail = mount()
	const canceled = expect(card.ready).rejects.toMatchObject({ name: 'AbortError' })
	card.close()
	expect(read.mock.calls[0]![0].signal?.aborted).toBe(false)
	finish(result)
	await canceled
	expect(await detail.ready).toBe(picture)
	const body = mount()
	expect(await body.ready).toBe(picture)
	expect(read).toHaveBeenCalledOnce()
	expect(read.mock.calls[0]![0].cache).toBe('no-cache')
	body.close()
	detail.close()
	expect(await mount().ready).toBe(picture)
	expect(read).toHaveBeenCalledTimes(2)
	owner.abort()
	await vi.waitFor(() => expect(cache.getQueryCache().getAll()).toHaveLength(0))
})

it('does not share a preview across accounts, a reconnect, a new file, or explicit invalidation', async () => {
	read.mockResolvedValue(result)
	const a = fixture()
	const b = fixture()
	await a.mount().ready
	await b.mount().ready
	await a.cache.invalidateQueries({ queryKey: ['task-image', 12] })
	await a.mount().ready
	a.site.epoch++
	await a.mount().ready
	await a.mount({ ...file, file: { ...file.file, id: 11 } }).ready
	expect(read).toHaveBeenCalledTimes(5)
	a.owner.abort()
	b.owner.abort()
})

it('cancels the download when the last visible use disappears', async () => {
	read.mockReturnValue(new Promise<never>(() => {}))
	const { mount } = fixture()
	const only = mount()
	const failure = expect(only.ready).rejects.toBeDefined()
	only.close()
	await failure
	expect(read.mock.calls[0]![0].signal?.aborted).toBe(true)
})
