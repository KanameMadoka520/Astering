import { recognize } from './file'
import { Failure, type Session } from '../core/session'
import pcmURL from '../notes/livePcmCapture.js?url&no-inline'
import { LiveTurn } from './live'
import { Utterance, isEmptyTranscript, type CaptureFrame } from './language/utterance'

export type Recognizer = {
	id: string
	name: string
	model?: string
	version?: string
	expiresAt?: number
	followsDefault?: boolean
	stream: boolean
	multiple?: boolean
	commands?: boolean
	rate: number
	engine?: 'balanced' | 'clear'
}
export type Mode = 'manual' | 'once' | 'continuous'
export type Stage = 'connecting' | 'listening' | 'finishing'
export type Fault =
	| 'denied'
	| 'quiet'
	| 'offline'
	| 'interrupted'
	| 'busy'
	| 'unavailable'
	| 'no-device'
	| 'device'
	| 'overloaded'
	| 'authentication'
	| 'connection'
	| 'provider'
function microphoneFault(error: unknown): Fault {
	if (!(error instanceof DOMException)) return 'unavailable'
	switch (error.name) {
		case 'NotAllowedError':
			return 'denied'
		case 'NotFoundError':
			return 'no-device'
		case 'NotReadableError':
		case 'AbortError':
			return 'device'
		default:
			return 'unavailable'
	}
}

export type RecorderOptions = {
	speech: Recognizer
	mode: Mode
	delay?: import('./preferences').Pause
	dictate: boolean
	onstage: (stage: Stage) => void
	onframe: (frame: CaptureFrame) => void
	onpartial: (text: string) => void
	onconfirmed?: (text: string) => boolean
	ontext: (text: string) => Promise<boolean>
	onerror: (reason: Fault) => void
	onend: () => void
}

