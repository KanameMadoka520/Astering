import type { Session } from '../core/session'

// This is a private response optimization, not an HTTP cache. Keep one
// in-memory index per live session and pair each GET with the exact snapshot it
// offered, even if a newer request for another page has finished in between.
const key = 'x-astering-drive-index'
const indexes = new WeakMap<Session, { version: string; names: string[] }>()
export function categoryIndex(session: Session) {
	const pinned = indexes.get(session)
	return {
		headers: { [key]: pinned?.version ?? 'accept' },
		complete(headers: Headers, names: string[]) {
			const version = headers.get(key)
			if (session.signal.aborted) throw new DOMException('Session ended', 'AbortError')
			if (version === 'unchanged') {
				if (!pinned || names.length) throw new Error('Unmatched category response')
				return pinned.names
			}
			// Old servers and intermediaries without this feature send full results.
			if (indexes.get(session) === pinned) {
				if (version && /^[\da-f]{64}$/.test(version) && names.length) {
					indexes.set(session, { version, names })
				} else indexes.delete(session)
			}
			return names
		},
	}
}
