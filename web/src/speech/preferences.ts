import type { Session } from '../core/session'
import type { VoiceChoice } from '@sdk/types.gen'
import type { Mode, Recognizer } from './record'
import {
	migrateVoice,
	seedVoice,
	profileReference,
	readVoice,
	sourceReference,
	type BoundProfile,
	type VoiceSettings,
} from './portable'

export type Pause = 'adaptive' | 0.5 | 0.8 | 1.2
type Local = {
	synced?: VoiceSettings
	confirmedSource?: string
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
	values.command = {
		rememberSpeech: !!id(data.preferredSpeech) && data.preferredSpeech === data.speechID,
		mode: data.mode === 'manual' || data.mode === 'continuous' ? data.mode : 'once',
		delay:
			data.pause === 0.5 || data.pause === 1.2 || (data.pause === 0.8 && data.fixedPause === true)
				? data.pause
				: 'adaptive',
		narrate: data.announce === true,
		review: data.reviewFirst === true,
		auto: data.autoStart === true,
	}
	migrateVoice(session, data, values.command.delay)
	return values.command
}

// Pinned ids may be resolved once on login. During this session the full
// selection keys also bind model and connection. Never follow a changed grant.
export const key = (v: Recognizer) =>
	v.engine
		? 'site/' + v.engine
		: JSON.stringify(
				v.version ? [v.id, v.model, v.rate, v.stream, v.version] : [v.id, v.model, v.rate, v.stream],
			)
export const profileKey = (v: BoundProfile) =>
	JSON.stringify([v.id, v.connection_id, v.model, ...(v.connection_version ? [v.connection_version] : [])])

// Apply changed fields only. An unrelated remote edit must not erase a
// temporary choice or authorize a different interpretation model.
export function syncVoice(session: Session, dictation: boolean) {
	const pref = preferences(session, dictation)
	const previous = pref.synced
	const next = readVoice(session, dictation)
	const sourceChanged = next.source !== previous?.source
	const profileChanged = !dictation && next.profile !== previous?.profile
	// A synchronized switch to continuous mode must not extend an existing
	// device's hands-free consent to a longer recording.
	if (next.mode && next.mode !== pref.mode) {
		pref.auto = false
		pref.mode = next.mode
	}
	if (!dictation && next.delay) pref.delay = next.delay
	if (!dictation && next.review !== undefined) pref.review = next.review
	if (sourceChanged) {
		pref.source = undefined
		pref.confirmedSource = undefined
		pref.dictationOverride = false
		pref.rememberSpeech = !!next.source && next.source !== 'default' && !next.source.startsWith('site/')
	}
	if (profileChanged) {
		pref.profile = undefined
		pref.previewProfile = undefined
	}
	pref.synced = next
	return { sourceChanged, profileChanged }
}

export function resolveSource(ref: string, items: Recognizer[]) {
	const row = items.find(
		(item) => sourceReference(item) === ref && (!item.expiresAt || item.expiresAt > Date.now()),
	)
	return row ? key(row) : 'missing'
}

export function dictationSource(pref: Local, items: Recognizer[], defaultId?: string) {
	const previous = pref.source
	if (pref.dictationOverride) return previous ?? ''
	if (pref.synced?.source !== undefined && pref.synced.source !== 'default') {
		pref.dictationOverride = true
		return resolveSource(pref.synced.source, items)
	}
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
	if (pref.synced?.profile || (pref.synced?.source && pref.synced.source.startsWith('['))) return true
	if (pref.source !== undefined || pref.profile !== undefined)
		return !!pref.profile || (!!pref.source && !pref.source.startsWith('site/'))
	const d = read(session)
	return d.assistant === true || !!id(d.preferredSpeech)
}

export function restoreChoice(session: Session, items: Recognizer[], profiles: BoundProfile[]) {
	const d = read(session)
	const pref = preferences(session, false)
	const synced = pref.synced
	const speech = id(d.preferredSpeech)
	const site = d.siteEngine === 'clear' ? 'clear' : 'balanced'
	const row = speech
		? items.find(
				(v) =>
					!v.engine &&
					speech === id(d.speechID) &&
					v.id === speech &&
					(v.expiresAt === undefined || v.expiresAt > Date.now()),
			)
		: items.find((v) => v.engine === site)
	const pinned = !!speech || d.siteEngine === 'clear' || d.siteEngine === 'balanced'
	const profile = profiles.find(
		(p) =>
			d.profileID === id(d.profileID) &&
			p.id === d.profileID &&
			!!id(d.profileConnection) &&
			p.connection_id === d.profileConnection &&
			(!p.expires_at || Date.parse(p.expires_at) > Date.now()),
	)
	const reference = profile && profileReference(profile)
	const localProfile =
		profile && (!d.profileBinding || d.profileBinding === reference) ? profileKey(profile) : 'missing'
	// Older devices recorded the explicitly enabled profile and connection,
	// without a version. Keep that consent only for the same resolved choice.
	const authorized =
		synced?.profile === undefined || (synced.profile && (d.profileBinding ?? reference) === synced.profile)
	// Upgrade an explicit .81 choice only after the permission-filtered
	// directory resolves it. Never migrate an id without its target version.
	if (synced) {
		const patch: VoiceSettings = {}
		if (synced.source === undefined && row?.version && speech) patch.source = sourceReference(row)
		if (d.assistant === true && authorized && reference && localProfile !== 'missing') {
			if (!d.profileBinding) write(session, { ...d, profileBinding: reference })
			if (synced.profile === undefined) patch.profile = reference
		}
		seedVoice(session, patch)
		pref.synced = { ...synced, ...patch }
	}
	return {
		source:
			synced?.source === undefined
				? row
					? key(row)
					: pinned
						? 'missing'
						: undefined
				: synced.source === 'default'
					? undefined
					: resolveSource(synced.source, items),
		profile: d.assistant === true && authorized ? localProfile : '',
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
		data.profileBinding = profile && profileReference(profile)
	}
	write(session, {
		...data,
		mode: choice.mode === 'once' ? 'single' : choice.mode,
		pause: choice.delay,
		fixedPause: choice.delay !== 'adaptive',
		reviewFirst: choice.review,
		autoStart: choice.auto,
		announce: choice.narrate,
	})
}

function write(session: Session, data: Record<string, unknown>) {
	if (session.signal.aborted || session.guest) return
	try {
		localStorage.setItem(storageKey(session), JSON.stringify(data))
	} catch {
		/* The active session still owns the in-memory preference. */
	}
}
