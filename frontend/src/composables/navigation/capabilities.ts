import {inject, provide, type InjectionKey} from 'vue'
import {useQuery} from '@tanstack/vue-query'
import {navigationCapabilitiesQuery} from '@/client/queries/navigation'

function checkAvailability() {
	return useQuery(navigationCapabilitiesQuery())
}

const capabilitiesKey: InjectionKey<ReturnType<typeof checkAvailability>> = Symbol('voiceCapabilities')

// Only the explicit dialog owns this request. Start the lightweight check
// alongside the lazy panel download. A close cancels both the observer and
// its eligibility to start local capture. No credentials or model list here.
export function provideVoiceCapabilities() {
	provide(capabilitiesKey, checkAvailability())
}

export function useVoiceCapabilities() {
	return inject(capabilitiesKey, checkAvailability, true)
}
