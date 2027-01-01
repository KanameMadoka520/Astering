import type { Session } from '../core/session'
import { limit } from './transfers'

type Offer = { ids: number[]; dispose: () => void }
const pending = new WeakMap<Session, Offer>()

/** Stage references for the user to confirm in Arona. No bytes or writes leave this page. */
export function stageDriveFiles(session: Session, fileIds: readonly number[]) {
	session.check()
	const ids = [...new Set(fileIds)]
	if (!ids.length || ids.length > limit || ids.some((id) => !Number.isSafeInteger(id) || id < 1)) {
		throw new RangeError('Invalid Drive selection')
	}
	pending.get(session)?.dispose()
	const offer: Offer = {
		ids,
		dispose() {
			clearTimeout(timer)
			session.signal.removeEventListener('abort', offer.dispose)
			if (pending.get(session) === offer) pending.delete(session)
		},
	}
	const timer = setTimeout(offer.dispose, 60_000)
	session.signal.addEventListener('abort', offer.dispose, { once: true })
	pending.set(session, offer)
	return offer.dispose
}

export function takeDriveFiles(session: Session) {
	const offer = pending.get(session)
	offer?.dispose()
	return session.signal.aborted ? undefined : offer?.ids
}
