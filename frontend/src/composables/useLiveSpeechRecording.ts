import {computed, onScopeDispose, ref, shallowRef} from 'vue'
import {
	captureClientRequestContext,
	isClientRequestContextCurrent,
	type ClientRequestContext,
} from '@/client/requestContext'
import {
	openLiveSpeechSocket,
	type LiveSpeechEvent,
	type LiveSpeechMode,
	type LiveSpeechStats,
} from '@/client/queries/liveSpeech'
import pcmWorkletURL from '@/worklets/livePcmCapture.js?url'
import {captureError} from '@/helpers/audioCapture'
import type {SiteEngine} from '@/client/queries/navigation'
import {pcmLevel} from '@/helpers/voiceMeter'
import {MAX_TRANSCRIPT_BYTES, SpeechTranscript} from '@/helpers/speechTranscript'

export type {LiveSpeechStats} from '@/client/queries/liveSpeech'
export type LiveSpeechStage = 'idle' | 'permission' | 'connecting' | 'recording' | 'flushing' | 'draining' | 'finishing'

const SAMPLE_RATE = 16000
const MAX_SECONDS = 180
const MAX_BYTES = 16 * 1024 * 1024
const MAX_QUEUE_SECONDS = 6

export function supportsLiveSpeechRecording(protocol: string | undefined): boolean {
	return ['dashscope-asr', 'qwen-asr-realtime', 'openai-realtime'].includes(protocol ?? '') &&
		typeof window !== 'undefined' && window.isSecureContext === true &&
		typeof window.AudioContext === 'function' && typeof window.AudioWorkletNode === 'function' &&
		typeof window.WebSocket === 'function' && Boolean(navigator.mediaDevices?.getUserMedia)
}

type Session<Owner> = {
	owner: Owner,
	request: ClientRequestContext,
	connectionID: string,
	siteEngine?: SiteEngine,
	maxSeconds: number,
	rate: number,
	current: () => boolean,
	// Turn-based listeners own a single microphone outside the per-turn socket.
	context?: AudioContext,
	external: boolean,
	mode: LiveSpeechMode,
	command?: {count: number, id: string, committing: boolean, idle?: ReturnType<typeof setTimeout>},
	stream?: MediaStream,
	node?: AudioWorkletNode,
	source?: MediaStreamAudioSourceNode,
	silent?: GainNode,
	socket?: WebSocket,
	queue: ArrayBuffer[],
	queueBytes: number,
	capturedBytes: number,
	nextSendAt: number,
	startedAt: number,
	ready: boolean,
	ending: boolean,
	stopSent: boolean,
	closed: boolean,
	captureClosed: boolean,
	segments: SpeechTranscript,
	completion: Promise<void>,
	complete: () => void,
	flushed?: () => void,
	timer?: ReturnType<typeof setInterval>,
	pumpTimer?: ReturnType<typeof setTimeout>,
	readyDeadline?: ReturnType<typeof setTimeout>,
	flushDeadline?: ReturnType<typeof setTimeout>,
	finishDeadline?: ReturnType<typeof setTimeout>,
	requestID: string,
	model: string,
	endpoint: string,
}

