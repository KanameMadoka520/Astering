import type { Session } from '../core/session'
import type { ReliefLayer } from './relief'

type Position = {
	row: string
	top: number
	href: string
	project?: number
	layer: ReliefLayer
}

// Only the opaque key goes into browser history; a new session cannot read the position.
const positions = new WeakMap<Session, Map<string, Position>>()

export function rememberPosition(session: Session, position: Position) {
	if (session.signal.aborted) return
	try {
		const key = Array.from(crypto.getRandomValues(new Uint32Array(2))).join('.')
		history.replaceState({ ...history.state, asteringHistory: key }, '')
		const pages = positions.get(session) ?? new Map<string, Position>()
		pages.set(key, position)
		if (pages.size > 12) pages.delete(pages.keys().next().value!)
		positions.set(session, pages)
	} catch {
		/* Navigation remains available when history state is restricted. */
	}
}

export function takePosition(session: Session, href: string) {
	if (session.signal.aborted) return
	const pages = positions.get(session)
	const key = history.state?.asteringHistory
	if (!pages || typeof key !== 'string') return
	const position = pages.get(key)
	pages.delete(key)
	return position?.href === href ? position : undefined
}
