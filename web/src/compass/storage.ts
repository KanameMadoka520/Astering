// Match .81 origin-relative key names so existing writing drafts can be recovered.
import type { Session } from '../core/session'
export function identity(session: Session) {
	const id = session.user.id
	if (!id || !Number.isSafeInteger(id) || id < 1) throw new Error('Missing account')
	return encodeURIComponent('/api/v2') + ':' + id
}
export function compassStorageKey(kind: string, account: string, ...parts: (string | number)[]) {
	return ['tcymc-compass-' + kind + ':v1', account, ...parts].join(':')
}
export function readCompassStorage(key: string) {
	try {
		return localStorage.getItem(key)
	} catch {
		return null
	}
}
export function readCompassJson(key: string): unknown {
	try {
		return JSON.parse(readCompassStorage(key) ?? 'null')
	} catch {
		return null
	}
}
export function writeCompassStorage(key: string, value: string) {
	try {
		localStorage.setItem(key, value)
		return true
	} catch {
		return false
	}
}
export function removeCompassStorage(key: string) {
	try {
		localStorage.removeItem(key)
	} catch {
		/* Storage disabled by user. */
	}
}
export function lastCompassSpaceKey(namespace: string): string {
	return compassStorageKey('last-space', namespace)
}

export function readLastCompassSpace(session: Session): number {
	const key = localCompassKey(session, lastCompassSpaceKey(identity(session)))
	const value = Number(readCompassStorage(key))
	return Number.isInteger(value) && value > 0 ? value : 0
}

export function rememberCompassSpace(namespace: string, spaceId: number) {
	if (namespace === '' || spaceId <= 0) return
	writeCompassStorage(lastCompassSpaceKey(namespace), String(spaceId))
}

// ---------------------------------------------------------------------------
// Reading preferences
// ---------------------------------------------------------------------------

export const COMPASS_READING_FONTS = ['serif', 'sans'] as const
export type CompassReadingFont = (typeof COMPASS_READING_FONTS)[number]

export const COMPASS_READING_SIZES = ['small', 'medium', 'large'] as const
export type CompassReadingSize = (typeof COMPASS_READING_SIZES)[number]

export type CompassReadingPrefs = {
	font: CompassReadingFont
	size: CompassReadingSize
}

export const DEFAULT_COMPASS_READING_PREFS: CompassReadingPrefs = {
	font: 'serif',
	size: 'medium',
}

export function compassReadingPrefsKey(namespace: string): string {
	return compassStorageKey('reading', namespace)
}

export function parseCompassReadingPrefs(value: unknown): CompassReadingPrefs {
	const record = value && typeof value === 'object' ? (value as Record<string, unknown>) : {}
	return {
		font: (COMPASS_READING_FONTS as readonly unknown[]).includes(record.font)
			? (record.font as CompassReadingFont)
			: DEFAULT_COMPASS_READING_PREFS.font,
		size: (COMPASS_READING_SIZES as readonly unknown[]).includes(record.size)
			? (record.size as CompassReadingSize)
			: DEFAULT_COMPASS_READING_PREFS.size,
	}
}

// A normal logout keeps drafts. Invalidate this account's open editors only
// when the user explicitly requests removal, including .81 same-origin keys.
const namespaces = (userId: number) => [
	encodeURIComponent('/api/v2') + ':' + userId,
	encodeURIComponent(location.origin + '/api/v2') + ':' + userId,
]
const generation = (name: string) => 'draftLease-v1:' + encodeURIComponent(name)
const localFences = new Map<string, string>()
export function draftLease(session: Session) {
	const account = identity(session)
	const key = generation(account)
	const current = () => localFences.get(key) ?? readCompassStorage(key) ?? ''
	const recorded = current()
	return () => !session.signal.aborted && current() === recorded
}
export function localCompassKey(session: Session, key: string) {
	const other = key.replace(identity(session), namespaces(session.user.id!)[1]!)
	return readCompassStorage(key) === null && readCompassStorage(other) !== null ? other : key
}
function deviceKeys(userId: number) {
	if (!Number.isSafeInteger(userId) || userId <= 0) return []
	const prefixes = namespaces(userId).map((name) => compassStorageKey('draft', name) + ':')
	const keys: string[] = []
	try {
		for (let i = 0; i < localStorage.length; i++) {
			const key = localStorage.key(i)
			if (
				key &&
				prefixes.some(
					(prefix) => key.startsWith(prefix) && /^\d+:(?:\d+|new)$/.test(key.slice(prefix.length)),
				)
			)
				keys.push(key)
		}
	} catch {
		return []
	}
	return keys
}
export function countDeviceDrafts(userId: number) {
	return deviceKeys(userId).length
}
export function clearDeviceDrafts(userId: number) {
	if (!Number.isSafeInteger(userId) || userId <= 0) return
	for (const name of namespaces(userId)) {
		const key = generation(name)
		const marker = crypto.randomUUID()
		if (!writeCompassStorage(key, marker)) localFences.set(key, marker)
		else localFences.delete(key)
	}
	for (const key of deviceKeys(userId)) removeCompassStorage(key)
}
