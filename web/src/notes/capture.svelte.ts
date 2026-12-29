// Browser capture and bounded PCM pipeline ported from Astering .81
// frontend/src/composables/useLiveNoteRecording.ts. Never persist PCM.
import { onDestroy } from 'svelte'
import type { Session as Account } from '../core/session'
import type { AsterNoteSegment } from '@sdk/types.gen'
import { normalizeReceipt, type Receipt } from './model'
import pcmWorkletURL from './livePcmCapture.js?url&no-inline'

export type LiveNoteTranscriptState = {
	segment_count: number
	transcript_bytes: number
	updated: string
	article_revision?: number
}

export type LiveNoteReceipt = { segment: AsterNoteSegment; stats: LiveNoteTranscriptState }

export type UnconfirmedCaption = {
	key: string
	text: string
	recordingID: string
	connectionID: string
	clientID?: string
	after?: number
}

export type LiveNoteServerDiagnostics = {
	elapsed_ms: number
	received_bytes: number
	audio_duration_ms: number
	last_audio_ms: number
	partial_updates: number
	saved_segments: number
	first_text_ms: number
	last_text_ms: number
}

export type LiveNoteTrace = {
	request_id?: string
	provider_code?: string
	provider_request_id?: string
	provider_task_id?: string
	diagnostics?: LiveNoteServerDiagnostics
}

export type LiveNoteEvent =
	| ({
			type: 'ready'
			sample_rate: number
			offset_ms: number
			rotate_seconds: number
			model: string
			endpoint: string
	  } & LiveNoteTrace)
	| { type: 'partial'; id: string; text: string }
	| ({ type: 'segment'; id: string } & LiveNoteReceipt)
	| ({ type: 'done' } & LiveNoteTrace)
	| ({ type: 'error'; code: string; message?: string; text?: string } & LiveNoteTrace)

export type LiveRecordingState =
	'idle' | 'permission' | 'connecting' | 'recording' | 'reconnecting' | 'stopping' | 'paused'

export type LiveNoteDiagnostics = {
	capturedBytes: number
	captureFrames: number
	uploadFrames: number
	rms: number
	peak: number
	captureAgeSeconds: number | null
	uploadAgeSeconds: number | null
	transcriptAgeSeconds: number | null
	warning: '' | 'capture_waiting' | 'input_quiet' | 'upload_waiting' | 'recognizer_waiting'
	microphoneName: string
	requestID: string
	providerCode: string
	providerRequestID: string
	providerTaskID: string
	server?: LiveNoteServerDiagnostics
}

type Session = {
	current: () => boolean
	noteID: number
	connectionID: string
	connectionVersion?: string
	language: string
	life: AbortController
	stream?: MediaStream
	context: AudioContext
	node?: AudioWorkletNode
	source?: MediaStreamAudioSourceNode
	silent?: GainNode
	socket?: WebSocket
	wire: number
	queue: ArrayBuffer[]
	queueBytes: number
	ready: boolean
	closingWire: boolean
	ending: boolean
	disposed: boolean
	captureClosed: boolean
	captured: number
	sent: number
	offset: number
	rate: number
	rotateAt: number
	reason: string
	timer?: ReturnType<typeof setInterval>
	pumpTimer?: ReturnType<typeof setTimeout>
	deadline?: ReturnType<typeof setTimeout>
	stopDeadline?: ReturnType<typeof setTimeout>
	flush?: () => void
	complete?: () => void
	lastPump: number
	wakeLock?: WakeLockSentinel
	wakeRequest?: boolean
	allowBackground: boolean
	keepAwake: boolean
	recordingID: string
	recordingStartedAt: string
	timezone: string
	appendToArticle: boolean
	retryTimer?: ReturnType<typeof setTimeout>
	retryCount: number
	connectedAt: number
	captureStartedAt?: number
	lastCaptureAt?: number
	lastUploadAt?: number
	lastTranscriptAt?: number
	lastSoundAt?: number
	quietStartedAt?: number
	unconfirmed: boolean
	lastReceiptCount: number
	lastReceiptID?: number
	partialID?: string
	partialAfter?: number
}

