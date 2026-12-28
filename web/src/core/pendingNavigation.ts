// WebKit can resolve a late module import between beforeunload and pagehide.
// GETs started by a newly mounted view in that interval fail before the HTTP
// request leaves the document. Wait only when there is an actual navigation.
// Do not stop ongoing work or replay a write if the user decides to stay.
export class PendingNavigation {
	wait?: Promise<boolean>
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
