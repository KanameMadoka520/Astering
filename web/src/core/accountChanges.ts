// The .81 browser shares our HttpOnly cookie. Its lock name must remain
// stable for as long as old tabs can rotate that same credential.
export const refreshLock = 'vikunja-token-refresh'
const key = 'astering.session.change'
const legacy = 'token'
const channelName = 'astering.session'

function read(id: string) {
	try {
		return localStorage.getItem(id)
	} catch {
		return undefined
	}
}

// A storage notification can arrive *after* a queued login has obtained the
// lock. Recheck the stamp synchronously before sending cookie-changing calls.
export function exclusive<T>(op: () => Promise<T>, signal?: AbortSignal): Promise<T> {
	const revision = read(key)
	const run = () => {
		signal?.throwIfAborted()
		if (revision !== read(key)) throw new DOMException('Session changed', 'AbortError')
		return op()
	}
	if (!navigator.locks) return run()
	return signal
		? navigator.locks.request(refreshLock, { signal }, run)
		: navigator.locks.request(refreshLock, run)
}

// Compare only, never adopt or send the previous client's access token.
// A rotation, account change or logout during the request invalidates the guard.
export function watchLogin() {
	const revision = read(key)
	const previous = read(legacy)
	return (matches?: (value: string) => boolean) =>
		revision === read(key) && previous === read(legacy) && (!previous || !matches || matches(previous))
}
export type LoginGuard = ReturnType<typeof watchLogin>

// Only authoritative session or account rejections may affect other tabs.
// 16004 lost a cookie rotation, 16005 has no cookie. Neither proves revocation.
export function loginNotice({ status, code }: { status: number; code?: number }) {
	if (status === 401 && (code === 16002 || code === 16003)) return 'expired'
	if (status !== 412) return
	switch (code) {
		case 1012:
			return 'pending'
		case 1020:
			return 'disabled'
		case 1031:
			return 'bot'
		case 1040:
			return 'locked'
	}
}
export type LoginNotice = NonNullable<ReturnType<typeof loginNotice>>

function stamp() {
	// No identity, credential, email, timing or device information is shared.
	return [...crypto.getRandomValues(new Uint32Array(4))].map((n) => n.toString(16).padStart(8, '0')).join('')
}

type AccountChange = 'clear' | 'switch'

export function accountChanges(
	invalidate: (change: AccountChange) => void,
	sameSession: (value: string) => boolean,
) {
	const lifetime = new AbortController()
	const options = { signal: lifetime.signal }
	let seen = read(key)
	let legacyPresent = !!read(legacy)
	let resuming: LoginGuard | undefined
	let channel: BroadcastChannel | undefined
	const receive = (next: string | null | undefined) => {
		if (next !== undefined && next === seen) return
		seen = next
		legacyPresent = !!read(legacy)
		invalidate(next && /^switch:[a-f0-9]{32}$/.test(next) ? 'switch' : 'clear')
	}
	try {
		channel = new BroadcastChannel(channelName)
		channel.onmessage = ({ data }) => {
			// Old messages carried a reason alone. A current message and its
			// storage event share one stamp, regardless of delivery order.
			if (typeof data?.stamp === 'string') {
				const latest = read(key)
				if (latest && latest !== data.stamp) return
				receive(data.stamp)
			} else if (data === 'ended' || data === 'signed-in') {
				if (read(key)) check()
				else invalidate('clear')
			}
		}
	} catch {
		// WebViews and partitioned browser contexts can deny this constructor.
	}
	const check = (resumed = false) => {
		const next = read(key)
		if (next === undefined) {
			if (resumed) invalidate('clear')
			return
		}
		if (next !== seen) return receive(next)
		// When an old tab still exists, visibility can change before /user
		// has verified the cookie. Only defer the exact pending login.
		if (resuming?.()) return
		// .81 may rotate its JWT without changing the user or login.
		// Never adopt the token or forward it anywhere.
		const token = read(legacy)
		const removed = legacyPresent && !token
		legacyPresent = !!token
		if (removed || (token && !sameSession(token))) invalidate('clear')
	}
	window.addEventListener(
		'storage',
		(event) => {
			if (event.key !== key && event.key !== legacy && event.key !== null) return
			try {
				if (event.storageArea !== localStorage) return
			} catch {
				return
			}
			if (event.key === null) {
				seen = read(key)
				legacyPresent = !!read(legacy)
				invalidate('clear')
			} else check()
		},
		options,
	)
	document.addEventListener(
		'visibilitychange',
		() => {
			if (!document.hidden) check()
		},
		options,
	)
	window.addEventListener(
		'pageshow',
		(event) => {
			if (!event.persisted) return
			// A suspended document can miss both event streams entirely.
			check(true)
		},
		options,
	)
	function announce(clearDesktop: boolean, change: AccountChange = 'clear') {
		const id = (change === 'switch' ? 'switch:' : '') + stamp()
		seen = id
		legacyPresent = false
		try {
			// Explicit sign-in/out changes the cookie shared with .81.
			// Clear its obsolete credentials, never publish our new JWT.
			localStorage.removeItem(legacy)
			if (clearDesktop) localStorage.removeItem('desktopOAuthRefreshToken')
		} catch {
			/* No persistent storage is available here. */
		}
		try {
			// Publish only after legacy credentials can no longer pin a resume to an old login.
			localStorage.setItem(key, id)
		} catch {
			/* Fall back to the live channel. */
		}
		try {
			channel?.postMessage({ stamp: id })
		} catch {
			/* Storage notification already attempted. */
		}
	}
	return {
		resume() {
			const unchanged = watchLogin()
			resuming = unchanged
			return {
				unchanged,
				finish() {
					if (resuming === unchanged) resuming = undefined
				},
			}
		},
		reject(unchanged: LoginGuard, source: 'live' | 'resume') {
			if (!unchanged(source === 'live' ? sameSession : undefined)) return
			// A rejected cookie on a fresh page cannot invalidate the desktop
			// client's independent OAuth grant or a different signed-in tab.
			if (read('desktopOAuthRefreshToken') || (source === 'resume' && !read(legacy))) return
			announce(false)
		},
		publish(change: AccountChange = 'clear') {
			announce(true, change)
		},
		close() {
			lifetime.abort()
			channel?.close()
		},
	}
}
