import {computed, onScopeDispose, ref, watch} from 'vue'

import {captureClientRequestContext, isClientRequestContextCurrent} from '@/client/requestContext'
import {transcribeCommand, type CommandSource, type SiteEngine} from '@/client/queries/navigation'
import {useLiveSpeechRecording} from '@/composables/useLiveSpeechRecording'
import {isOpenAIStreamingModel} from '@/helpers/speechProviders'
import {listenForTurns, type VoiceTurns} from '@/composables/voice/turns'
import {asBase64, isEmptyTranscript, type CaptureFrame} from '@/helpers/navigation/utterance'
import type {MicrophoneError} from './capture'
import {microphoneInUse, voiceControlActive} from './microphone'
import {openOnSettings, panelOpen} from './launcher'
import {useCommandEngines} from './useCommandEngines'

type SpeechStep = 'requesting' | 'listening' | 'transcribing'
type VoiceProblem = MicrophoneError | 'transcription' | 'limit' | 'busy' | 'sourceChanged' | 'authentication'
type Capture = {
	controller: AbortController
	source: CommandSource
	engine?: SiteEngine
	connection: string
	rate: number
	turns?: VoiceTurns
	review: boolean
	continuous: boolean
	reuse: boolean
}

export function useCommandInput(onText: (text: string, review: boolean, source: CommandSource, resumeAfterReview: boolean) => void) {
	const owner = captureClientRequestContext()
	const engines = useCommandEngines()
	const stage = ref<SpeechStep>()
	const speechError = ref<VoiceProblem>()
	const level = ref(0)
	const elapsed = ref(0)
	const partial = ref('')
	const silence = ref(0)
	const spoken = ref(false)
	const holding = ref(false)
	let active: Capture | undefined
	let touched = openOnSettings.value

	function current(attempt: Capture) {
		return active === attempt && panelOpen.value && !document.hidden &&
			!attempt.controller.signal.aborted && isClientRequestContextCurrent(owner)
	}

	function clearTurn() {
		stage.value = undefined
		level.value = 0
		elapsed.value = 0
		silence.value = 0
		spoken.value = false
		partial.value = ''
	}

	function interrupt() {
		touched = true
		const previous = active
		active = undefined
		previous?.controller.abort()
		holding.value = false
		live.cancel()
		clearTurn()
		speechError.value = undefined
	}

	function fail(kind: VoiceProblem) {
		interrupt()
		speechError.value = kind
	}

	function resume() {
		if (!active || !current(active) || !active.continuous) return
		voiceControlActive.value = true
		active.review = false
		clearTurn()
		stage.value = 'requesting'
		active.turns?.resume()
	}

	function received(value: string, attempt: Capture) {
		if (!current(attempt)) return
		const text = value.replace(/\s+/gu, ' ').trim()
		if (isEmptyTranscript(text)) return attempt.continuous ? resume() : fail('silent')
		const review = attempt.review || text.length > 240
		if (!attempt.continuous || review || engines.reviewFirst.value) interrupt()
		else clearTurn()
		if (review) speechError.value = 'limit'
		onText(text.slice(0, 240), review, attempt.source, attempt.continuous && !review)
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
		mode: attempt => attempt.reuse ? 'commands' : 'start',
		navigation: true,
		onCommand: received,
		onTranscript(value, attempt) {
			if (!current(attempt)) return
			partial.value = value.replace(/\s+/gu, ' ').trim().slice(-240)
			attempt.turns?.revise(partial.value)
		},
		onComplete: (text, stats, attempt) => {
			if (stats.audio_duration_ms >= 14900) attempt.review = true
			received(text, attempt)
		},
		onError(kind, _, attempt) {
			if (!attempt || !current(attempt)) return
			if (kind === 'empty') return attempt.continuous ? resume() : fail('silent')
			if (kind === 'already_recording' || kind === 'navigation_busy') return fail('busy')
			if (kind === 'connection') return fail('sourceChanged')
			if (kind === 'authentication') return fail('authentication')
			if (kind === 'buffer_full' || kind === 'permission' || kind === 'interrupted' || kind === 'unsupported' ||
				kind === 'device' || kind === 'no-device') return fail(kind)
			fail('transcription')
		},
	})

	async function sendFile(attempt: Capture, clip: Blob) {
		const {controller, source, connection, engine} = attempt
		const timeout = setTimeout(() => {
			if (current(attempt)) fail('transcription')
		}, 30_000)
		try {
			const audio = await asBase64(clip)
			if (!current(attempt)) return
			const text = await transcribeCommand(source, audio, controller.signal, {
				connection_id: connection || undefined,
				site_engine: engine === 'clear' ? engine : undefined,
			})
			received(text, attempt)
		} catch (error) {
			if (!current(attempt)) return
			fail((error as {status?: number})?.status === 429 ? 'busy' : 'transcription')
		} finally {
			clearTimeout(timeout)
		}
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
			continuous: engines.mode.value === 'continuous',
			reuse: engines.mode.value === 'continuous' && !engines.reviewFirst.value &&
				(source === 'local' || (connection?.sample_rate === 24000 && isOpenAIStreamingModel(connection.model))),
			review: false,
		}
		active = attempt
		holding.value = true
		stage.value = 'requesting'
		attempt.turns = listenForTurns({
			signal: attempt.controller.signal,
			rate: attempt.rate,
			purpose: 'control',
			continuous: attempt.continuous,
			pause: engines.threshold.value,
			current: () => current(attempt),
			ready: () => { stage.value = 'listening' },
			frame: meter,
			stream: engines.live.value ? pcm => { if (current(attempt)) live.feed(pcm) } : undefined,
			turn(clip, limit) {
				attempt.review = limit
				stage.value = 'transcribing'
				level.value = 0
				if (clip) void sendFile(attempt, clip)
				else void live.stop()
			},
			stopped: interrupt,
			error: fail,
		})
	}

	// Auto-start is local only. Changing a provider never starts a microphone.
	watch(engines.showSettings, active => { if (active) touched = true }, {flush: 'sync'})
	watch(engines.fetched, ready => {
		if (!touched && ready && !engines.failed.value && engines.autoStart.value && engines.local.value &&
			engines.source.value === 'local' && !document.hidden && panelOpen.value) start()
	}, {immediate: true})
	watch(microphoneInUse, value => {
		if (value && active) fail('inUse')
	})
	// Revalidating a grant can remove a model or change the default even
	// when the explicit preference itself has not changed. Do not silently
	// move the next utterance of a running session to a different provider.
	watch(() => JSON.stringify(engines.personalModel.value), () => {
		if (active?.source === 'personal') fail('sourceChanged')
	}, {flush: 'sync'})
	watch([engines.source, engines.siteEngine, engines.speechID, engines.mode, engines.pause], () => {
		if (active) interrupt()
	}, {flush: 'sync'})
	watch(holding, value => { voiceControlActive.value = value }, {immediate: true, flush: 'sync'})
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
		holding,
		connecting: computed(() => live.stage.value === 'connecting'),
		start,
		resume,
		suspend() {
			if (!active) return
			active.turns?.suspend()
			voiceControlActive.value = false
		},
		stop() {
			if (!active || stage.value !== 'listening') return
			active.continuous = false
			active.turns?.stop()
		},
		interrupt,
	}
}
