import pcmWorkletURL from '@/worklets/livePcmCapture.js?url'
import {captureError, type CaptureError} from '@/helpers/audioCapture'

export type MicrophoneError = CaptureError | 'silent' | 'inUse' | 'buffer_full'

export function microphoneSupported() {
	return window.isSecureContext && Boolean(navigator.mediaDevices?.getUserMedia) &&
		typeof AudioContext === 'function' && typeof AudioWorkletNode === 'function' &&
		typeof FileReader === 'function'
}

// One foreground gesture owns the physical device. A turn ending never
// acquires a second stream. Abort, loss of focus and explicit stop have
// different semantics: only stop drains the audio thread's last samples.
export function capturePCM(signal: AbortSignal, rate: number, callbacks: {
	ready: () => void
	frame: (pcm: ArrayBuffer) => void
	flushed: () => void
	error: (error: MicrophoneError) => void
}) {
	let closed = false
	let flushing = false
	let muted = false
	let context: AudioContext | undefined
	let node: AudioWorkletNode | undefined
	let source: MediaStreamAudioSourceNode | undefined
	let stream: MediaStream | undefined
	let timer: ReturnType<typeof setTimeout>
	let watchdog: ReturnType<typeof setInterval>
	let lastPacket = 0

	function dispose() {
		if (closed) return
		closed = true
		clearTimeout(timer)
		clearInterval(watchdog)
		signal.removeEventListener('abort', dispose)
		document.removeEventListener('visibilitychange', hidden)
		document.removeEventListener('freeze', interrupted)
		window.removeEventListener('pagehide', interrupted)
		stream?.getTracks().forEach(track => {
			track.onmute = null
			track.onended = null
			track.stop()
		})
		source?.disconnect()
		node?.disconnect()
		node?.port.close()
		if (context) {
			context.onstatechange = null
			void context.close().catch(() => undefined)
		}
	}

	function fail(error: MicrophoneError) {
		if (closed) return
		dispose()
		if (!signal.aborted) callbacks.error(error)
	}
	function interrupted() {
		fail('interrupted')
	}
	function hidden() {
		if (document.hidden) interrupted()
	}

	function stop() {
		if (closed || flushing) return
		if (!node) return interrupted()
		flushing = true
		clearTimeout(timer)
		timer = setTimeout(interrupted, 1200)
		try {
			node.port.postMessage('flush')
		} catch {
			interrupted()
		}
	}

	function receive(event: MessageEvent) {
		if (closed) return
		if (event.data === 'flushed' && flushing) {
			dispose()
			callbacks.flushed()
			return
		}
		if (event.data === 'overflow') return fail('buffer_full')
		if (!(event.data instanceof ArrayBuffer) || !event.data.byteLength || event.data.byteLength % 2 ||
			event.data.byteLength > rate / 5) return interrupted()
		lastPacket = performance.now()
		node?.port.postMessage('ack')
		if (!muted) callbacks.frame(event.data)
	}

	async function begin() {
		if (signal.aborted) return
		signal.addEventListener('abort', dispose, {once: true})
		document.addEventListener('visibilitychange', hidden)
		document.addEventListener('freeze', interrupted)
		window.addEventListener('pagehide', interrupted)
		timer = setTimeout(interrupted, 30_000)
		try {
			if (!microphoneSupported()) return fail('unsupported')
			context = new AudioContext({latencyHint: 'interactive'})
			if (!context.audioWorklet || context.sampleRate < rate) return fail('unsupported')
			const resume = context.resume().then(() => true, () => false)
			const loaded = context.audioWorklet.addModule(pcmWorkletURL).then(() => true, () => false)
			const media = await navigator.mediaDevices.getUserMedia({
				audio: {channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true},
			})
			if (closed) {
				media.getTracks().forEach(track => track.stop())
				return
			}
			stream = media
			stream.getAudioTracks().forEach(track => {
				track.onended = interrupted
				track.onmute = interrupted
			})
			if (!await resume || !await loaded || context.state !== 'running') return interrupted()
			if (closed) return
			node = new AudioWorkletNode(context, 'astering-live-pcm', {processorOptions: {rate}})
			node.port.onmessage = receive
			node.onprocessorerror = interrupted
			const audioContext = context
			context.onstatechange = () => {
				if (audioContext.state !== 'running') interrupted()
			}
			source = context.createMediaStreamSource(stream)
			const silent = context.createGain()
			silent.gain.value = 0
			source.connect(node).connect(silent).connect(context.destination)
			clearTimeout(timer)
			// A silent microphone still produces PCM. A stalled worklet does
			// not. Don't leave a broken stream showing "Listening" forever.
			lastPacket = performance.now()
			watchdog = setInterval(() => {
				if (!muted && !flushing && performance.now() - lastPacket > 5000) interrupted()
			}, 2000)
			callbacks.ready()
		} catch (error) {
			fail(captureError(error))
		}
	}

	void begin()
	return {
		stop,
		dispose,
		mute(value: boolean) {
			if (closed) return
			muted = value
			lastPacket = performance.now()
			stream?.getAudioTracks().forEach(track => { track.enabled = !value })
		},
	}
}
