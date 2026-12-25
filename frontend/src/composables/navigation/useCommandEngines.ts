import {computed, ref, watch} from 'vue'
import {useQuery} from '@tanstack/vue-query'
import {
	voiceOptionsQuery,
	type CommandSource,
	type VoiceBinding,
} from '@/client/queries/navigation'
import {useVoicePreferences} from '@/composables/voice/preferences'
import {microphoneSupported} from './capture'
import {useVoiceCapabilities} from './capabilities'
import {openOnSettings} from './launcher'

export function useCommandEngines() {
	const prefs = useVoicePreferences()
	const capabilities = useVoiceCapabilities()
	// A user's explicit choice pins a single connection, never a provider
	// default that might change on another device. Cloud capture stays manual.
	const preferred = prefs.preferredSpeech.value
	const source = ref<CommandSource>(preferred && preferred === prefs.speechID.value ? 'personal' : 'local')
	const showSettings = ref(openOnSettings.value)
	const local = computed(() => capabilities.data.value?.local === true)
	const alternate = computed(() => capabilities.data.value?.alternate === true)
	const hasOptions = computed(() => capabilities.data.value?.options === true)
	const options = useQuery({
		...voiceOptionsQuery(),
		enabled: computed(() => hasOptions.value && (prefs.allowAssistant.value || showSettings.value ||
			source.value === 'personal' || !local.value)),
	})
	const profiles = computed(() => options.data.value?.profiles ?? [])
	const connections = computed(() => options.data.value?.speech ?? [])
	const profile = computed(() => profiles.value.find(p => p.id === prefs.profileID.value))
	const personalModel = computed(() => connections.value.find(
		item => item.id === (prefs.speechID.value || options.data.value?.default_speech),
	))
	const assistant = computed(() => capabilities.data.value?.assistant === true || profiles.value.length > 0)
	const personal = computed(() => capabilities.data.value?.personal === true || connections.value.length > 0)
	const staleProfile = computed(() => {
		if (!prefs.allowAssistant.value || capabilities.isFetching.value || options.isFetching.value) return false
		if (!hasOptions.value) return !!prefs.profileID.value || !!prefs.profileConnection.value || !assistant.value
		return !profile.value || (!!prefs.profileConnection.value && prefs.profileConnection.value !== profile.value.connection_id)
	})
	const supported = microphoneSupported()
	const enabled = computed(() => supported && (source.value === 'local'
		? local.value && (prefs.siteEngine.value === 'balanced' || alternate.value)
		: hasOptions.value ? Boolean(personalModel.value) && !options.isError.value
			: personal.value && !prefs.speechID.value))
	const rememberSpeech = computed({
		get: () => Boolean(prefs.preferredSpeech.value) && prefs.preferredSpeech.value === personalModel.value?.id,
		set: (on: boolean) => {
			const id = on && source.value === 'personal' && personalModel.value?.id
			if (id) prefs.speechID.value = id
			prefs.preferredSpeech.value = id || ''
		},
	})
	watch([source, prefs.speechID], ([next, id]) => {
		if (next === 'local' || id !== prefs.preferredSpeech.value) prefs.preferredSpeech.value = ''
	})
	const live = computed(() => typeof WebSocket === 'function' && (source.value === 'local'
		? capabilities.data.value?.streaming === true
		: personalModel.value?.streaming === true))
	const threshold = computed(() => prefs.mode.value === 'manual' ? null : prefs.pause.value)

	function chooseProfile(id: string) {
		const next = profiles.value.find(p => p.id === id)
		if (!next?.connection_id) return
		prefs.profileID.value = id
		prefs.profileConnection.value = next.connection_id
	}

	// Pin the first selected connection, including a template that follows
	// the default. A later change requires a visible, explicit re-selection.
	watch([prefs.allowAssistant, profile], ([on, value]) => {
		if (on && value?.connection_id && !prefs.profileConnection.value) chooseProfile(value.id ?? '')
	})
	async function getBinding(): Promise<VoiceBinding | undefined> {
		if (capabilities.isFetching.value) await capabilities.refetch({cancelRefetch: false})
		if (!hasOptions.value) {
			if (!assistant.value || prefs.profileID.value || prefs.profileConnection.value) return
			return {}
		}
		if (!options.data.value || options.isFetching.value) await options.refetch({cancelRefetch: false})
		const p = profile.value
		if (!p?.connection_id || options.isError.value || staleProfile.value ||
			(prefs.profileConnection.value && p.connection_id !== prefs.profileConnection.value)) return
		return {
			profile_id: p.id || undefined,
			connection_id: p.connection_id,
		}
	}

	async function reload() {
		await capabilities.refetch({cancelRefetch: false})
		if (hasOptions.value && (showSettings.value || prefs.allowAssistant.value || source.value === 'personal')) {
			await options.refetch({cancelRefetch: false})
		}
	}

	return {
		...prefs,
		source,
		showSettings,
		local,
		alternate,
		hasAliases: computed(() => capabilities.data.value?.has_aliases === true),
		assistant,
		personal,
		supported,
		enabled,
		profile,
		staleProfile,
		personalModel,
		rememberSpeech,
		profiles,
		connections,
		defaultSpeech: computed(() => options.data.value?.default_speech),
		threshold,
		hasOptions,
		live,
		chooseProfile,
		getBinding,
		reload,
		failed: capabilities.isError,
		loading: capabilities.isFetching,
		fetched: capabilities.isFetchedAfterMount,
		optionsBusy: options.isFetching,
		optionsFailed: options.isError,
	}
}
