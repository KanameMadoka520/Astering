import type { Session } from '../core/session'
import type { VoiceChoice } from '@sdk/types.gen'
import type { Mode, Recognizer } from './record'

export type Pause = 'adaptive' | 0.5 | 0.8 | 1.2
type Local = {
	mode: Mode
	source?: string
	dictationOverride?: boolean
	rememberSpeech: boolean
	profile?: string
	// Sending unfinished speech is opt-in for one signed-in model binding.
	// It is deliberately absent from the durable .81 preference record.
	previewProfile?: string
	narrate: boolean
	review: boolean
	auto: boolean
	delay: Pause
}
const local = new WeakMap<Session, Partial<Record<'command' | 'dictation', Local>>>()
const defaults = (): Local => ({
	mode: 'once',
	rememberSpeech: false,
	narrate: false,
	review: false,
	auto: false,
	delay: 'adaptive',
})
const storageKey = (session: Session) =>
	JSON.stringify(['voice-control', location.origin + '/api/v2', session.user.id])
const id = (v: unknown) => (typeof v === 'string' && v.length <= 80 ? v : '')
function read(session: Session): Record<string, unknown> {
	if (session.guest || session.signal.aborted) return {}
	try {
		const raw = localStorage.getItem(storageKey(session))
		if (!raw || raw.length > 16384) return {}
		const data = JSON.parse(raw)
		return data && typeof data === 'object' && !Array.isArray(data) ? data : {}
	} catch {
		return {}
	}
}

export function preferences(session: Session, dictation: boolean): Local {
	let values = local.get(session)
	if (!values) {
		values = {}
		local.set(session, values)
	}
	if (dictation) return (values.dictation ??= defaults())
	if (values.command) return values.command
	const data = read(session)
	return (values.command = {
		rememberSpeech: !!id(data.preferredSpeech) && data.preferredSpeech === data.speechID,
		mode: data.mode === 'manual' || data.mode === 'continuous' ? data.mode : 'once',
		delay:
			data.pause === 0.5 || data.pause === 1.2 || (data.pause === 0.8 && data.fixedPause === true)
				? data.pause
				: 'adaptive',
		narrate: data.announce === true,
		review: data.reviewFirst === true,
		auto: data.autoStart === true,
	})
}

// Pinned ids may be resolved once on login. During this session the full
// selection keys also bind model and connection. Never follow a changed grant.
export const key = (v: Recognizer) =>
	v.engine
		? 'site/' + v.engine
		: JSON.stringify(v.version ? [v.id, v.model, v.rate, v.stream, v.version] : [v.id, v.model, v.rate, v.stream])
export const profileKey = (v: VoiceChoice) => JSON.stringify([v.id, v.connection_id, v.model])

export function dictationSource(pref: Local, items: Recognizer[], defaultId?: string) {
	const previous = pref.source
	if (pref.dictationOverride) return previous ?? ''
	const selected = defaultId && items.find((item) => item.id === defaultId)
	if (selected) return key(selected)
	if (previous === undefined) return items.some((item) => item.engine === 'balanced') ? 'site/balanced' : ''
	// A removed or revoked default leaves recording unarmed. Keep the missing
	// connection selected as a warning when its grant disappears.
	if (previous.startsWith('site/') || !items.some((item) => key(item) === previous)) return previous
	return ''
}

/** Revalidate explicit external choices before exposing any recording controls.
 * The site engine and basic commands don't require the provider directory. */
export function pinnedProvider(session: Session) {
	const pref = preferences(session, false)
	if (pref.source !== undefined || pref.profile !== undefined)
		return !!pref.profile || (!!pref.source && !pref.source.startsWith('site/'))
	const d = read(session)
	return d.assistant === true || !!id(d.preferredSpeech)
}

export function restoreChoice(session: Session, items: Recognizer[], profiles: VoiceChoice[]) {
	const d = read(session)
	const speech = id(d.preferredSpeech)
	const site = d.siteEngine === 'clear' ? 'clear' : 'balanced'
	const row = speech
		? items.find((v) => !v.engine && speech === id(d.speechID) && v.id === speech)
		: items.find((v) => v.engine === site)
	const pinned = !!speech || d.siteEngine === 'clear' || d.siteEngine === 'balanced'
	const profile = profiles.find(
		(p) => p.id === id(d.profileID) && !!id(d.profileConnection) && p.connection_id === d.profileConnection,
	)
	return {
		source: row ? key(row) : pinned ? 'missing' : undefined,
		profile: d.assistant === true ? (profile ? profileKey(profile) : 'missing') : '',
	}
}

export function persist(session: Session, choice: Local, current?: Recognizer, profile?: VoiceChoice) {
	if (session.signal.aborted || session.guest) return
	const data = read(session)
	// Preserve unrelated .81 settings, including the independent TTS switch.
	// Changing end-of-turn detection must not erase a temporarily missing pin.
	if (current) {
		if (current.engine) data.siteEngine = current.engine
		// A temporary choice belongs to the login, not to the device.
		// Keep the two .81 fields in sync so a rollback cannot re-arm a pin.
		const pin = !current.engine && choice.rememberSpeech ? current.id : ''
		data.preferredSpeech = pin
		data.speechID = pin
	}
	if (!choice.profile || profile) {
		data.assistant = !!profile
		data.profileID = profile?.id ?? ''
		data.profileConnection = profile?.connection_id ?? ''
	}
	try {
		localStorage.setItem(
			storageKey(session),
			JSON.stringify({
				...data,
				mode: choice.mode === 'once' ? 'single' : choice.mode,
				pause: choice.delay,
				fixedPause: choice.delay !== 'adaptive',
				reviewFirst: choice.review,
				autoStart: choice.auto,
				announce: choice.narrate,
			}),
		)
	} catch {
		/* The active session still owns the in-memory preference. */
	}
}
