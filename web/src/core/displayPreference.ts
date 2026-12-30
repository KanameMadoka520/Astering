import { cloudValue, saveCloud, seedCloud, watchCloud } from './cloudPreferences'
import type { Session } from './session'

export function displayPreference<T extends string>(
	session: Session,
	key: string,
	values: readonly T[],
	fallback: T,
	legacyKey?: string,
) {
	const decode = (value: unknown) => values.find((item) => item === value) ?? fallback
	if (legacyKey && !session.guest && !session.signal.aborted && cloudValue(session, key) === undefined) {
		try {
			const stored = localStorage.getItem('astering.ui.' + legacyKey)
			const previous = values.find((item) => item === stored)
			if (previous !== undefined) seedCloud(session, key, previous)
		} catch {
			// Old browser storage may be unavailable.
		}
	}
	let local = fallback
	const load = () => (session.guest ? local : decode(cloudValue(session, key)))
	return {
		load,
		watch: (update: (value: T) => void) => watchCloud(session, key, (value) => update(decode(value))),
		save(value: T) {
			if (session.signal.aborted) return load()
			if (session.guest) local = value
			else saveCloud(session, key, value)
			return load()
		},
	}
}