/** One short dictation owns one bounded PCM stream; disconnects never replay unknown audio. */
export function useLiveSpeechRecording<Owner>(options: {
	capture: () => Owner,
	isCurrent: (owner: Owner) => boolean,
	connectionID: (owner: Owner) => string,
	sampleRate?: (owner: Owner) => number,
	siteEngine?: (owner: Owner) => SiteEngine | undefined,
	mode?: (owner: Owner) => LiveSpeechMode,
	navigation?: boolean,
	onCommand?: (text: string, owner: Owner) => void,
	onConfirmed?: (text: string, owner: Owner) => void,
	onFrame?: (pcm: ArrayBuffer, owner: Owner) => void,
	onComplete: (text: string, stats: LiveSpeechStats, owner: Owner) => void,
	onError: (kind: string, message?: string, owner?: Owner) => void,
	onTranscript?: (text: string, owner: Owner) => void,
}) {
	const recording = ref(false)
	const requesting = ref(false)
	const stopping = ref(false)
	const elapsed = ref(0)
	const level = ref(0)
	const stage = ref<LiveSpeechStage>('idle')
	const liveText = ref('')
	const partial = ref('')
	const stats = shallowRef<LiveSpeechStats>()
	const model = ref('')
	const endpoint = ref('')
	const bufferedSeconds = ref(0)
	const active = computed(() => recording.value || requesting.value || stopping.value)
	let generation = 0
	let disposed = false
	let session: Session<Owner> | undefined

	function closeCapture(s: Session<Owner>) {
		if (s.captureClosed) return
		s.captureClosed = true
		if (s === session) level.value = 0
		if (!s.context) return
		s.context.onstatechange = null
		for (const track of s.stream?.getTracks() ?? []) {
			track.onended = null
			track.onmute = null
			track.stop()
		}
		s.node?.disconnect()
		s.node?.port.close?.()
		s.source?.disconnect()
		s.silent?.disconnect()
		void s.context.close().catch(() => {})
	}

	function cleanup(s: Session<Owner>) {
		if (s.closed) return
		s.closed = true
		clearInterval(s.timer)
		clearTimeout(s.pumpTimer)
		clearTimeout(s.readyDeadline)
		clearTimeout(s.flushDeadline)
		clearTimeout(s.finishDeadline)
		clearTimeout(s.command?.idle)
		s.flushed?.()
		s.flushed = undefined
		closeCapture(s)
		s.socket?.close()
		s.queue.length = 0
		s.queueBytes = 0
		s.segments.clear()
		s.complete()
		if (session === s) {
			if (!s.current()) {
				liveText.value = ''
				partial.value = ''
				stats.value = undefined
				model.value = ''
				endpoint.value = ''
			}
			session = undefined
			recording.value = false
			requesting.value = false
			stopping.value = false
			stage.value = 'idle'
			bufferedSeconds.value = 0
		}
	}

	function fail(s: Session<Owner>, code: string, message = '') {
		const report = s.current() && !s.closed
		cleanup(s)
		// liveText includes unconfirmed partials; only done can call onComplete.
		if (report) options.onError(code, message, s.owner)
	}

	function pump(s: Session<Owner>) {
		clearTimeout(s.pumpTimer)
		s.pumpTimer = undefined
		if (!s.current() || s.closed) return cleanup(s)
		if (!s.ready || s.stopSent || s.socket?.readyState !== WebSocket.OPEN) return
		if (s.queueBytes + s.socket.bufferedAmount > s.rate * 2 * MAX_QUEUE_SECONDS) return fail(s, 'buffer_full')
		if (s.queue.length) {
			const wait = Math.max(0, s.nextSendAt - performance.now())
			if (wait > 0 || s.socket.bufferedAmount > s.rate * 2 * 2) {
				s.pumpTimer = setTimeout(() => pump(s), Math.max(wait, 50))
				return
			}
			const frame = s.queue.shift()!
			s.queueBytes -= frame.byteLength
			try {
				s.socket.send(frame)
			} catch {
				return fail(s, 'network')
			}
			s.nextSendAt = performance.now() + frame.byteLength / (s.rate * 2) * 500
			bufferedSeconds.value = (s.queueBytes + s.socket.bufferedAmount) / (s.rate * 2)
			if (s.queue.length) {
				s.pumpTimer = setTimeout(() => pump(s), Math.max(1, s.nextSendAt - performance.now()))
				return
			}
		}
		if (!s.command?.committing && (!s.ending || !s.captureClosed)) return
		if (!s.capturedBytes) return fail(s, 'empty')
		try {
			s.stopSent = true
			stage.value = 'finishing'
			s.socket.send(JSON.stringify({action: s.command ? 'commit' : 'stop'}))
		} catch {
			fail(s, 'network')
		}
	}

	// A command is usable only after our own end-of-turn barrier and the
	// server's matched provider acknowledgement. Reuse an idle socket briefly,
	// releasing it well before its bounded lifetime or command count.
	function commandEvent(s: Session<Owner>, event: Extract<LiveSpeechEvent, {type: 'transcript'}>) {
		const cmd = s.command!
		if (s.siteEngine && event.id !== String(cmd.count + 1)) return fail(s, 'protocol')
		if (cmd.id && cmd.id !== event.id) return fail(s, 'protocol')
		cmd.id = event.id
		if (!event.final) {
			options.onTranscript?.(event.text, s.owner)
			return
		}
		if (!cmd.committing || !s.stopSent) return fail(s, 'protocol')
		clearTimeout(s.finishDeadline)
		s.segments.clear()
		cmd.id = ''
		s.capturedBytes = 0
		s.stopSent = cmd.committing = false
		stage.value = 'recording'
		if (++cmd.count >= 48 || performance.now() - s.startedAt >= 120_000) cleanup(s)
		else cmd.idle = setTimeout(() => cleanup(s), 12_000)
		options.onCommand?.(event.text, s.owner)
	}

	function receive(s: Session<Owner>, event: LiveSpeechEvent) {
		if (!s.current() || s.closed) return cleanup(s)
		if (event.type === 'error') {
			return fail(s, typeof event.code === 'string' && event.code.length <= 100 ? event.code : 'protocol',
				typeof event.message === 'string' ? event.message.slice(0, 2000) : '')
		}
		if (event.type === 'ready') {
			if (s.ready || event.sample_rate !== s.rate || event.max_seconds !== s.maxSeconds ||
				typeof event.model !== 'string' || typeof event.endpoint !== 'string' ||
				typeof event.request_id !== 'string' || !event.request_id || event.request_id.length > 128) {
				return fail(s, 'protocol')
			}
			clearTimeout(s.readyDeadline)
			// A site running the single-turn protocol still understands control.
			// Keep any queued stop, but never send it a multi-turn commit.
			if (s.siteEngine && s.command && event.turns !== true) {
				s.ending = s.captureClosed = s.command.committing
				s.command = undefined
				s.mode = 'start'
			}
			s.ready = true
			s.requestID = event.request_id
			s.model = event.model
			s.endpoint = event.endpoint
			model.value = event.model
			endpoint.value = event.endpoint
			if (!s.ending && (s.node || s.external)) stage.value = 'recording'
			pump(s)
			return
		}
		if (!s.ready) return fail(s, 'protocol')
		if (event.type === 'transcript') {
			const update = s.segments.update(event)
			if (update === false) return fail(s, 'protocol')
			if (!update) return
			if (s.command) return commandEvent(s, event)
			liveText.value = update.text
			partial.value = update.partial
			options.onTranscript?.(s.mode === 'dictate' ? update.preview : update.text, s.owner)
			if (s.mode === 'dictate' && update.appended && !s.closed && s.current()) options.onConfirmed?.(update.appended, s.owner)
			return
		}
		if (s.command || !s.stopSent || event.request_id !== s.requestID || typeof event.text !== 'string' ||
			new TextEncoder().encode(event.text).byteLength > MAX_TRANSCRIPT_BYTES ||
			(s.mode === 'dictate' && !s.segments.matches(event.text)) ||
			![event.elapsed_ms, event.first_text_ms, event.audio_duration_ms, event.finish_ms]
				.every(value => typeof value === 'number' && Number.isFinite(value) && value >= 0)) return fail(s, 'protocol')
		if (!event.text.trim()) return fail(s, 'empty')
		const result: LiveSpeechStats = {
			elapsed_ms: event.elapsed_ms,
			first_text_ms: event.first_text_ms,
			audio_duration_ms: event.audio_duration_ms,
			finish_ms: event.finish_ms,
			request_id: event.request_id,
			model: s.model,
			endpoint: s.endpoint,
		}
		liveText.value = event.text
		partial.value = ''
		stats.value = result
		cleanup(s)
		options.onComplete(event.text, result, s.owner)
	}

	function enqueue(s: Session<Owner>, pcm: ArrayBuffer) {
		if (!s.current() || s.closed) return cleanup(s)
		if (s.captureClosed) return
		if (s.command?.committing) return fail(s, 'protocol')
		clearTimeout(s.command?.idle)
		if (!pcm.byteLength || pcm.byteLength % 2 || pcm.byteLength > s.rate * 2 / 10) return fail(s, 'protocol')
		const remaining = Math.min(MAX_BYTES, s.rate * 2 * s.maxSeconds) - s.capturedBytes
		const frame = pcm.byteLength > remaining ? pcm.slice(0, remaining) : pcm
		if (s.queueBytes + frame.byteLength + (s.socket?.bufferedAmount ?? 0) > s.rate * 2 * MAX_QUEUE_SECONDS) {
			return fail(s, 'buffer_full')
		}
		if (frame.byteLength) {
			s.capturedBytes += frame.byteLength
			s.queueBytes += frame.byteLength
			s.queue.push(frame)
			bufferedSeconds.value = (s.queueBytes + (s.socket?.bufferedAmount ?? 0)) / (s.rate * 2)
			if (!s.ending) {
				if (options.onFrame) options.onFrame(frame, s.owner)
				else if (!s.external) level.value = pcmLevel(frame)
			}
			pump(s)
		}
		if (!s.ending && !s.closed && s.capturedBytes >= s.rate * 2 * s.maxSeconds) void stop()
	}

	async function beginCapture(s: Session<Owner>, context: AudioContext) {
		try {
			await context.audioWorklet.addModule(pcmWorkletURL)
			if (!s.current() || s.closed || s.ending) return cleanup(s)
			const node = new AudioWorkletNode(context, 'astering-live-pcm', {processorOptions: {rate: s.rate}})
			s.node = node
			node.port.onmessage = event => {
				if (!s.current() || s.closed) return cleanup(s)
				if (s.captureClosed) return
				if (event.data === 'flushed') return s.flushed?.()
				if (event.data === 'overflow') return fail(s, 'buffer_full')
				if (!(event.data instanceof ArrayBuffer)) return fail(s, 'protocol')
				node.port.postMessage('ack')
				enqueue(s, event.data)
			}
			s.source = context.createMediaStreamSource(s.stream!)
			s.silent = context.createGain()
			s.silent.gain.value = 0
			s.source.connect(node).connect(s.silent).connect(context.destination)
			s.startedAt = performance.now()
			requesting.value = false
			recording.value = true
			stage.value = s.ready ? 'recording' : 'connecting'
			for (const track of s.stream!.getTracks()) {
				track.onended = () => { if (!s.ending) fail(s, 'interrupted') }
				track.onmute = () => { if (!s.ending) fail(s, 'interrupted') }
			}
			context.onstatechange = () => {
				if (!s.ending && !s.closed && context.state !== 'running') fail(s, 'interrupted')
			}
		} catch {
			if (s.current() && !s.closed) fail(s, 'unsupported')
			else cleanup(s)
		}
	}

	async function connect(s: Session<Owner>) {
		s.readyDeadline = setTimeout(() => fail(s, 'network'), 10_000)
		try {
			const socket = await openLiveSpeechSocket({
				context: s.request,
				connectionID: s.connectionID,
				siteEngine: s.siteEngine,
				mode: s.mode,
				navigation: options.navigation,
				isCurrent: () => s.current() && !s.closed,
				onEvent: event => receive(s, event),
				onClose: () => {
					if (!s.closed) fail(s, 'network')
				},
			})
			if (!s.current() || s.closed) socket.close()
			else s.socket = socket
		} catch (cause) {
			if (s.current() && !s.closed) {
				const rejected = (cause as {failure?: {kind?: string}})?.failure?.kind === 'rejected'
				fail(s, rejected ? 'authentication' : 'network')
			} else cleanup(s)
		}
	}

	async function start(external = false) {
		if (disposed || active.value) return
		const owner = options.capture()
		if (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia ||
			!window.AudioContext || !window.AudioWorkletNode || !window.WebSocket) {
			options.onError('unsupported', '', owner)
			return
		}
		const request = captureClientRequestContext()
		const connectionID = options.connectionID(owner)
		const siteEngine = options.siteEngine?.(owner)
		const mode = external ? options.mode?.(owner) ?? 'start' : 'start'
		const rate = options.sampleRate?.(owner) ?? SAMPLE_RATE
		if (rate !== SAMPLE_RATE && (rate !== 24000 || siteEngine)) return options.onError('unsupported', '', owner)
		if ((!connectionID && !siteEngine) || !options.isCurrent(owner)) return
		let context: AudioContext | undefined
		try {
			if (!external) context = new AudioContext({latencyHint: 'interactive'})
		} catch {
			options.onError('unsupported', '', owner)
			return
		}
		const attempt = ++generation
		let complete!: () => void
		const completion = new Promise<void>(resolve => { complete = resolve })
		const s: Session<Owner> = {
			owner,
			request,
			connectionID,
			siteEngine,
			rate,
			maxSeconds: siteEngine ? 15 : MAX_SECONDS,
			current: () => !disposed && attempt === generation && options.isCurrent(owner) && isClientRequestContextCurrent(request),
			context,
			external,
			mode,
			command: mode === 'commands' ? {count: 0, id: '', committing: false} : undefined,
			queue: [],
			queueBytes: 0,
			capturedBytes: 0,
			nextSendAt: 0,
			startedAt: performance.now(),
			ready: false,
			ending: false,
			stopSent: false,
			closed: false,
			captureClosed: false,
			segments: new SpeechTranscript(),
			completion,
			complete,
			requestID: '',
			model: '',
			endpoint: '',
		}
		session = s
		requesting.value = true
		stage.value = 'permission'
		elapsed.value = 0
		liveText.value = ''
		partial.value = ''
		stats.value = undefined
		model.value = ''
		endpoint.value = ''
		if (!context) {
			requesting.value = false
			recording.value = true
			stage.value = 'connecting'
			return connect(s)
		}
		s.timer = setInterval(() => {
			if (!s.current()) return cleanup(s)
			if (!s.node || s.ending) return
			elapsed.value = Math.min(s.maxSeconds, Math.max(0, (performance.now() - s.startedAt) / 1000))
			if (elapsed.value >= s.maxSeconds) void stop()
		}, 250)
		try {
			// Resume in the user gesture; audio capture and authentication then prepare concurrently.
			const resumed = context.resume().then(() => true, () => {
				if (s.current() && !s.closed) fail(s, 'interrupted')
				else cleanup(s)
				return false
			})
			const stream = await navigator.mediaDevices.getUserMedia({
				audio: {channelCount: 1, echoCancellation: true, noiseSuppression: true},
			})
			if (!s.current() || s.closed) {
				stream.getTracks().forEach(track => track.stop())
				return cleanup(s)
			}
			s.stream = stream
			if (!await resumed) return
			if (!s.current() || s.closed) return cleanup(s)
			if (context.state !== 'running') return fail(s, 'interrupted')
			if (!context.audioWorklet || context.sampleRate < s.rate) return fail(s, 'unsupported')
			stage.value = 'connecting'
			await Promise.all([beginCapture(s, context), connect(s)])
		} catch (cause) {
			if (s.current() && !s.closed) fail(s, captureError(cause))
			else cleanup(s)
		}
	}

	function cancel() {
		generation++
		if (session) cleanup(session)
		liveText.value = ''
		partial.value = ''
		stats.value = undefined
	}

	async function stop() {
		const s = session
		if (!s || s.closed) return
		if (s.ending) return s.completion
		if (!s.node && !s.external) return cancel()
		if (!s.current()) return cleanup(s)
		if (s.command) {
			if (s.command.committing) return
			s.command.committing = true
			s.finishDeadline = setTimeout(() => fail(s, 'finalize_timeout'), 30_000)
			stage.value = 'draining'
			pump(s)
			return
		}
		s.ending = true
		recording.value = false
		stopping.value = true
		stage.value = 'flushing'
		s.finishDeadline = setTimeout(() => fail(s, 'finalize_timeout'), 30_000)
		if (!s.external) await new Promise<void>(resolve => {
			s.flushed = resolve
			s.flushDeadline = setTimeout(() => fail(s, 'finalize_timeout'), 1500)
			try {
				s.node!.port.postMessage('flush')
			} catch {
				fail(s, 'interrupted')
			}
		})
		clearTimeout(s.flushDeadline)
		s.flushed = undefined
		if (!s.current() || s.closed) return cleanup(s)
		closeCapture(s)
		stage.value = 'draining'
		pump(s)
		return s.completion
	}

	const onHidden = () => { if (document.hidden) cancel() }
	const onLeave = () => cancel()
	document.addEventListener('visibilitychange', onHidden)
	document.addEventListener('freeze', onLeave)
	window.addEventListener('pagehide', onLeave)
	onScopeDispose(() => {
		disposed = true
		document.removeEventListener('visibilitychange', onHidden)
		document.removeEventListener('freeze', onLeave)
		window.removeEventListener('pagehide', onLeave)
		cancel()
	})
	return {
		recording,
		requesting,
		stopping,
		elapsed,
		level,
		stage,
		liveText,
		partial,
		stats,
		model,
		endpoint,
		bufferedSeconds,
		start: () => start(),
		// The caller stops feeding at the end of one turn. No second
		// microphone is opened, and 'stop' still waits for the server final.
		feed(pcm: ArrayBuffer) {
			if (!session) void start(true)
			if (session?.external && !session.ending) enqueue(session, pcm)
		},
		stop,
		cancel,
	}
}
