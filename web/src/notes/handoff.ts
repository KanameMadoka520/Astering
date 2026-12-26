import type { Session } from '../core/session'

// Never put note contents in a URL, browser storage or a cross-account queue.
// Only an explicit user handoff creates a draft. No message is sent here.
interface Offer {
	text: string
	dispose: () => void
}
const pending = new WeakMap<Session, Offer>()
export function stageDraft(session: Session, text: string) {
	session.check()
	if (!text.trim()) throw new Error('Empty draft')
	pending.get(session)?.dispose()
	const offer: Offer = {
		text,
		dispose: () => {
			clearTimeout(timer)
			session.signal.removeEventListener('abort', offer.dispose)
			if (pending.get(session) === offer) pending.delete(session)
		},
	}
	const timer = setTimeout(offer.dispose, 60000)
	session.signal.addEventListener('abort', offer.dispose, { once: true })
	pending.set(session, offer)
	return offer.dispose
}
export function takeDraft(session: Session) {
	const offer = pending.get(session)
	offer?.dispose()
	return session.signal.aborted ? undefined : offer?.text
}
