import {computed, onScopeDispose, ref, watch} from 'vue'
import {useQuery} from '@tanstack/vue-query'
import {useI18n} from 'vue-i18n'

import {captureClientRequestContext, isClientRequestContextCurrent, type ClientRequestContext} from '@/client/requestContext'
import {navigationCapabilitiesQuery, type SiteEngine} from '@/client/queries/navigation'
import {supportsLiveSpeechRecording, useLiveSpeechRecording, type LiveSpeechStats} from '@/composables/useLiveSpeechRecording'
import {microphoneInUse, voiceControlActive} from '@/composables/navigation/microphone'
import {connectionLabel, type ConnectionChoice} from '@/helpers/aiConnections'
import {isOpenAIStreamingModel} from '@/helpers/speechProviders'
import {listenForTurns, type VoiceTurns} from './turns'

type DictationSource = {
	id: string
	label: string
	siteEngine?: SiteEngine
	connection?: ConnectionChoice
}

type Owner = {
	request: ClientRequestContext
	chat: string
	controller: AbortController
	source: DictationSource
	stamp: string
	rate: number
	multiple: boolean
	turns?: VoiceTurns
}

function supportsMultiple(source: DictationSource) {
	const connection = source.connection
	if (!connection) return false
	if (connection.protocol === 'openai-realtime') {
		return isOpenAIStreamingModel(connection.model)
	}
	return connection.protocol === 'dashscope-asr' || connection.protocol === 'qwen-asr-realtime'
}

