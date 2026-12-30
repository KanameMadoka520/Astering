import { cloudValue, saveCloud, seedCloud, watchCloud } from '../core/cloudPreferences'
import type { Session } from '../core/session'
import type { VoiceChoice } from '@sdk/types.gen'
import type { Mode, Recognizer } from './record'
import type { Pause } from './preferences'
import { speechReference } from './binding'

export type BoundProfile = VoiceChoice & { connection_version?: string }
export type VoiceSettings = {
	mode?: Mode
	delay?: Pause
	review?: boolean
	source?: string
	profile?: string
}

const scope = (dictation: boolean) => (dictation ? 'voice.dictation' : 'voice.command')

export function profileReference(row: BoundProfile) {
	return row.connection_id && row.connection_version
		? JSON.stringify([row.id ?? '', row.connection_id, row.connection_version])
		: undefined
}

export function sourceReference(row: Recognizer) {
	return row.engine ? 'site/' + row.engine : speechReference(row.id, row.version)
}

export function readVoice(session: Session, dictation: boolean): VoiceSettings {
	const data = (cloudValue(session, scope(dictation)) ?? {}) as VoiceSettings
	const { mode, delay, review, source, profile } = data
	return {
		mode: mode === 'manual' || mode === 'once' || mode === 'continuous' ? mode : undefined,
		delay: delay === 'adaptive' || delay === 0.5 || delay === 0.8 || delay === 1.2 ? delay : undefined,
		review: typeof review === 'boolean' ? review : undefined,
		source: source === undefined ? undefined : typeof source === 'string' ? source : 'missing',
		profile: profile === undefined ? undefined : typeof profile === 'string' ? profile : 'missing',
	}
}

export function migrateVoice(session: Session, data: Record<string, unknown>, delay: Pause) {
	const patch: VoiceSettings = {}
	if (data.mode === 'manual' || data.mode === 'continuous') patch.mode = data.mode
	if (data.mode === 'single') patch.mode = 'once'
	if (typeof data.reviewFirst === 'boolean') patch.review = data.reviewFirst
	if (data.pause === 'adaptive' || delay !== 'adaptive') patch.delay = delay
	if (!data.preferredSpeech && (data.siteEngine === 'clear' || data.siteEngine === 'balanced'))
		patch.source = 'site/' + data.siteEngine
	seedVoice(session, patch)
}

export function seedVoice(session: Session, patch: VoiceSettings) {
	if (Object.keys(patch).length) seedCloud(session, scope(false), patch)
}

export function saveVoice(session: Session, dictation: boolean, patch: VoiceSettings) {
	saveCloud(session, scope(dictation), patch)
}

export function watchVoice(session: Session, dictation: boolean, changed: () => void) {
	return watchCloud(session, scope(dictation), changed)
}
