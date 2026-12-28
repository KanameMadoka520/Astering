import { Steering } from './steering.svelte'
import type { AssistantOptions, AssistantProfile } from '@sdk/types.gen'
import type { ChildGrant } from './delegation'
import type { Revisions } from './precondition'
import type { Session } from '../core/session'
import { registerChatCheck } from '../core/chatGuard'
import { saveChatProfile } from '../core/chatProfiles'
import { SvelteMap } from 'svelte/reactivity'

// Drafts are scoped to one live session. They are never written to browser
// storage. An idempotency key belongs to the exact input, including its scope.
class Composition {
	readonly queue = new Steering()
	text = $state('')
	failure = $state('')
	attempt = $state.raw<{ request: string; token: string; text: string }>()
	pending = $state(false)
	sending = $state(false)
	editedAfterSend = $state(false)
	keepEarlier = $state(false)
	parked = $state<string>()
	// Keep the same model, profile and approval scope when the editor moves
	// between the popover and the page. These are never restored after login.
	preset = $state('')
	profileRevision = $state<number>()
	connection = $state('')
	applied = $state.raw<AssistantProfile>()
	nextGroup = $state<boolean>()
	grant = $state.raw<ChildGrant>()
	remotes = $state<string[]>([])
	remoteStamps = $state.raw<Revisions>([])
	nextSearch = $state<AssistantOptions['search_mode']>()
	get empty() {
		return (
			!this.text &&
			!this.pending &&
			!this.keepEarlier &&
			!this.parked &&
			!this.queue.entries.length &&
			!this.failure &&
			!this.preset &&
			!this.connection &&
			!this.applied &&
			!this.remotes.length &&
			!this.grant &&
			this.nextGroup === undefined &&
			this.nextSearch === undefined
		)
	}
	constructor(initial: string) {
		this.text = initial
	}
}
const buffers = new WeakMap<Session, Map<string, Composition>>()
export function composition(session: Session, id: string, initial = '') {
	if (session.signal.aborted) return new Composition('')
	let drafts = buffers.get(session)
	if (!drafts) {
		drafts = new SvelteMap<string, Composition>()
		buffers.set(session, drafts)
		registerChatCheck(session, () => hasUnsent(session))
		session.signal.addEventListener(
			'abort',
			() => {
				buffers.delete(session)
				drafts?.forEach((value) => value.queue.dispose())
				drafts?.clear()
			},
			{ once: true },
		)
	}
	const active = drafts.get(id)
	if (active) return active
	// Empty editors carry no information. Drop them on navigation.
	for (const [key, value] of drafts) if (value.empty) drafts.delete(key)
	const created = new Composition(initial)
	drafts.set(id, created)
	return created
}
export function hasUnsent(session: Session): boolean {
	for (const draft of buffers.get(session)?.values() ?? []) {
		if (draft.text || draft.pending || draft.keepEarlier || draft.parked || draft.queue.entries.length)
			return true
	}
	return false
}

export function clearComposition(session: Session, id: string) {
	const drafts = buffers.get(session)
	drafts?.get(id)?.queue.dispose()
	drafts?.delete(id)
	void saveChatProfile(session, id, null)
}

// Promote the in-memory landing draft only after the server confirms the new
// id. Keep the same object so failures and pending edits follow it across a remount.
export function promote(session: Session, id: string) {
	const pending = composition(session, '')
	const drafts = buffers.get(session)
	if (!drafts) return pending
	drafts.delete('')
	drafts.set(id, pending)
	return pending
}
