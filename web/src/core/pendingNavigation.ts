import type { QueryClient } from '@tanstack/svelte-query'

// WebKit can resolve a late module import between beforeunload and pagehide.
// GETs started by a newly mounted view in that interval fail before the HTTP
// request leaves the document. Wait only when there is an actual navigation.
// Do not stop ongoing work or replay a write if the user decides to stay.
export class PendingNavigation {
	wait?: Promise<boolean>
	// Chained queries can also start a second request (for example provider
	// followed by avatar) while the old document is being torn down. Watch
	// only during pending queries, without scanning the cache or installing
	// a permanent beforeunload listener on every page.
	watch(client: QueryClient, lifetime: AbortSignal) {
		if (typeof window === 'undefined' || lifetime.aborted) return
		const active = new Set<object>()
		const leaving = () => this.begin(lifetime)
		// Run before bubble handlers that may release a deferred response.
		const capture = { capture: true }
		const stop = client.getQueryCache().subscribe((event) => {
			if (event.type !== 'updated' && event.type !== 'removed') return
			if (event.type === 'updated' && event.query.state.fetchStatus === 'fetching') {
				if (!active.size) window.addEventListener('beforeunload', leaving, capture)
				active.add(event.query)
			} else if (active.delete(event.query) && !active.size) {
				window.removeEventListener('beforeunload', leaving, capture)
			}
		})
		lifetime.addEventListener(
			'abort',
			() => {
				stop()
				if (active.size) window.removeEventListener('beforeunload', leaving, capture)
				active.clear()
			},
			{ once: true },
		)
	}

	begin(lifetime: AbortSignal) {
		if (this.wait || lifetime.aborted) return
		this.wait = new Promise((resolve) => {
			const listeners = new AbortController()
			const opts = { signal: listeners.signal }
			const finish = (active: boolean) => {
				listeners.abort()
				clearTimeout(timer)
				if (active) this.wait = undefined
				resolve(active)
			}
			// A cancelled leave prompt or failed navigation has no pagehide.
			const timer = setTimeout(() => finish(true), 1200)
			window.addEventListener(
				'pagehide',
				(event) => {
					if (!event.persisted) return finish(false)
					// Back-forward cache. A timer may fire before pageshow on resume.
					clearTimeout(timer)
				},
				opts,
			)
			window.addEventListener(
				'pageshow',
				(event) => {
					if (event.persisted) finish(true)
				},
				opts,
			)
			lifetime.addEventListener('abort', () => finish(false), opts)
		})
	}
}
