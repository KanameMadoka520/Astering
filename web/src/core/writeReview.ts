import type { Session } from './session'

// For operations without a server-side idempotency receipt. A marker can
// require a fresh read, never authorize a retry or prove a write succeeded.
type Action = ['duplicate-task', number] | ['create-project', string, string, number]
const pending = new WeakMap<Session, Set<string>>()

export async function writeReview(session: Session, action: Action) {
	const key = JSON.stringify(action)
	const name = await session.reviewMarker(key).catch(() => undefined)
	session.check()
	let keys = pending.get(session)
	if (!keys) pending.set(session, (keys = new Set()))
	const markers = keys
	let saved = false
	function required() {
		if (name) {
			try {
				saved = sessionStorage.getItem(name) !== null
				if (saved) markers.add(key)
			} catch {
				saved = false
			}
		}
		return markers.has(key)
	}
	return {
		required,
		get saved() {
			return saved
		},
		// Record the intent before dispatch. A reload can interrupt even
		// the error handler that would otherwise record the missing reply.
		begin() {
			session.check()
			if (required()) return false
			markers.add(key)
			if (name) {
				try {
					sessionStorage.setItem(name, '1')
					saved = true
				} catch {
					saved = false
				}
			}
			return true
		},
		finish() {
			if (session.signal.aborted) return
			markers.delete(key)
			if (name) {
				try {
					sessionStorage.removeItem(name)
				} catch {
					// An old marker can only cause another review.
				}
			}
		},
	}
}

export type WriteReview = Awaited<ReturnType<typeof writeReview>>
