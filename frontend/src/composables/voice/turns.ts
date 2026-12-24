import {Utterance, type CaptureFrame} from '@/helpers/navigation/utterance'
import type {TurnPause, TurnUse} from '@/helpers/navigation/turnTiming'
import {capturePCM, type MicrophoneError} from '@/composables/navigation/capture'

type TurnOptions = {
	signal: AbortSignal
	rate: number
	purpose: TurnUse
	site?: boolean
	multiple?: boolean
	continuous: boolean
	pause: TurnPause
	current: () => boolean
	ready: () => void
	frame: (frame: CaptureFrame) => void
	stream?: (pcm: ArrayBuffer) => void
	turn: (audio: Blob | undefined, limit: boolean) => void
	stopped: () => void
	error: (code: MicrophoneError) => void
}

export type VoiceTurns = ReturnType<typeof listenForTurns>

// Capture keeps running during the final ASR round trip. Only one turn
// is ever in flight. If a speaker starts the next sentence immediately,
// keep up to six seconds of it in RAM, not an unbounded audio recording.
export function listenForTurns(options: TurnOptions) {
	const {rate, signal, continuous} = options
	const utterance = new Utterance(options.pause, rate, options)
	const pending = new Utterance(null, rate, {continuous: true, stream: () => {}})
	const queue: ArrayBuffer[] = []
	let queued = 0
	let waiting = false
	let flushed = false
	let paused = false
	let closed = false
	let watchdog: ReturnType<typeof setTimeout>

	function resetQueue() {
		pending.clear()
		queue.length = 0
		queued = 0
	}

	function clear() {
		closed = true
		clearTimeout(watchdog)
		resetQueue()
		utterance.clear()
	}

	function current() {
		return !closed && !signal.aborted && options.current()
	}

	function fail(reason: MicrophoneError) {
		if (closed) return
		clear()
		if (!signal.aborted) options.error(reason)
	}

	function finish(limit = false) {
		if (!current() || waiting) return
		if (!continuous) mic.dispose()
		if (!utterance.hasSpeech) {
			if (!continuous) return fail('silent')
			if (flushed) options.stopped()
			return
		}
		waiting = true
		const audio = utterance.finish()
		utterance.clear()
		options.turn(audio, limit)
	}

	function receive(pcm: ArrayBuffer) {
		if (paused || !current()) return
		if (waiting) {
			queue.push(pcm)
			queued += pcm.byteLength
			if (!pending.append(pcm).voiced) {
				while (queued > rate * 1.2) queued -= queue.shift()!.byteLength
			}
			if (queued > rate * 2 * 6) fail('buffer_full')
			return
		}
		const frame = utterance.append(pcm)
		if (!current()) return
		options.frame(frame)
		if (frame.end) finish(frame.end === 'limit')
	}

	signal.addEventListener('abort', clear, {once: true})
	const mic = capturePCM(signal, rate, {
		ready() {
			if (!current()) return
			if (!continuous) watchdog = setTimeout(() => {
				if (!waiting) fail('interrupted')
			}, 16_500)
			options.ready()
		},
		frame: receive,
		flushed() {
			if (!current()) return
			flushed = true
			finish()
		},
		error: fail,
	})
	return {
		stop: mic.stop,
		revise(text: string) {
			if (current() && !waiting) utterance.revise(text)
		},
		// During a spoken confirmation, discard playback rather than feeding
		// it to the next command. Device capture is muted as well.
		suspend() {
			if (!current()) return
			paused = true
			mic.mute(true)
			resetQueue()
		},
		resume() {
			if (!current() || !continuous || !waiting) return
			if (paused) mic.mute(false)
			paused = waiting = false
			const backlog = queue.splice(0)
			resetQueue()
			options.ready()
			for (const pcm of backlog) receive(pcm)
			if (flushed) finish()
		},
	}
}
