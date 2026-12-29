import { SvelteMap } from 'svelte/reactivity'
import type { CreationWindow } from '../core/creation'
import type { Session } from '../core/session'
import type { Draft } from './model'

export type UnconfirmedCreation = {
	key?: string
	window: CreationWindow
	payload: string
	title: string
	draft: Draft
	stop?: 'changed' | 'unsupported'
}

const sessions = new WeakMap<Session, SvelteMap<'pending', UnconfirmedCreation>>()

export function scheduleCreation(session: Session) {
	let current = sessions.get(session)
	if (!current) {
		const draft = new SvelteMap<'pending', UnconfirmedCreation>()
		if (!session.signal.aborted) {
			session.signal.addEventListener('abort', () => draft.clear(), { once: true })
			sessions.set(session, draft)
		}
		current = draft
	}
	return current
}