// Captions are an overlay. A confirmed phrase alone may enter the editable
// draft. A dictation session has no route resolver, intent model or send path.
export function useContinuousDictation(options: {
	chat: () => string
	visible: () => boolean
	connections: () => readonly ConnectionChoice[]
	preferred: () => string | undefined
	append: (text: string) => boolean
	measured: (stats: LiveSpeechStats) => void
	notice: (message: string) => void
}) {
	const {t} = useI18n({useScope: 'global'})
	const menuOpen = ref(false)
	const supported = supportsLiveSpeechRecording('openai-realtime')
	const capabilities = useQuery({
		...navigationCapabilitiesQuery(),
		enabled: computed(() => supported && menuOpen.value && options.visible()),
	})
	const sources = computed<DictationSource[]>(() => {
		if (!supported) return []
		const items: DictationSource[] = []
		const site = capabilities.data.value
		if (site?.local && site.streaming) {
			items.push({id: 'site:balanced', siteEngine: 'balanced', label: t('voiceNav.local') + ' · ' + t('voiceNav.balanced')})
			if (site.alternate) items.push({id: 'site:clear', siteEngine: 'clear', label: t('voiceNav.local') + ' · ' + t('voiceNav.clearModel')})
		}
		for (const c of options.connections()) {
			if (!c.id || c.kind !== 'transcription' || c.speech?.disabled || !supportsLiveSpeechRecording(c.protocol)) continue
			items.push({id: 'asr:' + c.id, label: connectionLabel(c) + (c.name?.includes(c.model ?? '') ? '' : ' · ' + c.model), connection: c})
		}
		return items
	})
	const selected = ref('')
	// A merely *available* cloud service is never an implicit destination.
	const sourceID = computed({
		get() {
			if (selected.value) return selected.value
			const preferred = options.preferred()
			if (preferred) return 'asr:' + preferred
			return sources.value.find(s => s.siteEngine)?.id ?? ''
		},
		set(id: string) { selected.value = id },
	})
	const choice = computed(() => sources.value.find(s => s.id === sourceID.value))
	const stamp = computed(() => JSON.stringify([choice.value?.id, choice.value?.connection]))
	const active = ref(false)
	const recording = ref(false)
	const stopping = ref(false)
	const requesting = ref(false)
	const voiced = ref(false)
	const elapsed = ref(0)
	const caption = ref('')
	const count = ref(0)
	const level = ref(0)
	let session: Owner | undefined
	let startedAt = 0

	function current(s: Owner) {
		return session === s && !s.controller.signal.aborted && !document.hidden &&
			options.visible() && options.chat() === s.chat && isClientRequestContextCurrent(s.request) && stamp.value === s.stamp
	}

	function cancel() {
		const previous = session
		session = undefined
		previous?.controller.abort()
		live.cancel()
		recording.value = requesting.value = stopping.value = active.value = voiced.value = false
		caption.value = ''
		elapsed.value = level.value = count.value = 0
	}

	function fail(kind: string) {
		cancel()
		switch (kind) {
			case 'permission':
			case 'unsupported':
			case 'device':
			case 'no-device':
			case 'inUse':
			case 'interrupted':
			case 'authentication':
			case 'buffer_full':
				return options.notice(t('voiceNav.errors.' + kind))
			case 'navigation_busy':
			case 'already_recording':
				return options.notice(t('voiceNav.errors.busy'))
			case 'connection':
				return options.notice(t('voiceNav.errors.sourceChanged'))
			default:
				return options.notice(t('aronaVoice.dictationError'))
		}
	}

	function next(s: Owner) {
		caption.value = ''
		voiced.value = false
		s.turns?.resume()
	}

	function append(value: string, s: Owner) {
		const text = value.trim()
		if (!text || !current(s)) return
		if (!options.append(text)) return cancel()
		count.value++
	}

	const live = useLiveSpeechRecording<Owner>({
		capture: () => session!,
		isCurrent: current,
		connectionID: s => s.source.connection?.id ?? '',
		siteEngine: s => s.source.siteEngine,
		sampleRate: s => s.rate,
		mode: s => s.source.siteEngine ? 'commands' : s.multiple ? 'dictate' : 'start',
		onCommand(text, s) {
			append(text, s)
			if (current(s)) next(s)
		},
		onConfirmed: append,
		onTranscript(value, s) {
			if (!current(s)) return
			caption.value = value.trim()
			s.turns?.revise(value)
		},
		onComplete(text, stats, s) {
			if (!current(s)) return
			caption.value = ''
			options.measured(stats)
			if (!s.multiple) append(text, s)
			if (current(s)) next(s)
		},
		onError(kind, _, s) {
			if (!s || !current(s)) return
			if (kind === 'empty') return next(s)
			fail(kind)
		},
	})

	function start() {
		const source = choice.value
		if (!source || active.value || document.hidden || !options.visible()) return
		if (voiceControlActive.value || microphoneInUse.value) return options.notice(t('voiceNav.errors.inUse'))
		const s: Owner = {
			request: captureClientRequestContext(),
			chat: options.chat(),
			source,
			stamp: stamp.value,
			rate: source.connection?.protocol === 'openai-realtime' ? 24000 : 16000,
			multiple: supportsMultiple(source),
			controller: new AbortController(),
		}
		session = s
		active.value = requesting.value = true
		startedAt = 0
		s.turns = listenForTurns({
			signal: s.controller.signal,
			rate: s.rate,
			purpose: 'dictation',
			site: Boolean(source.siteEngine),
			multiple: s.multiple,
			continuous: true,
			pause: 'adaptive',
			current: () => current(s),
			ready() {
				if (!startedAt) startedAt = performance.now()
				requesting.value = false
				recording.value = !stopping.value
			},
			frame(frame) {
				level.value = frame.level
				voiced.value = frame.voiced && frame.pause < 1
				elapsed.value = Math.floor((performance.now() - startedAt) / 1000)
			},
			stream(pcm) { if (current(s)) live.feed(pcm) },
			turn() {
				level.value = 0
				void live.stop()
			},
			stopped: cancel,
			error: fail,
		})
	}

	function stop() {
		if (!session || stopping.value) return
		if (requesting.value) return cancel()
		recording.value = false
		stopping.value = true
		session.turns?.stop()
	}

	const status = computed(() => {
		if (requesting.value) return t('voiceNav.step.requesting')
		if (stopping.value || live.stopping.value) return t('aronaVoice.completingPhrase')
		if (live.stage.value === 'connecting') return t('voiceNav.connecting')
		if (voiced.value) return t('aronaVoice.dictating')
		return count.value ? t('aronaVoice.waitingCount', {count: count.value}) : t('aronaVoice.waiting')
	})

	watch([stamp, options.visible, options.chat], () => {
		if (session && !current(session)) cancel()
	}, {flush: 'sync'})
	onScopeDispose(cancel)
	return {
		menuOpen, sources, sourceID, choice, supported, loading: capabilities.isFetching,
		active, recording, requesting, stopping, elapsed, caption, status, level, count, start, stop, cancel,
	}
}
