// This only schedules renewal of a credential issued by the server.
// Authorization, revocation and permissions are rechecked server-side.
export function linkLifetime(token: string, project: number, share: number, hash: string): number {
	try {
		const claims = JSON.parse(atob(token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/')))
		if (claims.type !== 2 || claims.id !== share || claims.project_id !== project || claims.hash !== hash)
			return 0
		if (!Number.isSafeInteger(claims.exp) || !Number.isSafeInteger(claims.iat)) return 0
		const ms = (claims.exp - claims.iat) * 1000
		return Number.isSafeInteger(ms) && ms > 0 ? ms : 0
	} catch {
		return 0
	}
}

// Compute deadlines from the lifetime rather than comparing the server's wall clock
// with the user's clock. Hidden/offline pages do not poll or renew in the background.
export function watchGuest(
	signal: AbortSignal,
	lifetime: number,
	refresh: () => Promise<number>,
	expire: () => void,
	site?: import('../core/siteConnection').SiteConnection,
) {
	const advance = (duration: number) => Date.now() + duration - Math.min(5 * 60_000, duration / 4)
	let next = advance(lifetime),
		retry = 5000
	let timer: number | undefined
	let pending = false
	function schedule() {
		clearTimeout(timer)
		if (pending || signal.aborted || document.hidden || !(site?.online ?? navigator.onLine)) return
		const wait = next - Date.now()
		if (wait <= 0) void renew()
		else timer = window.setTimeout(schedule, Math.min(wait, 2_000_000_000))
	}
	async function renew() {
		pending = true
		try {
			const duration = await refresh()
			if (signal.aborted) return
			if (!duration) {
				expire()
				return
			}
			retry = 5000
			next = advance(duration)
		} catch {
			// A temporary outage must not revoke a still usable link.
			next = Date.now() + retry
			retry = Math.min(retry * 2, 60_000)
		} finally {
			pending = false
		}
		schedule()
	}
	document.addEventListener('visibilitychange', schedule, { signal })
	if (site) site.listen(schedule)
	else {
		window.addEventListener('online', schedule, { signal })
		window.addEventListener('offline', schedule, { signal })
	}
	signal.addEventListener('abort', () => clearTimeout(timer), { once: true })
	schedule()
}
