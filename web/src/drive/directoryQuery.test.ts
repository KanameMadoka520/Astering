import { QueryClient } from '@tanstack/svelte-query'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Session } from '../core/session'
import { criteria } from './model'
import { directoryQuery } from './service'

const { read } = vi.hoisted(() => ({ read: vi.fn() }))
vi.mock('@sdk/sdk.gen', () => ({ driveList: read }))

function owner() {
	const life = new AbortController()
	const session = {
		cache: new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: 8000 } } }),
		signal: life.signal,
		check: () => life.signal.throwIfAborted(),
	} as Session
	return { session, end: () => life.abort() }
}
const response = (name: string) => ({
	data: { categories: [name], files: [] },
	response: { headers: new Headers() },
})
afterEach(() => {
	read.mockReset()
})

describe('Drive entry and mounted directory', () => {
	it.each([
		'',
		'page=3&show=pinned&category=会议&images=true',
		'page=-1&show=trash&search=notes',
		'show=trash&file=93&search=ignored',
	])('shares the original normalized scope for %s', async (scope) => {
		const { session } = owner()
		const direct = new URLSearchParams(scope)
		const onArrival = directoryQuery(session, direct)
		const onMount = directoryQuery(session, criteria(direct))
		expect(onArrival.queryKey).toEqual(onMount.queryKey)
		expect(onArrival.gcTime).toBe(8000)
		direct.set('file', '87')
		expect(directoryQuery(session, direct).queryKey).not.toEqual(onMount.queryKey)
		read.mockResolvedValue(response('Inbox'))
		const started = session.cache.prefetchQuery(onArrival)
		const result = await session.cache.fetchQuery(onMount)
		await started
		expect(result.categories).toEqual(['Inbox'])
		expect(read).toHaveBeenCalledTimes(1)
		expect(read.mock.calls[0][0].query).toEqual(onMount.queryKey[2])
		session.cache.clear()
	})
	it('discards a delayed private directory after signing out', async () => {
		const first = owner(),
			second = owner()
		const filter = new URLSearchParams('show=pinned')
		let resolve!: (value: ReturnType<typeof response>) => void
		const job = new Promise((done) => {
			resolve = done
		})
		read.mockReturnValueOnce(job).mockResolvedValueOnce(response('Second'))
		const query = directoryQuery(first.session, filter)
		const pending = first.session.cache.prefetchQuery(query)
		first.end()
		const result = await second.session.cache.fetchQuery(directoryQuery(second.session, filter))
		resolve(response('First'))
		await pending
		expect(result.categories).toEqual(['Second'])
		expect(first.session.cache.getQueryData(query.queryKey)).toBeUndefined()
		expect(second.session.cache.getQueryData(query.queryKey)).toBe(result)
		first.session.cache.clear()
		second.session.cache.clear()
	})
})
