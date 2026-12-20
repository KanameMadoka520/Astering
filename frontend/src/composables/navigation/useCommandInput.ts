import {computed, onScopeDispose, ref, watch} from 'vue'
import {useQuery} from '@tanstack/vue-query'

import {captureClientRequestContext, isClientRequestContextCurrent} from '@/client/requestContext'
import {
	navigationCapabilitiesQuery,
	transcribeCommand,
	type CommandSource,
} from '@/client/queries/navigation'
import {asBase64, isEmptyTranscript} from '@/helpers/navigation/utterance'
import {captureCommand, microphoneSupported, type MicrophoneError} from './capture'
import {microphoneInUse} from './microphone'
import {panelOpen} from './launcher'

type SpeechStep = 'requesting' | 'listening' | 'transcribing'
type VoiceProblem = MicrophoneError | 'transcription' | 'limit' | 'busy'

export function useCommandInput(onText: (text: string, review: boolean, source: CommandSource) => void) {
	const owner = captureClientRequestContext()
	const key = JSON.stringify(['navigation-start-local', owner.apiBaseUrl, owner.identity?.id])
	const autoStart = ref(false)
	try {
		autoStart.value = localStorage.getItem(key) === '1'
	} catch { /* Optional, account-specific setting. */ }
	watch(autoStart, value => {
		try {
			if (value) localStorage.setItem(key, '1')
			else localStorage.removeItem(key)
		} catch { /* Private browsing mode. */ }
	})

	const capabilities = useQuery(navigationCapabilitiesQuery())
	const local = computed(() => capabilities.data.value?.local === true)
	const personal = computed(() => capabilities.data.value?.personal === true)
	const assistant = computed(() => capabilities.data.value?.assistant === true)
	// An availability change must never turn a local recording into a
	// provider upload. A personal engine takes a deliberate choice each visit.
	const source = ref<CommandSource>('local')
	const supported = microphoneSupported()
	const enabled = computed(() => supported && (source.value === 'local' ? local.value : personal.value))
	const stage = ref<SpeechStep>()
	const speechError = ref<VoiceProblem>()
	const level = ref(0)
	const elapsed = ref(0)
	let active: AbortController | undefined
	let finish: (() => void) | undefined
	let touched = false

	function interrupt() {
		touched = true
		active?.abort()
		active = undefined
		stage.value = undefined
		finish = undefined
		level.value = 0
		elapsed.value = 0
		speechError.value = undefined
	}

	function start() {
		interrupt()
		if (!enabled.value || !isClientRequestContextCurrent(owner)) return
		if (microphoneInUse.value) {
			speechError.value = 'inUse'
			return
		}
		const engine = source.value
		const controller = new AbortController()
		active = controller
		const current = () => controller === active && panelOpen.value &&
			isClientRequestContextCurrent(owner) && !document.hidden
		stage.value = 'requesting'
		finish = captureCommand(controller.signal, {
			ready() {
				if (!current()) return controller.abort()
				stage.value = 'listening'
			},
			frame(frame) {
				if (!current()) return controller.abort()
				level.value = frame.level
				elapsed.value = frame.elapsed
			},
			async complete(result) {
				if (!current()) return
				finish = undefined
				if ('error' in result) {
					interrupt()
					speechError.value = result.error
					return
				}
				stage.value = 'transcribing'
				const timeout = setTimeout(() => {
					if (!current()) return
					interrupt()
					speechError.value = 'transcription'
				}, 30000)
				controller.signal.addEventListener('abort', () => clearTimeout(timeout), {once: true})
				try {
					const audio = await asBase64(result.audio)
					if (!current()) return
					const text = await transcribeCommand(engine, audio, controller.signal)
					if (!current()) return
					interrupt()
					if (result.limit) speechError.value = 'limit'
					if (isEmptyTranscript(text)) speechError.value = 'silent'
					else onText(text, result.limit, engine)
				} catch (error) {
					if (!current()) return
					interrupt()
					speechError.value = (error as {status?: number})?.status === 429 ? 'busy' : 'transcription'
				} finally {
					clearTimeout(timeout)
				}
			},
		})
	}

	// Automatic listening is an explicit preference for the site worker only.
	// Never switch to a personal provider when that worker goes offline.
	watch(capabilities.isFetchedAfterMount, ready => {
		if (!touched && ready && !capabilities.isError.value && autoStart.value && local.value &&
			source.value === 'local' && !document.hidden && panelOpen.value) start()
	}, {immediate: true})
	watch(microphoneInUse, value => {
		if (!value || !stage.value) return
		interrupt()
		speechError.value = 'inUse'
	})
	onScopeDispose(interrupt)

	return {
		supported,
		autoStart,
		source,
		stage,
		speechError,
		level,
		elapsed,
		enabled,
		local,
		personal,
		assistant,
		start,
		stop: () => finish?.(),
		interrupt,
		loading: capabilities.isFetching,
		failed: capabilities.isError,
		reload: () => capabilities.refetch(),
	}
}
