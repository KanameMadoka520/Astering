import {computed, onScopeDispose, ref, watch} from 'vue'

import {captureClientRequestContext, isClientRequestContextCurrent} from '@/client/requestContext'
import {transcribeCommand, type CommandSource, type SiteEngine} from '@/client/queries/navigation'
import {useLiveSpeechRecording} from '@/composables/useLiveSpeechRecording'
import {asBase64, isEmptyTranscript, Utterance, type CaptureFrame} from '@/helpers/navigation/utterance'
import {captureCommand, type MicrophoneError} from './capture'
import {microphoneInUse, voiceControlActive} from './microphone'
import {openOnSettings, panelOpen} from './launcher'
import {useCommandEngines} from './useCommandEngines'

type SpeechStep = 'requesting' | 'listening' | 'transcribing'
type VoiceProblem = MicrophoneError | 'transcription' | 'limit' | 'busy' | 'sourceChanged'
type Capture = {
	controller: AbortController
	source: CommandSource
	engine?: SiteEngine
	connection: string
	rate: number
	utterance?: Utterance
	review: boolean
}

export function useCommandInput(onText: (text: string, review: boolean, source: CommandSource) => void) {
	const owner = captureClientRequestContext()
	const engines = useCommandEngines()
	const stage = ref<SpeechStep>()
	const speechError = ref<VoiceProblem>()
	const level = ref(0)
	const elapsed = ref(0)
	const partial = ref('')
	const silence = ref(0)
	const spoken = ref(false)
	let active: Capture | undefined
	let finish: (() => void) | undefined
	let touched = openOnSettings.value

	function current(attempt: Capture) {
		return active === attempt && panelOpen.value && !document.hidden &&
			!attempt.controller.signal.aborted && isClientRequestContextCurrent(owner)
	}

	function release() {
		const previous = active
		active = undefined
		previous?.controller.abort()
		previous?.utterance?.clear()
		finish = undefined
		level.value = 0
		elapsed.value = 0
		silence.value = 0
		spoken.value = false
		partial.value = ''
		stage.value = undefined
	}

	function interrupt() {
		touched = true
		release()
		speechError.value = undefined
	}

	function fail(kind: VoiceProblem) {
		interrupt()
		speechError.value = kind
	}

	function received(value: string, attempt: Capture) {
		if (!current(attempt)) return
		const text = value.replace(/\s+/gu, ' ').trim()
		if (isEmptyTranscript(text)) return fail('silent')
		release()
		const review = attempt.review || text.length > 240
		if (review) speechError.value = 'limit'
		onText(text.slice(0, 240), review, attempt.source)
	}

	function meter(frame: CaptureFrame) {
		level.value = frame.level
		elapsed.value = frame.elapsed
		silence.value = frame.pause
		spoken.value = frame.voiced
	}

	const live = useLiveSpeechRecording<Capture>({
		capture: () => active!,
		isCurrent: current,
		connectionID: attempt => attempt.connection,
		siteEngine: attempt => attempt.engine,
		sampleRate: attempt => attempt.rate,
		onFrame(pcm, attempt) {
			if (!current(attempt) || !attempt.utterance) return
			stage.value = 'listening'
			const frame = attempt.utterance.append(pcm)
			meter(frame)
			if (!frame.end) return
			if (frame.end === 'silent') return fail('silent')
			attempt.review = frame.end === 'limit'
			finish?.()
		},
		onTranscript(value, attempt) {
			if (current(attempt)) partial.value = value.replace(/\s+/gu, ' ').trim().slice(-240)
		},
		onComplete: (text, stats, attempt) => {
			if (stats.audio_duration_ms >= 14900) attempt.review = true
			received(text, attempt)
		},
		onError(kind, _, attempt) {
			if (!attempt || !current(attempt)) return
			if (kind === 'empty') return fail('silent')
			if (kind === 'already_recording' || kind === 'navigation_busy') return fail('busy')
			if (kind === 'connection') return fail('sourceChanged')
			if (kind === 'permission' || kind === 'interrupted' || kind === 'unsupported' || kind === 'device' || kind === 'no-device') {
				return fail(kind)
			}
			fail('transcription')
		},
	})

	function startLive(attempt: Capture) {
		const utterance = new Utterance(engines.threshold.value, attempt.rate)
		attempt.utterance = utterance
		const deadline = setTimeout(() => {
			if (current(attempt) && stage.value === 'requesting') fail('interrupted')
		}, 30000)
		attempt.controller.signal.addEventListener('abort', () => {
			clearTimeout(deadline)
			live.cancel()
		}, {once: true})
		finish = () => {
			if (!current(attempt) || stage.value !== 'listening') return
			if (!utterance.hasSpeech) return fail('silent')
			finish = undefined
			stage.value = 'transcribing'
			level.value = 0
			void live.stop()
		}
		void live.start()
	}

	function startFile(attempt: Capture) {
		const {controller, source, connection, engine} = attempt
		finish = captureCommand(controller.signal, {
			ready() {
				if (!current(attempt)) return controller.abort()
				stage.value = 'listening'
			},
			frame(frame) {
				if (!current(attempt)) return controller.abort()
				meter(frame)
			},
			async complete(result) {
				if (!current(attempt)) return
				finish = undefined
				if ('error' in result) return fail(result.error)
				stage.value = 'transcribing'
				level.value = 0
				const timeout = setTimeout(() => {
					if (current(attempt)) fail('transcription')
				}, 30000)
				controller.signal.addEventListener('abort', () => clearTimeout(timeout), {once: true})
				try {
					const audio = await asBase64(result.audio)
					if (!current(attempt)) return
					const text = await transcribeCommand(source, audio, controller.signal, {
						connection_id: connection || undefined,
						site_engine: engine === 'clear' ? engine : undefined,
					})
					attempt.review = result.limit
					received(text, attempt)
				} catch (error) {
					if (!current(attempt)) return
					fail((error as {status?: number})?.status === 429 ? 'busy' : 'transcription')
				} finally {
					clearTimeout(timeout)
				}
			},
		}, engines.threshold.value, attempt.rate)
	}

	function start() {
		interrupt()
		if (!engines.enabled.value || !isClientRequestContextCurrent(owner) || document.hidden) return
		if (microphoneInUse.value) return fail('inUse')
		const source = engines.source.value
		const connection = source === 'personal' ? engines.personalModel.value : undefined
		const attempt: Capture = {
			controller: new AbortController(),
			source,
			engine: source === 'local' ? engines.siteEngine.value : undefined,
			connection: connection?.connection_id ?? '',
			rate: connection?.sample_rate === 24000 ? 24000 : 16000,
			review: false,
		}
		active = attempt
		stage.value = 'requesting'
		if (engines.live.value) startLive(attempt)
		else startFile(attempt)
	}

	// Auto-start is local only. Changing a provider never starts a microphone.
	watch(engines.showSettings, active => { if (active) touched = true }, {flush: 'sync'})
	watch(engines.fetched, ready => {
		if (!touched && ready && !engines.failed.value && engines.autoStart.value && engines.local.value &&
			engines.source.value === 'local' && !document.hidden && panelOpen.value) start()
	}, {immediate: true})
	watch(microphoneInUse, value => {
		if (value && stage.value) fail('inUse')
	})
	watch([engines.source, engines.siteEngine, engines.speechID, engines.mode, engines.pause], () => {
		if (active) interrupt()
	}, {flush: 'sync'})
	watch(stage, value => { voiceControlActive.value = Boolean(value) }, {
		immediate: true,
		flush: 'sync',
	})
	onScopeDispose(() => {
		interrupt()
		voiceControlActive.value = false
	})

	return {
		...engines,
		stage,
		speechError,
		level,
		elapsed,
		partial,
		silence,
		spoken,
		connecting: computed(() => live.stage.value === 'connecting'),
		start,
		stop: () => finish?.(),
		interrupt,
	}
}
