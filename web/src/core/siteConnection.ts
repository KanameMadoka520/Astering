import { fromStore, writable } from 'svelte/store'

type Listener = (online: boolean) => void

// navigator.onLine describes the browser's network heuristic. A local
// Astering deployment can be usable on a network with no internet route.
// This signal never authorizes a write or marks cached records as verified.
export class SiteConnection {
	private generation = 0
	private active: boolean
	private readonly state
	private readonly listeners = new Set<Listener>()

	constructor(
		private readonly signal: AbortSignal,
		events: EventTarget | undefined = globalThis.window,
		private readonly hint = () => globalThis.navigator?.onLine !== false,
	) {
		this.active = hint()
		this.state = fromStore(writable(this.active))
		const change = () => {
			this.generation++
			this.set(hint())
		}
		if (events?.addEventListener && !signal.aborted) {
			events.addEventListener('online', change, { signal })
			events.addEventListener('offline', change, { signal })
			signal.addEventListener('abort', () => this.listeners.clear(), { once: true })
		}
	}

	get online() {
		return this.state.current
	}

	// Only new, authenticated API reads can override a negative network hint.
	// An in-flight response from before an offline event belongs to the old link.
	get epoch() {
		return this.generation
	}
	received(epoch: number, response: Response) {
		if (this.active || epoch !== this.generation || this.signal.aborted) return
		if (
			!response.ok ||
			response.redirected ||
			!/^application\/json(?:\s*;|$)/i.test(response.headers.get('content-type') ?? '')
		)
			return
		this.set(true)
	}
	failed(epoch: number, error: unknown) {
		if (epoch !== this.generation || this.signal.aborted || this.hint() || !(error instanceof TypeError))
			return
		this.generation++
		this.set(false)
	}

	listen(notify: Listener, lifetime?: AbortSignal) {
		const stop = () => {
			this.listeners.delete(notify)
			lifetime?.removeEventListener('abort', stop)
		}
		if (!this.signal.aborted && !lifetime?.aborted) {
			this.listeners.add(notify)
			lifetime?.addEventListener('abort', stop, { once: true })
		}
		return stop
	}

	private set(online: boolean) {
		if (this.active === online || this.signal.aborted) return
		this.active = online
		this.state.current = online
		for (const notify of this.listeners) notify(online)
	}
}
