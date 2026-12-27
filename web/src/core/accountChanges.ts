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

function stamp() {
	// No identity, credential, email, timing or device information is shared.
	return [...crypto.getRandomValues(new Uint32Array(4))].map((n) => n.toString(16).padStart(8, '0')).join('')
}

export function accountChanges(invalidate: () => void, sameSession: (value: string) => boolean) {
	const lifetime = new AbortController()
	const options = { signal: lifetime.signal }
	let seen = read(key)
	let legacyPresent = !!read(legacy)
	let channel: BroadcastChannel | undefined
	const receive = (next: string | null | undefined) => {
		if (next !== undefined && next === seen) return
		seen = next
		legacyPresent = !!read(legacy)
		invalidate()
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
			} else if (data === 'ended' || data === 'signed-in') invalidate()
		}
	} catch {
		// WebViews and partitioned browser contexts can deny this constructor.
	}
	const check = (resumed = false) => {
		const next = read(key)
		if (next === undefined) {
			if (resumed) invalidate()
			return
		}
		if (next !== seen) return receive(next)
		// .81 may rotate its JWT without changing the user or login.
		// Never adopt the token or forward it anywhere.
		const token = read(legacy)
		const removed = legacyPresent && !token
		legacyPresent = !!token
		if (removed || (token && !sameSession(token))) invalidate()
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
				invalidate()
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
	return {
		publish() {
			const id = stamp()
			seen = id
			legacyPresent = false
			try {
				localStorage.setItem(key, id)
			} catch {
				/* Fall back to the live channel. */
			}
			try {
				// Explicit sign-in/out changes the cookie shared with .81.
				// Clear its obsolete credentials, never publish our new JWT.
				localStorage.removeItem(legacy)
				localStorage.removeItem('desktopOAuthRefreshToken')
			} catch {
				/* No persistent storage is available here. */
			}
			try {
				channel?.postMessage({ stamp: id })
			} catch {
				/* Storage notification already attempted. */
			}
		},
		close() {
			lifetime.abort()
			channel?.close()
		},
	}
}
