import type { Session } from '../core/session'

const channels = new WeakMap<Session, Promise<BroadcastChannel | undefined>>()
const changed = 1

function channel(session: Session) {
	if (session.signal.aborted || session.guest || typeof BroadcastChannel === 'undefined') return
	let pending = channels.get(session)
	if (!pending) {
		pending = session
			.notebookChannel()
			.then((name) => {
				if (!name || session.signal.aborted) return
				const port = new BroadcastChannel(name)
				session.signal.addEventListener('abort', () => port.close(), { once: true })
				return port
			})
			.catch(() => undefined)
		channels.set(session, pending)
	}
	return pending
}

export function notifyNotebook(session: Session) {
	void channel(session)?.then((port) => {
		if (!session.signal.aborted) port?.postMessage(changed)
	})
}

export function watchNotebook(session: Session, current: () => number, signal: AbortSignal) {
	const lifetime = AbortSignal.any([session.signal, signal])
	if (session.guest || lifetime.aborted) return
	const cache = session.cache
	const visible = () => !lifetime.aborted && !document.hidden && session.site.online
	let pending = false,
		reloading = false,
		loadedAt = -Infinity
	let timer: ReturnType<typeof setTimeout> | undefined
	const relevant = (query: { queryKey: readonly unknown[] }) => {
		const [resource, kind, id] = query.queryKey
		return (
			resource === 'notes' &&
			(kind === 'list' || (id === current() && (kind === 'record' || kind === 'segments')))
		)
	}
	async function refresh() {
		timer = undefined
		if (!pending || !visible()) return
		pending = false
		reloading = true
		loadedAt = performance.now()
		const filters = { type: 'active' as const, predicate: relevant }
		const overlapping = new Set(
			cache
				.getQueryCache()
				.findAll(filters)
				.filter((q) => q.state.fetchStatus === 'fetching'),
		)
		try {
			await cache.invalidateQueries(filters, { cancelRefetch: false })
			// A request sent before the change can return a valid older snapshot.
			// Let it finish and recheck only the queries that were already reading.
			if (overlapping.size && visible())
				await cache.refetchQueries(
					{ ...filters, predicate: (q) => overlapping.has(q) && relevant(q) },
					{ cancelRefetch: false },
				)
		} finally {
			reloading = false
			schedule()
		}
	}
	function schedule() {
		if (pending && !reloading && timer === undefined && visible())
			timer = setTimeout(() => void refresh(), Math.max(80, 900 - (performance.now() - loadedAt)))
	}
	function reconsider() {
		pending = true
		schedule()
	}
	function message(event: MessageEvent) {
		if (event.data === changed) reconsider()
	}
	window.addEventListener('focus', reconsider, { signal: lifetime })
	session.site.listen((online) => {
		if (online) reconsider()
	}, lifetime)
	window.addEventListener(
		'pageshow',
		(event) => {
			if (event.persisted) reconsider()
		},
		{ signal: lifetime },
	)
	document.addEventListener('visibilitychange', reconsider, { signal: lifetime })
	lifetime.addEventListener('abort', () => clearTimeout(timer), { once: true })
	void channel(session)?.then((port) => {
		if (!lifetime.aborted) port?.addEventListener('message', message, { signal: lifetime })
	})
}
