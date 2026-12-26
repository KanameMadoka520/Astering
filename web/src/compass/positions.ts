import type { Session } from '../core/session'
type Location = { url: string; position: number; space: number }
const positions = new WeakMap<Session, Map<string, Location>>()
export function keepPosition(session: Session, space: number, url: string, position: number) {
	if (session.signal.aborted) return
	let entries = positions.get(session)
	if (!entries) {
		entries = new Map()
		positions.set(session, entries)
		session.signal.addEventListener('abort', () => positions.delete(session), { once: true })
	}
	entries.delete(url)
	entries.set(url, { url, position, space })
	if (entries.size > 64) entries.delete(entries.keys().next().value!)
}
export function previous(session: Session, space: number, url?: string) {
	const entries = positions.get(session)
	if (!entries) return
	if (url !== undefined) {
		const point = entries.get(url)
		return point?.space === space ? point : undefined
	}
	return Array.from(entries.values())
		.reverse()
		.find((item) => item.space === space)
}
export function discardPositions(session: Session, space?: number) {
	const entries = positions.get(session)
	if (!entries) return
	for (const [url, item] of entries) if (!space || space === item.space) entries.delete(url)
}
