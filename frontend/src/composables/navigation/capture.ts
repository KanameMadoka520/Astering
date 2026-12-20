import pcmWorkletURL from '@/worklets/livePcmCapture.js?url'
import {
	COMMAND_RATE,
	Utterance,
	type CaptureFrame,
} from '@/helpers/navigation/utterance'

export type MicrophoneError = 'unsupported' | 'denied' | 'interrupted' | 'silent' | 'inUse'
type CaptureResult = {audio: Blob, limit: boolean} | {error: MicrophoneError}
type Callbacks = {
	ready: () => void
	frame: (frame: CaptureFrame) => void
	complete: (result: CaptureResult) => void
}

export function microphoneSupported() {
	return window.isSecureContext && Boolean(navigator.mediaDevices?.getUserMedia) &&
		typeof AudioContext === 'function' && typeof AudioWorkletNode === 'function' &&
		typeof FileReader === 'function'
}

export function captureCommand(signal: AbortSignal, callbacks: Callbacks) {
	const utterance = new Utterance()
	let closed = false
	let flushing = false
	let context: AudioContext | undefined
	let node: AudioWorkletNode | undefined
	let source: MediaStreamAudioSourceNode | undefined
	let stream: MediaStream | undefined
	let timer: ReturnType<typeof setTimeout>

	function dispose() {
		closed = true
		clearTimeout(timer)
		signal.removeEventListener('abort', dispose)
		stream?.getTracks().forEach(track => track.stop())
		source?.disconnect()
		node?.disconnect()
		node?.port.close()
		if (context) void context.close().catch(() => undefined)
		utterance.clear()
	}

	function complete(result: CaptureResult) {
		if (closed) return
		dispose()
		if (!signal.aborted) callbacks.complete(result)
	}

	function interrupted() {
		complete({error: 'interrupted'})
	}

	function finish(limit = false) {
		if (closed) return
		const audio = utterance.finish()
		complete(audio ? {audio, limit} : {error: 'silent'})
	}

	function stop() {
		if (closed || flushing || !node) return
		flushing = true
		clearTimeout(timer)
		timer = setTimeout(interrupted, 900)
		node.port.postMessage('flush')
	}

	function receive(event: MessageEvent) {
		if (closed) return
		if (event.data === 'flushed') return finish()
		if (!(event.data instanceof ArrayBuffer)) return interrupted()
		node?.port.postMessage('ack')
		const frame = utterance.append(event.data)
		callbacks.frame(frame)
		if (frame.end) finish(frame.end === 'limit')
	}

	async function begin() {
		if (signal.aborted) return
		signal.addEventListener('abort', dispose, {once: true})
		timer = setTimeout(interrupted, 30000)
		try {
			if (!microphoneSupported()) return complete({error: 'unsupported'})
			context = new AudioContext({latencyHint: 'interactive'})
			const pending = context.resume().then(() => true, () => false)
			const loaded = context.audioWorklet.addModule(pcmWorkletURL).then(() => true, () => false)
			const media = await navigator.mediaDevices.getUserMedia({
				audio: {
					channelCount: 1,
					echoCancellation: true,
					noiseSuppression: true,
					autoGainControl: true,
				},
			})
			// A browser may resolve its permission prompt long after the panel closed.
			if (closed) {
				media.getTracks().forEach(track => track.stop())
				return
			}
			stream = media
			stream.getAudioTracks().forEach(track => track.addEventListener('ended', interrupted, {once: true}))
			if (!await pending || !await loaded || context.state !== 'running') return interrupted()
			if (closed) return
			node = new AudioWorkletNode(context, 'astering-live-pcm', {processorOptions: {rate: COMMAND_RATE}})
			node.port.onmessage = receive
			node.onprocessorerror = interrupted
			source = context.createMediaStreamSource(stream)
			const muted = context.createGain()
			muted.gain.value = 0
			source.connect(node).connect(muted).connect(context.destination)
			clearTimeout(timer)
			timer = setTimeout(interrupted, 16500)
			callbacks.ready()
		} catch (error) {
			const name = (error as DOMException)?.name
			if (name === 'NotAllowedError' || name === 'PermissionDeniedError') complete({error: 'denied'})
			else if (name === 'NotReadableError') complete({error: 'inUse'})
			else interrupted()
		}
	}

	void begin()
	return stop
}
