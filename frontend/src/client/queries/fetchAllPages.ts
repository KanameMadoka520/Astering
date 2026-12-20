export type Page<T> = {items?: T[] | null, total_pages?: number}

type PageOptions = {
	signal?: AbortSignal
	// Only for independently addressable, numbered pages. Do not fan out cursor queries.
	batchSize?: 2 | 3
	// Opt in per query: existing callers retain their retry policy unchanged.
	retryPage?: (failureCount: number, cause: unknown) => boolean
}

async function retryDelay(signal?: AbortSignal) {
	signal?.throwIfAborted()
	await new Promise<void>((resolve, reject) => {
		const abort = () => {
			clearTimeout(timer)
			reject(signal?.reason ?? new DOMException('Aborted', 'AbortError'))
		}
		const timer = setTimeout(() => {
			signal?.removeEventListener('abort', abort)
			resolve()
		}, 1000)
		signal?.addEventListener('abort', abort, {once: true})
	})
}

async function readPage<T>(fetchPage: (page: number) => Promise<Page<T>>, page: number, options: PageOptions) {
	for (let failures = 0; ; failures++) {
		options.signal?.throwIfAborted()
		try {
			return await fetchPage(page)
		} catch (cause) {
			options.signal?.throwIfAborted()
			if (failures >= 1 || !options.retryPage?.(failures, cause)) throw cause
			await retryDelay(options.signal)
		}
	}
}

export async function fetchAllPages<T>(fetchPage: (page: number) => Promise<Page<T>>, options: PageOptions = {}): Promise<T[]> {
	const items: T[] = []
	let pages = 1
	for (let page = 1; page <= pages;) {
		const count = Math.min(options.batchSize ?? 1, pages - page + 1)
		const batch = Array.from({length: count}, (_, index) => readPage(fetchPage, page + index, options))
		// Drain in-flight requests before propagating a failure. Never commit a partial list.
		const results = await Promise.allSettled(batch)
		options.signal?.throwIfAborted()
		for (const result of results) {
			if (result.status === 'rejected') throw result.reason
			items.push(...(result.value.items ?? []))
			pages = result.value.total_pages ?? 1
		}
		page += count
	}
	return items
}