export class VoiceCapture {
	private readonly controller = new AbortController()
	private readonly turn: Utterance
	private readonly signal: AbortSignal
	private live?: LiveTurn
	private mic?: MediaStream
	private context?: AudioContext
	private node?: AudioWorkletNode
	private closing = false
	private waiting = false
	pausedForNavigation = false
	private ended = false
	private queue: ArrayBuffer[] = []
	private watchdog?: ReturnType<typeof setTimeout>
	private flushing?: ReturnType<typeof setTimeout>
	private transcription?: AbortController
	constructor(
		private session: Session,
		private opts: RecorderOptions,
	) {
		this.signal = AbortSignal.any([session.signal, this.controller.signal])
		this.turn = new Utterance(opts.mode === 'manual' ? null : (opts.delay ?? 'adaptive'), opts.speech.rate, {
			continuous: opts.mode === 'continuous',
			multiple: opts.mode === 'continuous' && opts.dictate && !!opts.onconfirmed && !!opts.speech.multiple,
			site: !!opts.speech.engine,
			purpose: opts.dictate ? 'dictation' : 'control',
			stream: opts.speech.stream
				? (pcm) => {
						if (!this.live?.open)
							this.live = new LiveTurn(
								session,
								this.signal,
								opts,
								(text) => {
									this.turn.revise(text)
									opts.onpartial(text)
								},
								this.fail,
								this.close,
							)
						this.live.add(pcm)
					}
				: undefined,
		})
	}
	private fail = (fault: Fault) => {
		if (this.ended) return
		this.opts.onerror(fault)
		this.close()
	}
	async start() {
		const { signal } = this
		this.opts.onstage('connecting')
		if (
			signal.aborted ||
			!navigator.mediaDevices?.getUserMedia ||
			!globalThis.AudioContext ||
			!globalThis.AudioWorkletNode
		)
			return this.fail('unavailable')
		window.addEventListener('offline', () => this.fail('offline'), { once: true, signal })
		if (!this.session.site.online) return this.fail('offline')
		document.addEventListener(
			'visibilitychange',
			() => {
				if (document.hidden) this.fail('interrupted')
			},
			{ signal },
		)
		window.addEventListener('pagehide', this.close, { once: true, signal })
		this.session.signal.addEventListener('abort', this.close, { once: true, signal })
		try {
			const context = (this.context = new AudioContext())
			const resume = context.resume()
			void resume.catch(() => {})
			const stream = await navigator.mediaDevices
				.getUserMedia({
					audio: { channelCount: 1, noiseSuppression: true, echoCancellation: true },
					video: false,
				})
				.catch((error: unknown) => {
					if (!signal.aborted) this.fail(microphoneFault(error))
				})
			if (!stream) return
			if (signal.aborted) {
				stream.getTracks().forEach((t) => t.stop())
				return
			}
			this.mic = stream
			const tracks = stream.getAudioTracks()
			if (!tracks.length) return this.fail('no-device')
			if (document.hidden || tracks.some((track) => track.readyState === 'ended'))
				return this.fail('interrupted')
			for (const track of tracks) {
				track.addEventListener('ended', () => this.fail('interrupted'), { signal })
				track.addEventListener('mute', () => this.fail('interrupted'), { signal })
			}
			this.watchdog = setTimeout(() => this.fail('unavailable'), 8000)
			await Promise.all([resume, context.audioWorklet.addModule(pcmURL)])
			if (signal.aborted) return
			const node = (this.node = new AudioWorkletNode(context, 'astering-live-pcm', {
				processorOptions: { rate: this.opts.speech.rate },
			}))
			const mute = context.createGain()
			mute.gain.value = 0
			node.port.onmessage = (e) => {
				if (this.ended) return
				if (e.data === 'flushed') {
					clearTimeout(this.flushing)
					this.release()
					if (!this.waiting) void this.finish()
				} else if (e.data instanceof ArrayBuffer) {
					node.port.postMessage('ack')
					// A stopped track need not emit 'ended'. AudioWorklet can
					// keep delivering silence after the source has gone away.
					if (!this.closing && (!stream.active || tracks.some((track) => track.readyState === 'ended')))
						return this.fail('interrupted')
					clearTimeout(this.watchdog)
					this.watchdog = setTimeout(() => this.fail('interrupted'), 4000)
					this.append(e.data)
				} else this.fail('overloaded')
			}
			context.createMediaStreamSource(stream).connect(node).connect(mute).connect(context.destination)
			this.opts.onstage('listening')
		} catch (error) {
			if (!signal.aborted)
				this.fail(
					error instanceof DOMException && error.name === 'NotAllowedError' ? 'denied' : 'unavailable',
				)
		}
	}
	private append(data: ArrayBuffer) {
		if (this.ended || this.pausedForNavigation) return
		if (this.waiting) {
			if (this.queue.length >= 120) return this.fail('overloaded')
			this.queue.push(data)
			return
		}
		try {
			const frame = this.turn.append(data)
			this.opts.onframe(frame)
			if (frame.end && !this.closing) void this.finish()
		} catch {
			this.fail('overloaded')
		}
	}
	private async finish() {
		if (this.ended || this.waiting) return
		this.waiting = true
		const continuous = this.opts.mode === 'continuous' && !this.closing
		if (!continuous) this.release()
		this.opts.onstage('finishing')
		const transcription = (this.transcription = new AbortController())
		const signal = AbortSignal.any([this.signal, transcription.signal])
		try {
			if (!this.turn.hasSpeech) {
				if (this.closing && this.opts.mode === 'continuous') this.close()
				else this.fail('quiet')
				return
			}
			const text = (
				await (this.live
					? this.live.finish()
					: recognize(this.session, signal, this.opts.speech, this.opts.dictate, this.turn.finish()!))
			).trim()
			signal.throwIfAborted()
			if (!this.live?.open) this.live = undefined
			if (isEmptyTranscript(text)) {
				if (!continuous && this.opts.mode !== 'continuous') return this.fail('quiet')
			} else {
				const accepted = await this.opts.ontext(text)
				signal.throwIfAborted()
				if (!accepted) return this.close()
			}
			if (!continuous || this.ended) return this.close()
			this.turn.clear()
			this.waiting = false
			this.opts.onstage('listening')
			const next = this.queue
			this.queue = []
			for (const data of next) this.append(data)
			if (this.closing && !this.waiting && !this.node) void this.finish()
		} catch (error) {
			if (!signal.aborted) this.fail(error instanceof Failure && error.status === 409 ? 'connection' : 'offline')
		} finally {
			if (this.transcription === transcription) this.transcription = undefined
		}
	}
	discardTurn() {
		if (this.ended || this.closing || !this.node) return false
		this.transcription?.abort()
		this.live?.close()
		this.live = undefined
		this.queue = []
		this.waiting = false
		this.turn.discardUntilQuiet()
		this.opts.onstage('listening')
		return true
	}
	stop() {
		if (this.closing || this.ended) return
		this.closing = true
		if (!this.node) {
			if (!this.waiting) this.close()
			return
		}
		this.flushing = setTimeout(() => this.fail('interrupted'), 2000)
		this.node.port.postMessage('flush')
	}
	private release() {
		clearTimeout(this.watchdog)
		this.node?.port.close()
		this.node?.disconnect()
		this.node = undefined
		this.mic?.getTracks().forEach((t) => t.stop())
		void this.context?.close().catch(() => {})
		this.context = undefined
		this.mic = undefined
	}
	close = () => {
		if (this.ended) return
		this.ended = true
		this.controller.abort()
		this.release()
		this.live?.close()
		this.queue = []
		this.turn.clear()
		clearTimeout(this.flushing)
		this.opts.onend()
	}
}
