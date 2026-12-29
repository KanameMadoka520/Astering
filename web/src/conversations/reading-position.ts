import type { Session } from '../core/session'

export type ReadingPosition = { index: number; turn: string; top: number }
type Bookmark = { chat: string; position: ReadingPosition }
const bookmarks = new WeakMap<Session, Map<string, Bookmark>>()

// Browser history carries an opaque entry key. Reading data stays in this session's memory.
export function readingEntry() {
	const saved = history.state?.asteringReadingEntry
	if (typeof saved === 'string') return saved
	try {
		const key = Array.from(crypto.getRandomValues(new Uint32Array(2))).join('.')
		history.replaceState({ ...history.state, asteringReadingEntry: key }, '')
		return key
	} catch {
		return undefined
	}
}

export function rememberReading(session: Session, key: string, chat: string, position?: ReadingPosition) {
	if (session.signal.aborted) return
	const pages = bookmarks.get(session) ?? new Map<string, Bookmark>()
	pages.delete(key)
	if (position) pages.set(key, { chat, position })
	if (pages.size > 12) pages.delete(pages.keys().next().value!)
	if (pages.size) bookmarks.set(session, pages)
}

export function rememberedReading(session: Session, key: string, chat: string) {
	if (session.signal.aborted) return
	const bookmark = bookmarks.get(session)?.get(key)
	if (bookmark?.chat === chat) return bookmark.position
}
