import { fromStore, writable } from 'svelte/store'
import type { Session } from './session'

// The shell never reads the text or imports the conversation runtime.
type Owner = Pick<Session, 'signal'>
export type DraftTransfer = (
	url: URL,
) => undefined | ((valid: () => boolean) => Promise<undefined | (() => void)>)
const slot = () =>
	fromStore(writable<{ pending: () => boolean; transfer?: DraftTransfer } | undefined>(undefined))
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
export function registerChatCheck(session: Owner, pending: () => boolean, transfer?: DraftTransfer) {
	if (!session.signal.aborted) entry(session).current = { pending, transfer }
}
export function hasChatDrafts(session: Owner) {
	return !session.signal.aborted && entry(session).current?.pending() === true
}
export function chatTransfer(session: Owner, url: URL) {
	if (!session.signal.aborted) return entry(session).current?.transfer?.(url)
}
