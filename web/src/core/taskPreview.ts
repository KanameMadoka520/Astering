import { QueryObserver } from '@tanstack/svelte-query'
import { taskAttachmentsPreview } from '@sdk/sdk.gen'
import type { TaskAttachment } from '@sdk/types.gen'
import { rasterPreview } from './animatedImage'
import type { Session } from './session'

// A card, its open detail and its text can show the same preview. Share it
// only while it is on this page. A new viewer after the last release must
// revalidate with the server, including when the HTTP cache has the bytes.
export async function taskPreview(
	session: Session,
	task: number,
	attachment: TaskAttachment,
	lifetime: AbortSignal,
	width: 'sm' | 'xl' = 'xl',
) {
	const { id, file } = attachment
	if (!task || !id) throw new TypeError('Missing task attachment')
	session.signal.throwIfAborted()
	lifetime.throwIfAborted()
	const queryKey = ['task-image', task, id, file?.id, file?.created, file?.size, session.site.epoch, width]
	const queries = session.cache.getQueryCache()
	const mounted = queries.find({ queryKey, exact: true })
	const options = {
		queryKey,
		gcTime: 0,
		staleTime: mounted?.getObserversCount() && mounted.state.status === 'success' ? Infinity : 0,
		retry: false,
		queryFn: async ({ signal }: { signal: AbortSignal }) => {
			const { data } = await taskAttachmentsPreview({
				client: session.client,
				path: { task, attachment: id },
				query: { size: width },
				parseAs: 'blob',
				cache: 'no-cache',
				signal,
			})
			if (!rasterPreview(data)) throw new TypeError('Invalid task preview')
			return data
		},
	}
	// The last observer also cancels a pending download. An individual
	// unmount must not cancel the request that a second viewer still needs.
	const observer = new QueryObserver(session.cache, { ...options, enabled: false })
	const stop = observer.subscribe(() => {})
	function release() {
		lifetime.removeEventListener('abort', release)
		session.signal.removeEventListener('abort', release)
		stop()
	}
	lifetime.addEventListener('abort', release, { once: true })
	session.signal.addEventListener('abort', release, { once: true })
	try {
		const image = await session.cache.fetchQuery(options)
		session.signal.throwIfAborted()
		lifetime.throwIfAborted()
		return image
	} catch (error) {
		release()
		throw error
	}
}
