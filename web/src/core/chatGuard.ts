import { fromStore, writable } from 'svelte/store'
import type { Session } from './session'

// The shell must not import the conversation runtime. Only a synchronous
// yes/no check crosses this boundary, and only for this exact login.
type Owner = Pick<Session, 'signal'>
const slot = () => fromStore(writable<(() => boolean) | undefined>(undefined))
const checks = new WeakMap<Owner, ReturnType<typeof slot>>()

function entry(session: Owner) {
	const active = checks.get(session)
	if (active) return active
	const value = slot()
	checks.set(session, value)
	session.signal.addEventListener(
		'abort',
		() => {
			checks.delete(session)
			value.current = undefined
		},
		{ once: true },
	)
	return value
}
export function registerChatCheck(session: Owner, hasUnsent: () => boolean) {
	if (!session.signal.aborted) entry(session).current = hasUnsent
}
export function hasChatDrafts(session: Owner) {
	return !session.signal.aborted && entry(session).current?.() === true
}
