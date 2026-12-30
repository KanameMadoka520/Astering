import { Steering } from './steering.svelte'
import type { AssistantOptions, AssistantProfile } from '@sdk/types.gen'
import type { ChildGrant } from './delegation'
import type { Revisions } from './precondition'
import type { Session } from '../core/session'
import { registerChatCheck } from '../core/chatGuard'
import { draftTransfer } from './refreshDraft'
import { saveChatProfile } from '../core/chatProfiles'
import { SvelteMap } from 'svelte/reactivity'

// In-tab drafts can transfer only their text to the next authorized document.
// An idempotency key belongs to the exact input, including its scope.
class Composition {
	readonly queue = new Steering()
	text = $state('')
	voiceRevision = $state(0)
	restored = $state('')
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
	initialConnection = $state('')
	initialProfile = $state('')
	applied = $state.raw<AssistantProfile>()
	nextGroup = $state<boolean>()
	grant = $state.raw<ChildGrant>()
	remotes = $state<string[]>([])
	remoteStamps = $state.raw<Revisions>([])
	nextSearch = $state<AssistantOptions['search_mode']>()
	// Pin the displayed model and template while composing. This is not a
	// manual override and must never stick to a reopened conversation.
	bindSelection(id: string, connection: string) {
		if (!this.preset && !this.initialProfile) this.initialProfile = id
		if (!this.initialConnection) this.initialConnection = connection
	}
	releaseSelection() {
		this.initialProfile = ''
		this.initialConnection = ''
	}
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
function unsent(draft: Composition) {
	return !!(draft.text || draft.pending || draft.keepEarlier || draft.parked || draft.queue.entries.length)
}

export function transferable(session: Session, id: string) {
	const drafts = buffers.get(session)
	const draft = drafts?.get(id)
	if (
		!drafts ||
		!draft?.text ||
		draft.attempt ||
		draft.sending ||
		draft.pending ||
		draft.keepEarlier ||
		draft.parked !== undefined ||
		draft.queue.entries.length ||
		draft.failure
	)
		return
	for (const other of drafts.values()) if (other !== draft && unsent(other)) return
	return draft.text
}

export function composition(session: Session, id: string, initial = '') {
	if (session.signal.aborted) return new Composition('')
	let drafts = buffers.get(session)
	if (!drafts) {
		drafts = new SvelteMap<string, Composition>()
		buffers.set(session, drafts)
		let armed = $state.raw<(() => boolean) | undefined>()
		const transfer = draftTransfer(
			session,
			(chat) => transferable(session, chat),
			(allow) => {
				armed = allow
			},
		)
		registerChatCheck(session, () => hasUnsent(session) && !armed?.(), transfer)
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
function voiceBusy(draft: Composition | undefined) {
	return !!(
		draft?.attempt ||
		draft?.pending ||
		draft?.sending ||
		draft?.keepEarlier ||
		draft?.parked !== undefined ||
		draft?.failure
	)
}

// A local draft must never alter the identity of an in-flight message or
// dispatch a task. Run route guards first and re-check the login afterwards.
export function appendVoiceDraft(
	session: Session,
	id: string,
	text: string,
	enter: () => boolean,
	recovered?: string,
) {
	if (session.signal.aborted || session.guest || !text.trim()) return 'blocked'
	const drafts = buffers.get(session)
	const current = drafts?.get(id)
	if ((id && !current) || voiceBusy(current)) return 'blocked'
	const original = current?.text ?? ''
	if (recovered && (id || original || hasUnsent(session))) return 'blocked'
	const prior = original || recovered
	const next = prior ? prior + '\n\n' + text : text
	if (next.length > 12000) return 'full'
	if (!enter() || session.signal.aborted) return 'stayed'
	const target = composition(session, id)
	if ((current && target !== current) || target.text !== original || voiceBusy(target)) return 'blocked'
	target.text = next
	if (recovered) target.restored = next
	target.voiceRevision++
	return 'inserted'
}
export function hasUnsent(session: Session): boolean {
	for (const draft of buffers.get(session)?.values() ?? []) {
		if (unsent(draft)) return true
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
