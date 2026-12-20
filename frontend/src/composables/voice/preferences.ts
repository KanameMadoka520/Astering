import {computed} from 'vue'
import {useStorage} from '@vueuse/core'
import type {SiteEngine} from '@/client/queries/navigation'
import {captureClientRequestContext} from '@/client/requestContext'

export type VoiceMode = 'single' | 'manual' | 'continuous'
export type VoicePreferences = {
	mode: VoiceMode
	pause: 0.5 | 0.8 | 1.2
	siteEngine: SiteEngine
	speechID: string
	preferredSpeech: string
	autoStart: boolean
	reviewFirst: boolean
	assistant: boolean
	profileID: string
	profileConnection: string
	announce: boolean
	readReplies: boolean
}

// Device preferences, not conversation state. Never persist transcripts,
// recognized destinations, speech buffers, provider names or components' state.
export function readVoicePreferences(value: string): VoicePreferences {
	let data: Partial<VoicePreferences> = {}
	try {
		const raw = JSON.parse(value)
		if (raw && typeof raw === 'object') data = raw
	} catch { /* Corrupt preferences must not enable capture or disclosure. */ }
	const id = (v: unknown) => typeof v === 'string' && v.length <= 80 ? v : ''
	return {
		mode: data.mode === 'manual' || data.mode === 'continuous' ? data.mode : 'single',
		pause: data.pause === 0.5 || data.pause === 1.2 ? data.pause : 0.8,
		siteEngine: data.siteEngine === 'clear' ? 'clear' : 'balanced',
		autoStart: data.autoStart === true,
		reviewFirst: data.reviewFirst === true,
		speechID: id(data.speechID),
		preferredSpeech: id(data.preferredSpeech),
		assistant: data.assistant === true,
		profileID: id(data.profileID),
		profileConnection: id(data.profileConnection),
		announce: data.announce === true,
		readReplies: data.readReplies === true,
	}
}

export function useVoicePreferences() {
	const owner = captureClientRequestContext()
	const key = (scope: string) => JSON.stringify([scope, owner.apiBaseUrl, owner.identity?.id])
	const defaults = readVoicePreferences('{}')
	try {
		defaults.autoStart = localStorage.getItem(key('navigation-start-local')) === '1'
	} catch { /* Private browsing mode. */ }
	const prefs = useStorage<VoicePreferences>(key('voice-control'), defaults, undefined, {
		writeDefaults: false,
		serializer: {
			read: readVoicePreferences,
			write: value => JSON.stringify(value),
		},
		onError: () => { /* Keep the switch usable for this visit. */ },
	})
	function field<K extends keyof VoicePreferences>(name: K) {
		return computed({
			get: () => prefs.value[name],
			set: (value: VoicePreferences[K]) => { prefs.value[name] = value },
		})
	}
	return {
		mode: field('mode'),
		pause: field('pause'),
		siteEngine: field('siteEngine'),
		speechID: field('speechID'),
		preferredSpeech: field('preferredSpeech'),
		autoStart: field('autoStart'),
		reviewFirst: field('reviewFirst'),
		allowAssistant: field('assistant'),
		profileID: field('profileID'),
		profileConnection: field('profileConnection'),
		announce: field('announce'),
		readReplies: field('readReplies'),
	}
}