const MAX_BUFFER_SECONDS = 30
const MAX_RETRY_ATTEMPTS = 5

function emptyDiagnostics(): LiveNoteDiagnostics {
	return {
		capturedBytes: 0,
		captureFrames: 0,
		uploadFrames: 0,
		rms: 0,
		peak: 0,
		captureAgeSeconds: null,
		uploadAgeSeconds: null,
		transcriptAgeSeconds: null,
		warning: '',
		microphoneName: '',
		requestID: '',
		providerCode: '',
		providerRequestID: '',
		providerTaskID: '',
	}
}

/** A bounded microphone stream. Audio is never written to browser storage or uploaded as an attachment. */
export function capture(
	account: Account,
	options: {
		noteID: () => number
		connectionID: () => string
		connectionVersion?: () => string | undefined
		sampleRate: () => number
		language: () => string
		allowBackground?: () => boolean
		keepAwake?: () => boolean
		timezone?: () => string
		appendToArticle?: () => boolean
		onSegment: (receipt: Receipt) => void
		onRecover?: () => void
		lastSegmentID?: () => number | undefined
		onUnconfirmed?: (draft: UnconfirmedCaption) => void
		onClearUnconfirmed?: () => void
	},
) {
	const display = $state(initialDisplay())
	const active = () => !['idle', 'paused'].includes(display.state)
	let generation = 0
	let session: Session | undefined
	let disposed = false
	let retainCaption = true

	function closeCapture(s: Session) {
		if (s.captureClosed) return
		s.captureClosed = true
		s.context.onstatechange = null
		s.node?.disconnect()
		s.source?.disconnect()
		s.silent?.disconnect()
		s.stream?.getTracks().forEach((track) => {
			track.onended = null
			track.onmute = null
			track.stop()
		})
		void s.context.close().catch(() => {})
		void s.wakeLock?.release().catch(() => {})
		s.wakeLock = undefined
		display.screenAwake = false
	}

	function cleanup(s: Session) {
		if (s.disposed) return
		s.disposed = true
		s.life.abort()
		s.wire++
		closeCapture(s)
		clearInterval(s.timer)
		clearTimeout(s.pumpTimer)
		clearTimeout(s.deadline)
		clearTimeout(s.stopDeadline)
		clearTimeout(s.retryTimer)
		s.flush?.()
		s.flush = undefined
		s.socket?.close()
		s.queue.length = 0
		s.queueBytes = 0
		s.complete?.()
		if (session === s) {
			session = undefined
			display.state = s.reason ? 'paused' : 'idle'
			display.bufferedSeconds = 0
			display.bytesPerSecond = 0
			display.retryInSeconds = 0
			display.rotating = false
			display.diagnostics = s.current()
				? { ...display.diagnostics, rms: 0, peak: 0, warning: '' }
				: emptyDiagnostics()
		}
	}

	function updateDiagnostics(s: Session) {
		if (!s.current() || s.disposed || s.captureStartedAt === undefined) return
		const now = performance.now()
		const age = (timestamp: number | undefined) =>
			timestamp === undefined ? null : Math.max(0, (now - timestamp) / 1000)
		const captureAgeSeconds = age(s.lastCaptureAt)
		const uploadAgeSeconds = age(s.lastUploadAt)
		const transcriptAgeSeconds = age(s.lastTranscriptAt)
		let warning: LiveNoteDiagnostics['warning'] = ''
		if (!s.ending) {
			if (now - (s.lastCaptureAt ?? s.captureStartedAt) >= 3000) warning = 'capture_waiting'
			else if (s.quietStartedAt !== undefined && now - s.quietStartedAt >= 8000) warning = 'input_quiet'
			else if (s.queueBytes > s.rate * 2 * 3 && (uploadAgeSeconds === null || uploadAgeSeconds >= 3)) {
				warning = 'upload_waiting'
			} else if (
				s.ready &&
				s.lastSoundAt !== undefined &&
				s.lastSoundAt > (s.lastTranscriptAt ?? -1) &&
				uploadAgeSeconds !== null &&
				uploadAgeSeconds < 3 &&
				now - Math.max(s.lastTranscriptAt ?? s.connectedAt, s.connectedAt) >= 12000
			) {
				warning = 'recognizer_waiting'
			}
		}
		display.diagnostics = {
			...display.diagnostics,
			captureAgeSeconds,
			uploadAgeSeconds,
			transcriptAgeSeconds,
			warning,
			...(captureAgeSeconds !== null && captureAgeSeconds >= 1 ? { rms: 0, peak: 0 } : {}),
		}
	}

	function measureFrame(s: Session, frame: ArrayBuffer) {
		const samples = new DataView(frame)
		let squareSum = 0
		let peak = 0
		for (let index = 0; index < samples.byteLength; index += 2) {
			const value = samples.getInt16(index, true) / 32768
			squareSum += value * value
			peak = Math.max(peak, Math.abs(value))
		}
		const rms = Math.sqrt(squareSum / (samples.byteLength / 2))
		const now = performance.now()
		s.lastCaptureAt = now
		// This threshold only explains the input meter; every PCM sample is still uploaded unchanged.
		if (rms > 0.001) {
			s.lastSoundAt = now
			s.quietStartedAt = undefined
		} else s.quietStartedAt ??= now
		display.diagnostics = {
			...display.diagnostics,
			capturedBytes: display.diagnostics.capturedBytes + frame.byteLength,
			captureFrames: display.diagnostics.captureFrames + 1,
			rms,
			peak,
		}
	}

	function receiveTrace(event: LiveNoteTrace, ready = false) {
		const identifier = (value: unknown) =>
			typeof value === 'string' && /^[\w.:-]{1,128}$/.test(value) ? value : ''
		const snapshot = ready ? undefined : event.diagnostics
		const valid =
			snapshot &&
			[
				snapshot.elapsed_ms,
				snapshot.received_bytes,
				snapshot.audio_duration_ms,
				snapshot.last_audio_ms,
				snapshot.partial_updates,
				snapshot.saved_segments,
				snapshot.first_text_ms,
				snapshot.last_text_ms,
			].every((value) => typeof value === 'number' && Number.isFinite(value) && value >= 0)
		display.diagnostics = {
			...display.diagnostics,
			requestID: identifier(event.request_id) || (ready ? '' : display.diagnostics.requestID),
			providerCode: identifier(event.provider_code),
			providerRequestID: identifier(event.provider_request_id),
			providerTaskID: identifier(event.provider_task_id),
			server: valid
				? {
						elapsed_ms: snapshot.elapsed_ms,
						received_bytes: snapshot.received_bytes,
						audio_duration_ms: snapshot.audio_duration_ms,
						last_audio_ms: snapshot.last_audio_ms,
						partial_updates: snapshot.partial_updates,
						saved_segments: snapshot.saved_segments,
						first_text_ms: snapshot.first_text_ms,
						last_text_ms: snapshot.last_text_ms,
					}
				: undefined,
		}
	}

	function keepCaption(s: Session) {
		if (!retainCaption || !display.partial.trim()) return
		options.onUnconfirmed?.({
			key: s.recordingID + ':' + s.wire,
			text: display.partial,
			recordingID: s.recordingID,
			connectionID: s.connectionID,
			clientID: s.partialID,
			after: s.partialAfter,
		})
	}

	function clearCaptions() {
		display.partial = ''
		if (session) session.partialID = undefined
		options.onClearUnconfirmed?.()
	}

	function fail(s: Session, code: string) {
		if (!s.current()) return cleanup(s)
		if (s.disposed) return
		display.error = code
		if (
			code === 'permission_changed' ||
			code === 'authentication' ||
			code === 'connection' ||
			code === 'note_unavailable'
		) {
			clearCaptions()
		} else if (s.unconfirmed || s.sent > 0) {
			keepCaption(s)
			display.partial = ''
			options.onRecover?.()
		}
		s.reason = code
		cleanup(s)
	}

	function retry(s: Session, noteID: number, connectionID: string) {
		if (s.disposed) return
		if (!s.current()) return cleanup(s)
		if (s.sent > 0) {
			display.recoveryWarning = true
			s.unconfirmed = true
			keepCaption(s)
		}
		display.partial = ''
		s.partialID = undefined
		s.partialAfter = undefined
		display.rotating = false
		// Never replay bytes handed to a failed wire: its last final may have committed without a receipt.
		s.offset += Math.round((s.sent / s.rate) * 1000)
		s.sent = 0
		s.ready = false
		s.closingWire = false
		s.wire++
		const previous = s.socket
		s.socket = undefined
		previous?.close()
		clearTimeout(s.deadline)
		clearTimeout(s.pumpTimer)
		clearTimeout(s.retryTimer)
		if (++s.retryCount > MAX_RETRY_ATTEMPTS) {
			fail(s, 'retry_exhausted')
			return
		}
		display.retryAttempt = s.retryCount
		display.state = s.ending ? 'stopping' : 'reconnecting'
		const delay = Math.min(8_000, 500 * 2 ** (s.retryCount - 1))
		display.retryInSeconds = delay / 1000
		s.retryTimer = setTimeout(() => {
			s.retryTimer = undefined
			display.retryInSeconds = 0
			if (!s.current() || s.disposed) return cleanup(s)
			void connect(s, noteID, connectionID)
		}, delay)
	}

	function connectionFailed(s: Session, cause: unknown) {
		if (!s.current()) return cleanup(s)
		if ([401, 403].includes((cause as { status: number })?.status)) {
			fail(s, 'authentication')
			return
		}
		retry(s, s.noteID, s.connectionID)
	}

	function pump(s: Session) {
		clearTimeout(s.pumpTimer)
		if (!s.current() || !s.ready || s.closingWire || s.socket?.readyState !== WebSocket.OPEN) return
		if (s.socket.bufferedAmount > s.rate * 2 * 4) {
			retry(s, s.noteID, s.connectionID)
			return
		}
		if (s.queue.length) {
			// At most 2x real time catches up after an upstream rotation, without an upload burst.
			const wait = Math.max(0, 50 - (performance.now() - s.lastPump))
			if (wait > 0) {
				s.pumpTimer = setTimeout(() => pump(s), wait)
				return
			}
			const frame = s.queue.shift()!
			s.queueBytes -= frame.byteLength
			try {
				s.socket.send(frame)
			} catch {
				// A thrown send never handed this frame to the transport.
				s.queue.unshift(frame)
				s.queueBytes += frame.byteLength
				retry(s, s.noteID, s.connectionID)
				return
			}
			s.sent += frame.byteLength / 2
			s.lastUploadAt = performance.now()
			display.diagnostics = { ...display.diagnostics, uploadFrames: display.diagnostics.uploadFrames + 1 }
			s.lastPump = performance.now()
			display.sentBytes += frame.byteLength
			display.bufferedSeconds = s.queueBytes / 2 / s.rate
			if (s.queue.length) s.pumpTimer = setTimeout(() => pump(s), 50)
		}
		if (s.ending && s.captureClosed && !s.queue.length) finishWire(s)
		else if (!s.ending && s.sent / s.rate >= s.rotateAt) {
			display.state = 'reconnecting'
			display.rotating = true
			finishWire(s)
		}
	}

	function finishWire(s: Session) {
		if (!s.ready || s.closingWire || s.socket?.readyState !== WebSocket.OPEN) return
		s.closingWire = true
		try {
			s.socket.send(JSON.stringify({ action: 'stop' }))
		} catch {
			retry(s, s.noteID, s.connectionID)
			return
		}
		clearTimeout(s.deadline)
		s.deadline = setTimeout(() => fail(s, 'finalize_timeout'), 40_000)
	}

	async function connect(s: Session, noteID: number, connectionID: string) {
		const wire = ++s.wire
		const wireCurrent = () => s.current() && !s.disposed && s.wire === wire
		s.ready = false
		s.closingWire = false
		s.sent = 0
		clearTimeout(s.deadline)
		s.deadline = setTimeout(() => retry(s, noteID, connectionID), 10_000)
		let socket: WebSocket
		try {
			socket = await account.openLiveNote(
				{
					note_id: noteID,
					connection_id: connectionID,
					connection_version: s.connectionVersion,
					offset_ms: s.offset,
					language: s.language,
					recording_id: s.recordingID,
					recording_started_at: s.recordingStartedAt,
					recording_offset_ms: Math.round(((s.captured - s.queueBytes / 2) / s.rate) * 1000),
					timezone: s.timezone,
					append_to_article: s.appendToArticle,
				},
				s.life.signal,
			)
		} catch (cause) {
			if (wireCurrent()) connectionFailed(s, cause)
			return
		}
		if (!wireCurrent()) {
			socket.close()
			return
		}
		s.socket = socket
		socket.addEventListener('message', (message) => {
			if (!wireCurrent()) return
			try {
				if (typeof message.data !== 'string' || message.data.length > 524288) throw new Error()
				const event = JSON.parse(message.data) as LiveNoteEvent
				if (!event || !['error', 'ready', 'segment', 'done', 'partial'].includes(event.type))
					throw new Error()
				if (!s.ready && event.type !== 'error' && event.type !== 'ready') throw new Error()
				receive(s, event, noteID, connectionID)
			} catch {
				fail(s, 'protocol')
			}
		})
		socket.addEventListener('close', () => {
			if (wireCurrent() && s.socket === socket) retry(s, noteID, connectionID)
		})
	}
	function receive(s: Session, event: LiveNoteEvent, noteID: number, connectionID: string) {
		if (!s.current() || s.disposed) return
		if (event.type === 'error') {
			receiveTrace(event)
			if (typeof event.text === 'string' && new TextEncoder().encode(event.text).byteLength <= 64 * 1024) {
				display.partial = event.text
				s.partialID = undefined
				s.partialAfter = s.lastReceiptID
			}
			if (['network', 'interrupted', 'already_recording'].includes(event.code)) {
				retry(s, noteID, connectionID)
				return
			}
			fail(s, typeof event.code === 'string' && /^[a-z_]{1,60}$/.test(event.code) ? event.code : 'unknown')
			return
		}
		if (event.type === 'ready') {
			if (
				s.ready ||
				event.sample_rate !== s.rate ||
				!Number.isFinite(event.offset_ms) ||
				event.offset_ms < s.offset ||
				!Number.isFinite(event.rotate_seconds) ||
				event.rotate_seconds < 30 ||
				event.rotate_seconds > 480
			) {
				fail(s, 'protocol')
				return
			}
			clearTimeout(s.deadline)
			receiveTrace(event, true)
			s.offset = event.offset_ms
			s.rotateAt = event.rotate_seconds
			s.ready = true
			s.connectedAt = performance.now()
			display.retryInSeconds = 0
			display.rotating = false
			display.model = event.model
			display.endpoint = event.endpoint
			display.state = s.ending ? 'stopping' : 'recording'
			if (s.unconfirmed) {
				s.unconfirmed = false
				options.onRecover?.()
			}
			pump(s)
		} else if (event.type === 'partial') {
			if (typeof event.text !== 'string' || event.text.length > 65536) return fail(s, 'protocol')
			if (event.text.trim()) s.lastTranscriptAt = performance.now()
			const clientID = typeof event.id === 'string' && event.id.length <= 36 ? event.id : undefined
			if (s.partialID !== clientID || !display.partial) s.partialAfter = s.lastReceiptID
			display.partial = event.text
			s.partialID = clientID
		} else if (event.type === 'segment') {
			const receipt = normalizeReceipt({ segment: event.segment, stats: event.stats }, noteID)
			s.lastReceiptID = Math.max(s.lastReceiptID ?? 0, receipt.segment.id)
			if (receipt.stats.segment_count > s.lastReceiptCount) {
				s.lastReceiptCount = receipt.stats.segment_count
				s.lastTranscriptAt = performance.now()
				if (!s.partialID || s.partialID === event.id) {
					display.partial = ''
					s.partialID = undefined
					s.partialAfter = undefined
				}
				display.savedSegments++
			}
			options.onSegment(receipt)
		} else if (event.type === 'done') {
			if (!s.closingWire) {
				fail(s, 'protocol')
				return
			}
			clearTimeout(s.deadline)
			receiveTrace(event)
			s.wire++
			const previous = s.socket
			s.socket = undefined
			previous?.close()
			s.offset += Math.round((s.sent / s.rate) * 1000)
			if (s.ending && s.captureClosed && !s.queue.length) {
				display.finished = !s.reason && s.captured > 0
				cleanup(s)
			} else void connect(s, noteID, connectionID)
		}
	}

	async function beginCapture(s: Session) {
		await s.context.audioWorklet.addModule(pcmWorkletURL)
		if (!s.current() || s.disposed || s.ending || !s.stream) return
		const node = new AudioWorkletNode(s.context, 'astering-live-pcm', { processorOptions: { rate: s.rate } })
		const tracks = s.stream.getAudioTracks()
		s.node = node
		node.port.onmessage = (event) => {
			if (!s.current()) return cleanup(s)
			if (s.disposed || s.captureClosed) return
			if (event.data === 'overflow') {
				fail(s, 'buffer_full')
				return
			}
			if (event.data === 'flushed') {
				s.flush?.()
				return
			}
			if (!(event.data instanceof ArrayBuffer)) return
			const frame = event.data as ArrayBuffer
			if (!frame.byteLength || frame.byteLength % 2 || frame.byteLength > (s.rate * 2) / 10) {
				fail(s, 'protocol')
				return
			}
			node.port.postMessage('ack')
			// A stream stopped without an ended event can still produce
			// empty render quanta. Drain confirmed audio and stop once.
			if (!s.ending && (!s.stream?.active || tracks.some((track) => track.readyState === 'ended'))) {
				void stop('microphone')
				return
			}
			if (s.queueBytes + frame.byteLength > s.rate * 2 * MAX_BUFFER_SECONDS) {
				fail(s, 'buffer_full')
				return
			}
			s.captured += frame.byteLength / 2
			s.queue.push(frame)
			s.queueBytes += frame.byteLength
			measureFrame(s, frame)
			if (!s.ending) display.elapsed = s.captured / s.rate
			display.bufferedSeconds = s.queueBytes / 2 / s.rate
			pump(s)
		}
		s.recordingStartedAt = new Date().toISOString()
		s.captureStartedAt = performance.now()
		display.diagnostics = {
			...display.diagnostics,
			microphoneName: tracks[0]?.label?.slice(0, 512) ?? '',
		}
		s.source = s.context.createMediaStreamSource(s.stream)
		s.silent = s.context.createGain()
		s.silent.gain.value = 0
		s.source.connect(node).connect(s.silent).connect(s.context.destination)
		for (const track of tracks) {
			track.onended = () => {
				if (!s.ending) void stop('microphone')
			}
			track.onmute = () => {
				if (!s.ending) void stop('microphone')
			}
		}
		s.context.onstatechange = () => {
			if (!s.ending && !s.disposed && s.context.state !== 'running') void stop('microphone')
		}
		void requestWakeLock(s)
	}

	async function requestWakeLock(s: Session) {
		if (!s.keepAwake || !navigator.wakeLock || document.hidden || s.wakeLock || s.wakeRequest || s.ending)
			return
		s.wakeRequest = true
		try {
			const lock = await navigator.wakeLock.request('screen')
			if (!s.current() || s.disposed || s.ending || document.hidden || lock.released) {
				await lock.release()
				return
			}
			s.wakeLock = lock
			display.screenAwake = true
			lock.addEventListener('release', () => {
				if (s.wakeLock !== lock) return
				s.wakeLock = undefined
				display.screenAwake = false
			})
		} catch {
			if (s.current() && !s.disposed && !s.ending) display.screenAwake = false
		} finally {
			s.wakeRequest = false
		}
	}

	async function start() {
		if (
			disposed ||
			account.signal.aborted ||
			document.hidden ||
			active() ||
			!options.noteID() ||
			!options.connectionID()
		)
			return
		retainCaption = true
		display.error = ''

		display.partial = ''
		if (!navigator.mediaDevices?.getUserMedia || !window.AudioContext || !window.AudioWorkletNode) {
			display.error = 'unsupported'
			return
		}

		const attempt = ++generation
		const noteID = options.noteID()
		const connectionID = options.connectionID()
		let context: AudioContext
		try {
			context = new AudioContext()
		} catch {
			display.error = 'unsupported'
			return
		}
		const s: Session = {
			current: () =>
				attempt === generation && !account.signal.aborted && options.noteID() === noteID && !disposed,
			noteID,
			connectionID,
			connectionVersion: options.connectionVersion?.(),
			language: options.language(),
			life: new AbortController(),
			context,
			wire: 0,
			queue: [],
			queueBytes: 0,
			ready: false,
			closingWire: false,
			ending: false,
			disposed: false,
			captureClosed: false,
			captured: 0,
			sent: 0,
			offset: 0,
			rate: options.sampleRate(),
			rotateAt: 420,
			reason: '',
			lastPump: 0,
			// Account preferences may refresh while recording; an active capture keeps its starting choices.
			allowBackground: options.allowBackground?.() === true,
			keepAwake: options.keepAwake?.() === true,
			recordingID: crypto.randomUUID(),
			recordingStartedAt: '',
			timezone: options.timezone?.() || Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC',
			appendToArticle: options.appendToArticle?.() === true,
			retryCount: 0,
			connectedAt: 0,
			unconfirmed: false,
			lastReceiptCount: 0,
			lastReceiptID: options.lastSegmentID?.(),
		}
		session = s
		display.state = 'permission'
		display.elapsed = 0
		display.sentBytes = 0
		display.bytesPerSecond = 0
		display.bufferedSeconds = 0
		display.savedSegments = 0
		display.model = ''
		display.endpoint = ''
		display.retryAttempt = 0
		display.retryInSeconds = 0
		display.recoveryWarning = false
		display.finished = false
		display.diagnostics = emptyDiagnostics()
		try {
			// Create/resume the audio context within the initial user gesture on mobile Safari.
			const resumed = context.resume().then(
				() => true,
				() => {
					if (s.current() && !s.disposed) fail(s, 'microphone')
					else cleanup(s)
					return false
				},
			)
			const stream = await navigator.mediaDevices.getUserMedia({
				audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true },
			})
			if (!s.current() || s.disposed || s.ending) {
				stream.getTracks().forEach((track) => track.stop())
				cleanup(s)
				return
			}
			s.stream = stream
			if (!(await resumed)) return
			if (!s.current() || s.disposed || s.ending) return cleanup(s)
			if (context.state !== 'running') return fail(s, 'microphone')
			if (!context.audioWorklet || context.sampleRate < s.rate) {
				fail(s, 'unsupported')
				return
			}
			display.state = 'connecting'
			await beginCapture(s)
			if (!s.current() || s.disposed || s.ending) return cleanup(s)
			let previousBytes = 0
			let previousSampleAt = performance.now()
			s.timer = setInterval(() => {
				if (!s.current()) {
					cleanup(s)
					return
				}
				const sampledAt = performance.now()
				const interval = sampledAt - previousSampleAt
				display.bytesPerSecond = interval > 0 ? ((display.sentBytes - previousBytes) * 1000) / interval : 0
				previousBytes = display.sentBytes
				previousSampleAt = sampledAt
				updateDiagnostics(s)
				if (
					!s.ending &&
					s.captureStartedAt !== undefined &&
					s.captured === 0 &&
					performance.now() - s.captureStartedAt >= 10000
				) {
					fail(s, 'capture_empty')
					return
				}
				if (s.ready && performance.now() - s.connectedAt >= 30_000) {
					s.retryCount = 0
					display.retryAttempt = 0
				}
				if (!s.ending && context.state !== 'running') void stop('microphone')
			}, 1000)
			await connect(s, noteID, connectionID)
		} catch (cause) {
			if (s.current() && !s.disposed) {
				const code = (cause as DOMException)?.name
				if (code === 'NotAllowedError' || code === 'SecurityError') fail(s, 'permission')
				else if (code === 'NotFoundError') fail(s, 'no_input')
				else if (code === 'NotReadableError') fail(s, 'busy')
				else fail(s, s.stream ? 'capture_failed' : 'microphone')
			} else cleanup(s)
		}
	}

	async function stop(reason = '') {
		const s = session
		if (!s || s.disposed || s.ending) return
		s.ending = true
		s.reason = reason
		if (reason) display.error = reason
		display.state = 'stopping'
		if (!s.stream || !s.node) {
			generation++
			cleanup(s)
			return
		}
		if (s.node) {
			await new Promise<void>((resolve) => {
				const timeout = setTimeout(() => fail(s, 'finalize_timeout'), 1500)
				s.flush = () => {
					clearTimeout(timeout)
					resolve()
				}
				try {
					s.node!.port.postMessage('flush')
				} catch {
					fail(s, 'microphone')
				}
			})
			s.flush = undefined
		}
		if (s.disposed) return
		closeCapture(s)
		if (s.disposed) return
		const done = new Promise<void>((resolve) => {
			s.complete = resolve
		})
		s.stopDeadline = setTimeout(() => fail(s, 'finalize_timeout'), 40_000)
		pump(s)
		await done
	}

	const onHidden = () => {
		if (document.hidden && session && !session.allowBackground) void stop('background')
		else if (!document.hidden && session) {
			if (session.context.state !== 'running') void stop('microphone')
			else void requestWakeLock(session)
		}
	}
	const onPageHide = () => {
		retainCaption = false
		clearCaptions()
		void stop('background')
	}
	const onPageShow = () => {
		retainCaption = true
	}
	const onOffline = () => {
		if (session?.node && !session.retryTimer && !session.disposed)
			retry(session, session.noteID, session.connectionID)
	}
	const halt = () => {
		disposed = true
		generation++
		clearCaptions()
		if (session) cleanup(session)
	}
	account.signal.addEventListener('abort', halt, { once: true })
	document.addEventListener('visibilitychange', onHidden)
	document.addEventListener('freeze', onPageHide)
	window.addEventListener('pagehide', onPageHide)
	window.addEventListener('pageshow', onPageShow)
	window.addEventListener('offline', onOffline)
	onDestroy(() => {
		account.signal.removeEventListener('abort', halt)
		document.removeEventListener('visibilitychange', onHidden)
		document.removeEventListener('freeze', onPageHide)
		window.removeEventListener('pagehide', onPageHide)
		window.removeEventListener('pageshow', onPageShow)
		window.removeEventListener('offline', onOffline)
		halt()
	})
	// Losing authorization is not a request to flush. Drop queued PCM and
	// close the stream before any additional frame can be sent.
	const revoke = () => {
		if (session) fail(session, 'permission_changed')
		else clearCaptions()
	}
	return { display, active, start, stop, revoke }
}

export function initialDisplay() {
	return {
		state: 'idle' as LiveRecordingState,
		error: '',
		partial: '',
		elapsed: 0,
		sentBytes: 0,
		bytesPerSecond: 0,
		bufferedSeconds: 0,
		savedSegments: 0,
		model: '',
		endpoint: '',
		screenAwake: false,
		retryAttempt: 0,
		retryInSeconds: 0,
		recoveryWarning: false,
		finished: false,
		rotating: false,
		diagnostics: emptyDiagnostics(),
	}
}
