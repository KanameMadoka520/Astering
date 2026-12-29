import type { Session } from '../core/session'
import type { Quality } from '../terrain/types'
export type LensLocation = {
	id: number
	view: { ax: number; ay: number; z: number; open: number }
	quality: Quality | 'preview'
	flat: boolean
	explicit: boolean
}
type Location = { url: string; position: number; space: number; lens?: LensLocation }
const positions = new WeakMap<Session, Map<string, Location>>()
export function keepPosition(
	session: Session,
	space: number,
	url: string,
	position: number,
	lens?: LensLocation,
) {
	if (session.signal.aborted) return
	let entries = positions.get(session)
	if (!entries) {
		entries = new Map()
		positions.set(session, entries)
		session.signal.addEventListener('abort', () => positions.delete(session), { once: true })
	}
	entries.delete(url)
	entries.set(url, { url, position, space, ...(lens && { lens }) })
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

// A single same-space return may restore the camera. Never store text,
// project membership or pose in persistent browser storage.
export function takeLens(session: Session, space: number, url: string) {
	if (session.signal.aborted) return
	const visit = previous(session, space, url)
	if (!visit?.lens) return
	const lens = visit.lens
	delete visit.lens
	return lens
}
