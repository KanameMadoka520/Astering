import {CancelledError, QueryCache, QueryClient} from '@tanstack/vue-query'

import {isRequestContextAbort} from '@/client/requestContext'
import {error} from '@/message'

// Repeating a denied or invalid request only adds another round trip on a slow connection.
// Transport failures and temporary server failures still get one automatic retry.
export function retryRead(failureCount: number, cause: unknown): boolean {
	if (failureCount >= 1 || cause instanceof CancelledError || isRequestContextAbort(cause)) return false
	const status = (cause as {status?: unknown} | null)?.status
	return typeof status !== 'number' || status === 408 || status >= 500
}

// Paging handles transient failures inside the failed page only. Respect a
// client's more restrictive read policy even with the outer retry disabled.
export function retryPage(failureCount: number, cause: unknown): boolean {
	const policy = queryClient.getDefaultOptions().queries?.retry
	if (!retryRead(failureCount, cause) || policy === false || policy === 0) return false
	return typeof policy !== 'function' || policy === retryRead || policy(failureCount, cause as Error)
}

export const queryClient = new QueryClient({
	queryCache: new QueryCache({
		onError: (cause, query) => {
			if (query.meta?.handlesError) return
			if (cause instanceof CancelledError || isRequestContextAbort(cause)) return
			error(cause)
		},
	}),
	defaultOptions: {
		queries: {
			staleTime: 60_000,
			retry: retryRead,
			refetchOnWindowFocus: false,
		},
		mutations: {
			retry: false,
		},
	},
})
